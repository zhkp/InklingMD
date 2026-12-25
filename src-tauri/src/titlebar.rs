use serde::{Deserialize, Serialize};

/// 前端上报的最大化按钮矩形（CSS 像素 × 当前窗口 scaleFactor）。
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct TitlebarRect {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PhysicalRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl PhysicalRect {
    fn width(self) -> i32 {
        self.right - self.left
    }

    fn height(self) -> i32 {
        self.bottom - self.top
    }

    /// DOMRect 同义：左 / 上包含，右 / 下不包含，避免相邻控件边界双命中。
    #[cfg(test)]
    fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    /// 把矩形夹紧到窗口客户区内；完全落在客户区外时返回 None。
    fn clamp_to_client(self, client_width: i32, client_height: i32) -> Option<Self> {
        let clamped = Self {
            left: self.left.clamp(0, client_width),
            top: self.top.clamp(0, client_height),
            right: self.right.clamp(0, client_width),
            bottom: self.bottom.clamp(0, client_height),
        };
        (clamped.right > clamped.left && clamped.bottom > clamped.top).then_some(clamped)
    }
}

impl TryFrom<TitlebarRect> for PhysicalRect {
    type Error = String;

    fn try_from(rect: TitlebarRect) -> Result<Self, Self::Error> {
        let values = [rect.left, rect.top, rect.right, rect.bottom];
        if values.iter().any(|value| !value.is_finite()) {
            return Err("标题栏按钮矩形包含非有限数值".to_string());
        }
        if rect.right <= rect.left || rect.bottom <= rect.top {
            return Err("标题栏按钮矩形必须为正宽高的非空区域".to_string());
        }
        Ok(Self {
            left: rect.left.round() as i32,
            top: rect.top.round() as i32,
            right: rect.right.round() as i32,
            bottom: rect.bottom.round() as i32,
        })
    }
}

/// 原生命中区域的悬停 / 按下状态：覆盖在按钮上的子窗口接管鼠标后，
/// 前端拿不到 `:hover` / `:active`，靠这个事件维持与其它窗口控制一致的视觉反馈。
#[derive(Debug, Clone, Serialize)]
struct MaximizePointerState {
    hover: bool,
    pressed: bool,
}

#[tauri::command]
pub fn set_titlebar_maximize_rect(
    window: tauri::Window,
    rect: Option<TitlebarRect>,
) -> Result<(), String> {
    let rect = rect.map(PhysicalRect::try_from).transpose()?;
    #[cfg(target_os = "windows")]
    {
        return windows_impl::set_maximize_rect(window, rect);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, rect);
        Ok(())
    }
}

#[tauri::command]
pub fn show_titlebar_system_menu(window: tauri::Window) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        return windows_impl::show_system_menu(window);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{MaximizePointerState, PhysicalRect};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
    use tauri::{Emitter, Manager};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::HBRUSH;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, EnableMenuItem, GetClientRect, GetCursorPos,
        GetSystemMenu, GetWindowLongPtrW, GetWindowRect, IsZoomed, LoadCursorW, RegisterClassExW,
        SendMessageW, SetCursor, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        TrackPopupMenuEx, GWLP_USERDATA, GWL_STYLE, HMENU, HTMAXBUTTON, HWND_TOP, IDC_HAND,
        MF_BYCOMMAND, MF_ENABLED, MF_GRAYED, SC_MAXIMIZE, SC_MINIMIZE, SC_MOVE, SC_RESTORE,
        SC_SIZE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_MAXIMIZE, SW_RESTORE, TPM_NONOTIFY,
        TPM_RETURNCMD, TPM_RIGHTBUTTON, WINDOW_EX_STYLE, WM_CAPTURECHANGED, WM_LBUTTONUP,
        WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
        WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_SETCURSOR,
        WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS, WS_MAXIMIZEBOX, WS_MINIMIZE,
        WS_MINIMIZEBOX, WS_OVERLAPPED, WS_THICKFRAME, WS_VISIBLE,
    };

    /// 覆盖在最大化按钮上的透明子窗口类名。
    const OVERLAY_CLASS: PCWSTR = w!("InklingMDTitlebarSnapOverlay");
    /// 与前端 `TitleBar.tsx` 约定的事件名（悬停 / 按下状态）。
    const POINTER_EVENT: &str = "titlebar-maximize-pointer";

    type PointerReporter = Arc<dyn Fn(bool, bool) + Send + Sync>;

    struct OverlayEntry {
        overlay: isize,
        hover: bool,
        pressed: bool,
        reporter: Option<PointerReporter>,
    }

    #[derive(Default)]
    struct NativeState {
        /// key 为父窗口（Tauri 顶层窗口）的 HWND 值。
        overlays: HashMap<isize, OverlayEntry>,
    }

    fn native_state() -> &'static Mutex<NativeState> {
        static STATE: OnceLock<Mutex<NativeState>> = OnceLock::new();
        STATE.get_or_init(|| Mutex::new(NativeState::default()))
    }

    fn lock_state() -> MutexGuard<'static, NativeState> {
        // 原生回调不能因为另一条路径曾经 panic 就把窗口消息泵一起带死。
        native_state()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn hwnd_value(window: &tauri::Window) -> Result<isize, String> {
        window
            .hwnd()
            .map(|hwnd| hwnd.0 as isize)
            .map_err(|error| format!("读取原生窗口句柄失败: {error}"))
    }

    pub fn set_maximize_rect(
        window: tauri::Window,
        rect: Option<PhysicalRect>,
    ) -> Result<(), String> {
        let hwnd = hwnd_value(&window)?;
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        window
            .run_on_main_thread(move || {
                let reporter: PointerReporter = Arc::new(move |hover, pressed| {
                    let _ = app.emit_to(
                        label.as_str(),
                        POINTER_EVENT,
                        MaximizePointerState { hover, pressed },
                    );
                });
                if let Err(error) = unsafe { apply_maximize_rect(hwnd, rect, reporter) } {
                    eprintln!("[titlebar] 更新 Snap Layout 命中区域失败: {error}");
                }
            })
            .map_err(|error| format!("切换到 Windows 主线程失败: {error}"))
    }

    unsafe fn apply_maximize_rect(
        parent: isize,
        rect: Option<PhysicalRect>,
        reporter: PointerReporter,
    ) -> Result<(), String> {
        let Some(rect) = rect else {
            hide_overlay(parent);
            return Ok(());
        };
        let mut client = RECT::default();
        GetClientRect(HWND(parent as _), &mut client)
            .map_err(|error| format!("GetClientRect 失败: {error}"))?;
        let Some(rect) = rect.clamp_to_client(client.right, client.bottom) else {
            // 按钮不在可视客户区内（窗口过窄等）：不要把命中区域留在错误位置。
            hide_overlay(parent);
            return Ok(());
        };
        let overlay = ensure_overlay(parent, reporter)?;
        // 子窗口覆盖在 WebView2 之上，坐标与 WebView 视口同源（客户区物理像素）。
        SetWindowPos(
            overlay,
            Some(HWND_TOP),
            rect.left,
            rect.top,
            rect.width(),
            rect.height(),
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .map_err(|error| format!("SetWindowPos 失败: {error}"))?;
        Ok(())
    }

    /// 取（必要时创建）覆盖在最大化按钮上的透明子窗口。
    ///
    /// 为什么必须是独立子窗口：页面位于 WebView2 子窗口里，鼠标命中测试由它先应答
    /// （返回 HTCLIENT），顶层 Tauri 窗口的 WM_NCHITTEST 根本收不到。只有让一个真实的
    /// 子窗口盖在按钮上方并返回 HTMAXBUTTON，Windows 11 才会弹出贴靠布局。
    unsafe fn ensure_overlay(parent: isize, reporter: PointerReporter) -> Result<HWND, String> {
        if let Some(entry) = lock_state().overlays.get(&parent) {
            return Ok(HWND(entry.overlay as _));
        }
        register_overlay_class()?;
        let instance = GetModuleHandleW(PCWSTR::null())
            .map_err(|error| format!("GetModuleHandleW 失败: {error}"))?;
        let overlay = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            OVERLAY_CLASS,
            PCWSTR::null(),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            Some(HWND(parent as _)),
            None,
            Some(HINSTANCE(instance.0)),
            None,
        )
        .map_err(|error| format!("创建标题栏透明子窗口失败: {error}"))?;
        // 把父窗口句柄挂在子窗口上：WndProc 据此找到状态与发不做 emit 的对象。
        SetWindowLongPtrW(overlay, GWLP_USERDATA, parent);
        lock_state().overlays.insert(
            parent,
            OverlayEntry {
                overlay: overlay.0 as isize,
                hover: false,
                pressed: false,
                reporter: Some(reporter),
            },
        );
        Ok(overlay)
    }

    fn register_overlay_class() -> Result<(), String> {
        static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();
        REGISTERED
            .get_or_init(|| unsafe {
                let instance = GetModuleHandleW(PCWSTR::null()).unwrap_or_default();
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(overlay_proc),
                    hInstance: HINSTANCE(instance.0),
                    hbrBackground: HBRUSH::default(),
                    lpszClassName: OVERLAY_CLASS,
                    ..Default::default()
                };
                if RegisterClassExW(&class) == 0 {
                    return Err(format!(
                        "RegisterClassExW 失败: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                Ok(())
            })
            .clone()
    }

    unsafe fn hide_overlay(parent: isize) {
        let (overlay, was_pressed, reporter) = {
            let mut state = lock_state();
            let Some(entry) = state.overlays.get_mut(&parent) else {
                return;
            };
            let was_active = entry.hover || entry.pressed;
            let was_pressed = std::mem::take(&mut entry.pressed);
            let reporter = if was_active {
                entry.hover = false;
                entry.reporter.clone()
            } else {
                None
            };
            (entry.overlay, was_pressed, reporter)
        };
        if was_pressed {
            let _ = ReleaseCapture();
        }
        let _ = ShowWindow(HWND(overlay as _), SW_HIDE);
        if let Some(reporter) = reporter {
            reporter(false, false);
        }
    }

    fn parent_hwnd(overlay: HWND) -> isize {
        unsafe { GetWindowLongPtrW(overlay, GWLP_USERDATA) }
    }

    /// 更新悬停 / 按下状态并通知前端；状态未变化时不重复 emit。
    fn update_pointer(parent: isize, hover: Option<bool>, pressed: Option<bool>) {
        let (reporter, hover_now, pressed_now) = {
            let mut state = lock_state();
            let Some(entry) = state.overlays.get_mut(&parent) else {
                return;
            };
            let mut changed = false;
            if let Some(hover) = hover {
                if entry.hover != hover {
                    entry.hover = hover;
                    changed = true;
                }
            }
            if let Some(pressed) = pressed {
                if entry.pressed != pressed {
                    entry.pressed = pressed;
                    changed = true;
                }
            }
            if !changed {
                return;
            }
            (entry.reporter.clone(), entry.hover, entry.pressed)
        };
        if let Some(reporter) = reporter {
            reporter(hover_now, pressed_now);
        }
    }

    /// 结束当前按下并释放鼠标捕获；`hover` 是结束后对外呈现的悬停态。
    /// 返回它是否确实来自本窗口的按下。释放捕获会同步送出 WM_CAPTURECHANGED，
    /// 所以必须先离开状态锁再调用。
    fn end_press(parent: isize, hover: bool) -> bool {
        let (was_pressed, reporter) = {
            let mut state = lock_state();
            match state.overlays.get_mut(&parent) {
                Some(entry) if entry.pressed => {
                    entry.pressed = false;
                    entry.hover = hover;
                    (true, entry.reporter.clone())
                }
                _ => (false, None),
            }
        };
        if was_pressed {
            let _ = unsafe { ReleaseCapture() };
            if let Some(reporter) = reporter {
                reporter(hover, false);
            }
        }
        was_pressed
    }

    fn lparam_x(value: isize) -> i32 {
        (value & 0xffff) as u16 as i16 as i32
    }

    fn lparam_y(value: isize) -> i32 {
        ((value >> 16) & 0xffff) as u16 as i16 as i32
    }

    /// 抬起点仍在按钮内才触发动作，复刻原生标题栏按钮「按下后拖出按钮再抬起就取消」的语义。
    /// 非客户区消息（WM_NCLBUTTONUP）的 lparam 是屏幕坐标，客户区消息（WM_LBUTTONUP）是客户区坐标。
    unsafe fn point_in_window(overlay: HWND, lparam: LPARAM, client_coords: bool) -> bool {
        let mut rect = RECT::default();
        let ok = if client_coords {
            GetClientRect(overlay, &mut rect).is_ok()
        } else {
            GetWindowRect(overlay, &mut rect).is_ok()
        };
        if !ok {
            return false;
        }
        let x = lparam_x(lparam.0);
        let y = lparam_y(lparam.0);
        x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
    }

    unsafe fn toggle_maximize(parent: isize) {
        let hwnd = HWND(parent as _);
        let command = if IsZoomed(hwnd).as_bool() {
            SW_RESTORE
        } else {
            SW_MAXIMIZE
        };
        let _ = ShowWindow(hwnd, command);
    }

    unsafe extern "system" fn overlay_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            // Windows 11 看到这个非客户区命中码后，会在按钮上展示原生贴靠布局。
            WM_NCHITTEST => return LRESULT(HTMAXBUTTON as isize),
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if wparam.0 as u32 == HTMAXBUTTON => {
                // 与原生按钮一致：按下不立刻动作，等到在按钮内抬起才执行；
                // 双击的第二下同样走按下 / 抬起，连点两次即最大化后还原。
                let _ = SetCapture(hwnd);
                update_pointer(parent_hwnd(hwnd), Some(true), Some(true));
                return LRESULT(0);
            }
            // 真实鼠标事件在按下时被捕获：抬起可能以非客户区消息（WM_NCLBUTTONUP）或
            // 客户区消息（WM_LBUTTONUP）到达，两者都要收尾并执行动作。
            WM_NCLBUTTONUP | WM_LBUTTONUP => {
                let parent = parent_hwnd(hwnd);
                let client_coords = message == WM_LBUTTONUP;
                let inside = point_in_window(hwnd, lparam, client_coords);
                let was_pressed = end_press(parent, inside);
                if !was_pressed {
                    // 捕获期间拖出按钮再抬起（或未在本窗口按下）：按抬起点对齐悬停态。
                    update_pointer(parent, Some(inside), Some(false));
                }
                if was_pressed && inside {
                    toggle_maximize(parent);
                }
                return LRESULT(0);
            }
            WM_NCMOUSEMOVE => {
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
                update_pointer(parent_hwnd(hwnd), Some(true), None);
                return LRESULT(0);
            }
            WM_NCMOUSELEAVE => {
                // 指针离开按钮：清悬停；若仍持有按下（已 SetCapture）必须同时释放捕获——
                // 否则后续抬起的 end_press 会因 pressed 已被清掉而跳过 ReleaseCapture，
                // 覆盖窗口会继续独占鼠标，标题栏其它位置也收不到点击。
                let parent = parent_hwnd(hwnd);
                if !end_press(parent, false) {
                    update_pointer(parent, Some(false), None);
                }
                return LRESULT(0);
            }
            WM_CAPTURECHANGED => {
                update_pointer(parent_hwnd(hwnd), None, Some(false));
            }
            WM_NCRBUTTONDOWN => return LRESULT(0),
            WM_NCRBUTTONUP => {
                // 原生标题栏按钮上右键同样弹出系统窗口菜单。
                if let Err(error) = show_system_menu_native(parent_hwnd(hwnd)) {
                    eprintln!("[titlebar] 打开系统窗口菜单失败: {error}");
                }
                return LRESULT(0);
            }
            WM_SETCURSOR => {
                // 与其它标题栏按钮的 CSS `cursor: pointer` 保持一致（原生按钮是箭头）。
                if let Ok(cursor) = LoadCursorW(None, IDC_HAND) {
                    SetCursor(Some(cursor));
                }
                return LRESULT(1);
            }
            WM_NCDESTROY => {
                let parent = parent_hwnd(hwnd);
                let removed = lock_state().overlays.remove(&parent);
                if let Some(entry) = removed {
                    if entry.pressed {
                        let _ = ReleaseCapture();
                    }
                    if let Some(reporter) = entry.reporter {
                        if entry.hover || entry.pressed {
                            reporter(false, false);
                        }
                    }
                }
            }
            _ => {}
        }
        DefWindowProcW(hwnd, message, wparam, lparam)
    }

    pub fn show_system_menu(window: tauri::Window) -> Result<(), String> {
        let hwnd = hwnd_value(&window)?;
        window
            .run_on_main_thread(move || {
                if let Err(error) = unsafe { show_system_menu_native(hwnd) } {
                    eprintln!("[titlebar] 打开系统窗口菜单失败: {error}");
                }
            })
            .map_err(|error| format!("切换到 Windows 主线程失败: {error}"))
    }

    /// 把系统菜单项同步到当前窗口状态：否则最大化后「还原」可能仍为禁用，
    /// 「移动 / 大小 / 最大化」仍为可用，菜单显示与原生标题栏不一致。
    unsafe fn refresh_system_menu_items(hwnd: HWND, menu: HMENU) {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        let zoomed = IsZoomed(hwnd).as_bool();
        let minimized = style & WS_MINIMIZE.0 != 0;
        let set_enabled = |command: u32, enabled: bool| {
            let flags = MF_BYCOMMAND | if enabled { MF_ENABLED } else { MF_GRAYED };
            let _ = EnableMenuItem(menu, command, flags);
        };
        let restorable = zoomed || minimized;
        set_enabled(SC_RESTORE, restorable);
        set_enabled(SC_MOVE, !restorable);
        set_enabled(SC_SIZE, !restorable && style & WS_THICKFRAME.0 != 0);
        set_enabled(SC_MINIMIZE, style & WS_MINIMIZEBOX.0 != 0);
        set_enabled(SC_MAXIMIZE, !restorable && style & WS_MAXIMIZEBOX.0 != 0);
    }

    unsafe fn show_system_menu_native(hwnd: isize) -> Result<(), String> {
        let hwnd = HWND(hwnd as _);
        let mut point = POINT::default();
        GetCursorPos(&mut point).map_err(|error| format!("GetCursorPos 失败: {error}"))?;
        let menu = GetSystemMenu(hwnd, false);
        if menu.0.is_null() {
            return Err("GetSystemMenu 返回空菜单".to_string());
        }
        let _ = SetForegroundWindow(hwnd);
        // 直接拿系统菜单句柄弹菜单不会经过原生标题栏的菜单准备流程，
        // 需要先按当前最大化 / 最小化状态与窗口样式同步各菜单项。
        refresh_system_menu_items(hwnd, menu);
        let command = TrackPopupMenuEx(
            menu,
            (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY).0,
            point.x,
            point.y,
            hwnd,
            None,
        );
        if command.0 != 0 {
            // TPM_RETURNCMD 禁止系统自行派发命令；这里按原生标题栏语义转发 WM_SYSCOMMAND。
            SendMessageW(
                hwnd,
                WM_SYSCOMMAND,
                Some(WPARAM(command.0 as usize)),
                Some(LPARAM(0)),
            );
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::UI::Input::KeyboardAndMouse::GetCapture;
        use windows::Win32::UI::WindowsAndMessaging::{
            DestroyWindow, SW_SHOWNOACTIVATE, WS_OVERLAPPEDWINDOW,
        };

        unsafe extern "system" fn test_parent_proc(
            hwnd: HWND,
            message: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            DefWindowProcW(hwnd, message, wparam, lparam)
        }

        struct TestWindow(HWND);

        impl Drop for TestWindow {
            fn drop(&mut self) {
                unsafe {
                    let _ = DestroyWindow(self.0);
                }
            }
        }

        fn create_test_window() -> TestWindow {
            unsafe {
                let class_name = w!("InklingMDTitlebarTestParent");
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(test_parent_proc),
                    hInstance: HINSTANCE(GetModuleHandleW(PCWSTR::null()).unwrap().0),
                    lpszClassName: class_name,
                    ..Default::default()
                };
                let _ = RegisterClassExW(&class);
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    class_name,
                    w!("titlebar test"),
                    WS_OVERLAPPEDWINDOW,
                    0,
                    0,
                    400,
                    300,
                    None,
                    None,
                    Some(HINSTANCE(GetModuleHandleW(PCWSTR::null()).unwrap().0)),
                    None,
                )
                .unwrap();
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                TestWindow(hwnd)
            }
        }

        fn screen_point_lparam(overlay: HWND) -> LPARAM {
            unsafe {
                let mut rect = RECT::default();
                GetWindowRect(overlay, &mut rect).unwrap();
                let x = (rect.left + rect.right) / 2;
                let y = (rect.top + rect.bottom) / 2;
                LPARAM(((y as isize) << 16) | (x as isize & 0xffff))
            }
        }

        fn key(window: &TestWindow) -> isize {
            window.0 .0 as isize
        }

        #[test]
        fn overlay_answers_htmaxbutton_and_reports_hover_and_press_state() {
            let parent = create_test_window();
            let events = Arc::new(Mutex::new(Vec::<(bool, bool)>::new()));
            let reporter: PointerReporter = {
                let events = events.clone();
                Arc::new(move |hover, pressed| events.lock().unwrap().push((hover, pressed)))
            };
            unsafe {
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    reporter,
                )
                .unwrap();
                let overlay = HWND(lock_state().overlays.get(&key(&parent)).unwrap().overlay as _);
                // 无论矩形在哪，覆盖窗口的命中测试都必须是 HTMAXBUTTON。
                assert_eq!(
                    SendMessageW(overlay, WM_NCHITTEST, None, Some(LPARAM(0))).0,
                    HTMAXBUTTON as isize
                );

                // 鼠标进入 → hover；按下 → pressed；离开 → 全部复位。
                SendMessageW(overlay, WM_NCMOUSEMOVE, Some(WPARAM(0)), Some(LPARAM(0)));
                assert_eq!(*events.lock().unwrap(), vec![(true, false)]);
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONDOWN,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                assert_eq!(*events.lock().unwrap(), vec![(true, false), (true, true)]);
                SendMessageW(overlay, WM_NCMOUSELEAVE, Some(WPARAM(0)), Some(LPARAM(0)));
                assert_eq!(
                    *events.lock().unwrap(),
                    vec![(true, false), (true, true), (false, false)]
                );
            }
        }

        #[test]
        fn overlay_click_toggles_parent_maximize_only_when_released_inside() {
            let parent = create_test_window();
            let reporter: PointerReporter = Arc::new(|_, _| {});
            unsafe {
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    reporter,
                )
                .unwrap();
                let overlay = HWND(lock_state().overlays.get(&key(&parent)).unwrap().overlay as _);

                // 抬起点在窗口之外（屏幕左上角）→ 只取消按下，不最大化。
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONDOWN,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                SendMessageW(overlay, WM_NCMOUSELEAVE, Some(WPARAM(0)), Some(LPARAM(0)));
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONUP,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                assert!(!IsZoomed(parent.0).as_bool(), "在按钮外抬起不应触发最大化");

                // 在按钮内抬起 → 最大化；再点一次 → 还原。
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONDOWN,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONUP,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(screen_point_lparam(overlay)),
                );
                assert!(IsZoomed(parent.0).as_bool(), "按钮内抬起应最大化");
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONDOWN,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONUP,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(screen_point_lparam(overlay)),
                );
                assert!(!IsZoomed(parent.0).as_bool(), "再次点击应还原");
            }
        }

        #[test]
        fn leaving_while_pressed_releases_mouse_capture_and_cancels_click() {
            let parent = create_test_window();
            let reporter: PointerReporter = Arc::new(|_, _| {});
            unsafe {
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    reporter,
                )
                .unwrap();
                let overlay = HWND(lock_state().overlays.get(&key(&parent)).unwrap().overlay as _);
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONDOWN,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(LPARAM(0)),
                );
                assert_eq!(GetCapture(), overlay, "按下后覆盖窗口应持有鼠标捕获");

                SendMessageW(overlay, WM_NCMOUSELEAVE, Some(WPARAM(0)), Some(LPARAM(0)));
                assert_ne!(GetCapture(), overlay, "指针离开时必须释放鼠标捕获");
                assert!(
                    !lock_state().overlays.get(&key(&parent)).unwrap().pressed,
                    "离开后按下态必须清掉"
                );

                // 离开已取消按下：之后的抬起即使落在按钮内也不应触发最大化。
                SendMessageW(
                    overlay,
                    WM_NCLBUTTONUP,
                    Some(WPARAM(HTMAXBUTTON as usize)),
                    Some(screen_point_lparam(overlay)),
                );
                assert!(
                    !IsZoomed(parent.0).as_bool(),
                    "离开取消后抬起不应最大化窗口"
                );
            }
        }

        #[test]
        fn overlay_state_is_released_when_parent_window_is_destroyed() {
            let parent = create_test_window();
            let reporter: PointerReporter = Arc::new(|_, _| {});
            unsafe {
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    reporter,
                )
                .unwrap();
                assert!(lock_state().overlays.contains_key(&key(&parent)));
            }
            let parent_key = key(&parent);
            drop(parent);
            assert!(
                !lock_state().overlays.contains_key(&parent_key),
                "父窗口销毁后必须释放覆盖窗口状态（多窗口反复开关不泄漏）"
            );
        }

        #[test]
        fn clearing_rect_hides_overlay_and_resets_pointer_state() {
            let parent = create_test_window();
            let events = Arc::new(Mutex::new(Vec::<(bool, bool)>::new()));
            let reporter: PointerReporter = {
                let events = events.clone();
                Arc::new(move |hover, pressed| events.lock().unwrap().push((hover, pressed)))
            };
            unsafe {
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    reporter,
                )
                .unwrap();
                let overlay = HWND(lock_state().overlays.get(&key(&parent)).unwrap().overlay as _);
                SendMessageW(overlay, WM_NCMOUSEMOVE, Some(WPARAM(0)), Some(LPARAM(0)));
                assert!(
                    windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(overlay).as_bool()
                );

                apply_maximize_rect(key(&parent), None, Arc::new(|_, _| {})).unwrap();
                assert!(
                    !windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(overlay).as_bool(),
                    "清空矩形后覆盖窗口必须隐藏，不能继续挡住按钮"
                );
                assert_eq!(
                    *events.lock().unwrap(),
                    vec![(true, false), (false, false)],
                    "隐藏时必须把悬停状态复位给前端"
                );

                // 浮层关闭后重新上报矩形：覆盖窗口必须恢复可见并继续应答命中测试。
                apply_maximize_rect(
                    key(&parent),
                    Some(PhysicalRect {
                        left: 10,
                        top: 10,
                        right: 50,
                        bottom: 40,
                    }),
                    Arc::new(|_, _| {}),
                )
                .unwrap();
                assert!(
                    windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(overlay).as_bool(),
                    "重新上报矩形后覆盖窗口必须恢复可见"
                );
                assert_eq!(
                    SendMessageW(overlay, WM_NCHITTEST, None, Some(LPARAM(0))).0,
                    HTMAXBUTTON as isize
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: f64, top: f64, right: f64, bottom: f64) -> TitlebarRect {
        TitlebarRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn physical_rect_rounds_scale_converted_edges_and_uses_dom_boundary_rules() {
        let rect = PhysicalRect::try_from(rect(10.4, 20.5, 42.6, 48.4)).unwrap();
        assert_eq!(
            rect,
            PhysicalRect {
                left: 10,
                top: 21,
                right: 43,
                bottom: 48
            }
        );
        assert!(rect.contains(10, 21), "左 / 上边界应命中");
        assert!(rect.contains(42, 47), "内部应命中");
        assert!(!rect.contains(43, 47), "右边界应排除，避免侵入关闭按钮");
        assert!(!rect.contains(42, 48), "下边界应排除");
        assert!(!rect.contains(9, 21));
        assert!(!rect.contains(10, 20));
    }

    #[test]
    fn invalid_rectangles_are_rejected_at_the_ipc_boundary() {
        for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(PhysicalRect::try_from(rect(value, 0.0, 10.0, 10.0)).is_err());
        }
        assert!(PhysicalRect::try_from(rect(10.0, 0.0, 10.0, 10.0)).is_err());
        assert!(PhysicalRect::try_from(rect(0.0, 10.0, 10.0, 10.0)).is_err());
    }

    #[test]
    fn rect_is_clamped_to_client_area_and_vanishes_outside() {
        let inside = PhysicalRect {
            left: -4,
            top: 6,
            right: 500,
            bottom: 40,
        };
        assert_eq!(
            inside.clamp_to_client(400, 300),
            Some(PhysicalRect {
                left: 0,
                top: 6,
                right: 400,
                bottom: 40
            })
        );
        let outside = PhysicalRect {
            left: 410,
            top: 10,
            right: 440,
            bottom: 38,
        };
        assert_eq!(outside.clamp_to_client(400, 300), None);
        let inverted = PhysicalRect {
            left: 100,
            top: 10,
            right: 100,
            bottom: 38,
        };
        assert_eq!(inverted.clamp_to_client(400, 300), None);
    }
}
