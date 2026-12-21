use serde::Deserialize;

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
    /// DOMRect 同义：左 / 上包含，右 / 下不包含，避免相邻控件边界双命中。
    fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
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
    use super::PhysicalRect;
    use std::collections::{HashMap, HashSet};
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnableMenuItem, GetCursorPos, GetSystemMenu, GetWindowLongPtrW, IsZoomed, SendMessageW,
        SetForegroundWindow, ShowWindow, TrackPopupMenuEx, GWL_STYLE, HMENU, HTMAXBUTTON,
        MF_BYCOMMAND, MF_ENABLED, MF_GRAYED, SC_MAXIMIZE, SC_MINIMIZE, SC_MOVE, SC_RESTORE,
        SC_SIZE, SW_MAXIMIZE, SW_RESTORE, TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON,
        WM_CAPTURECHANGED, WM_LBUTTONUP, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDOWN,
        WM_NCLBUTTONUP, WM_SYSCOMMAND, WS_MAXIMIZEBOX, WS_MINIMIZE, WS_MINIMIZEBOX, WS_THICKFRAME,
    };

    const SUBCLASS_ID: usize = 0x494e4b_481;

    #[derive(Default)]
    struct NativeState {
        maximize_rects: HashMap<isize, PhysicalRect>,
        /// 已在最大化按钮上按下、且按下时的鼠标捕获仍归本窗口的窗口句柄。
        pressed: HashSet<isize>,
        subclassed: HashSet<isize>,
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
        window
            .run_on_main_thread(move || {
                let result = unsafe { set_maximize_rect_native(hwnd, rect) };
                if let Err(error) = result {
                    eprintln!("[titlebar] 更新 Snap Layout 命中区域失败: {error}");
                }
            })
            .map_err(|error| format!("切换到 Windows 主线程失败: {error}"))
    }

    unsafe fn set_maximize_rect_native(
        hwnd: isize,
        rect: Option<PhysicalRect>,
    ) -> Result<(), String> {
        if let Some(rect) = rect {
            ensure_subclass(hwnd)?;
            lock_state().maximize_rects.insert(hwnd, rect);
        } else {
            lock_state().maximize_rects.remove(&hwnd);
        }
        Ok(())
    }

    unsafe fn ensure_subclass(hwnd: isize) -> Result<(), String> {
        if lock_state().subclassed.contains(&hwnd) {
            return Ok(());
        }
        if SetWindowSubclass(
            HWND(hwnd as _),
            Some(titlebar_subclass_proc),
            SUBCLASS_ID,
            0,
        )
        .as_bool()
        {
            lock_state().subclassed.insert(hwnd);
            Ok(())
        } else {
            Err("SetWindowSubclass 失败".to_string())
        }
    }

    fn lparam_x(value: isize) -> i32 {
        (value & 0xffff) as u16 as i16 as i32
    }

    fn lparam_y(value: isize) -> i32 {
        ((value >> 16) & 0xffff) as u16 as i16 as i32
    }

    /// 结束本窗口的一次最大化按钮按下；返回它是否确实由本窗口的按下而来。
    ///
    /// 只在确实持有按下状态时才释放捕获：该调用会同步送出 `WM_CAPTURECHANGED`，
    /// 所以必须先离开状态锁，避免在同一线程上重入加锁。
    unsafe fn end_maximize_press(hwnd: HWND) -> bool {
        let pressed = lock_state().pressed.remove(&(hwnd.0 as isize));
        if pressed {
            let _ = ReleaseCapture();
        }
        pressed
    }

    unsafe extern "system" fn titlebar_subclass_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        match message {
            WM_NCHITTEST => {
                let mut point = POINT {
                    x: lparam_x(lparam.0),
                    y: lparam_y(lparam.0),
                };
                if ScreenToClient(hwnd, &mut point).as_bool() {
                    let hwnd_key = hwnd.0 as isize;
                    let rect = lock_state().maximize_rects.get(&hwnd_key).copied();
                    if rect.is_some_and(|rect| rect.contains(point.x, point.y)) {
                        // Win11 看到这个非客户端命中码后，会在最大化按钮上展示原生 Snap Layouts。
                        return LRESULT(HTMAXBUTTON as isize);
                    }
                }
            }
            WM_NCLBUTTONDOWN if wparam.0 as u32 == HTMAXBUTTON => {
                // 按下留在原生路径；真正动作在抬起时执行，保持系统按钮的点击语义。
                // 按下被吞掉后系统不会再替标题栏按钮做跟踪，因此这里自己记下“本窗口按下”
                // 并捕获鼠标：随后的抬起无论落在哪都回到本窗口，不会触发别的窗口的按钮。
                lock_state().pressed.insert(hwnd.0 as isize);
                let _ = SetCapture(hwnd);
                return LRESULT(0);
            }
            WM_NCLBUTTONUP if wparam.0 as u32 == HTMAXBUTTON => {
                if end_maximize_press(hwnd) {
                    let _ = ShowWindow(
                        hwnd,
                        if IsZoomed(hwnd).as_bool() {
                            SW_RESTORE
                        } else {
                            SW_MAXIMIZE
                        },
                    );
                }
                return LRESULT(0);
            }
            WM_NCLBUTTONUP | WM_LBUTTONUP => {
                // 捕获期间抬在按钮之外：只取消这次按下，不执行动作
                end_maximize_press(hwnd);
            }
            WM_CAPTURECHANGED => {
                lock_state().pressed.remove(&(hwnd.0 as isize));
            }
            WM_NCDESTROY => {
                let hwnd_key = hwnd.0 as isize;
                let mut state = lock_state();
                state.maximize_rects.remove(&hwnd_key);
                state.pressed.remove(&hwnd_key);
                state.subclassed.remove(&hwnd_key);
                drop(state);
                let _ = RemoveWindowSubclass(hwnd, Some(titlebar_subclass_proc), SUBCLASS_ID);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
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
            EnableMenuItem(menu, command, flags);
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
}
