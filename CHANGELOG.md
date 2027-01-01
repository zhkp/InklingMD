# Changelog

本项目所有值得记录的变更都汇入本文件，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本语义遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [3.8.1] - 2027-01-01

> **P0 缺陷修复批次**：自 v3.8.0 起 **26 个提交（含 4 个 merge，合并 3 个 PR：#516 / #517 / #518）/ 51 个代码与测试文件（+8915 / −167，不含 Benchmark 基线播种与发版文档提交）**。
>
> 用一句话说：这一版只修 3 个 P0 缺陷——桌面端 PDF 导出改用当前 WebView 打印、任务列表恢复可交互复选框、源码模式往返不再悄悄改写磁盘。

### 桌面端 PDF 导出改用当前 WebView 打印（#495，PR #516）

- 新增 `exportPrint.ts::mountPrintRoot`：把已清理、已内联资源的导出快照 DOM 节点直接 clone 到当前编辑器的打印副本，`@media print` 下隐藏其余节点、只显示副本并复用 `EXPORT_FRAMING_CSS` 防裁切；`waitForImages` 解码完成后再调用 `window.print()`，`afterprint` 后清理并进入完成态，`printing` 阶段可「取消等待」。
- 浏览器端保留独立打印窗口（点击同步打开保住手势、主题化等待页、3s 超时 + `pagehide` / `closed` 轮询）。
- 新增 `pdfErrors.ts` 真实错误模型（`PDF_POPUP_BLOCKED` / `PDF_POPUP_OPEN_FAILED` / `PDF_POPUP_CLOSED` / `PDF_POPUP_WRITE_FAILED` / `PDF_PRINT_UNAVAILABLE` / `PDF_PRINT_FAILED` / `PDF_EXPORT_FAILED` / `PDF_EMPTY_CONTENT`），不再把桌面能力缺失说成浏览器弹窗拦截；弹窗被拦截 / 关闭时可一键「在当前窗口打印」。
- 新增 `ExportFeedbackDialog` 应用内进度 / 错误反馈：三步进度 + 青瓷进度丝、真实原因与可操作建议、错误码、「复制错误信息」与可展开诊断；全部色值走既有语义 token，`prefers-reduced-motion` 覆盖全部动效。
- 模态完整性：背景兄弟节点 `inert` + `aria-hidden`（`MutationObserver` 覆盖后挂载浮层）、焦点陷阱与焦点归还、快捷键让位但不误吞粘贴 / 不回归既有模态。

### 任务列表渲染可访问复选框并支持点击 / 键盘切换（#496，PR #517）

- 新增 `task-list-item-view.ts`：任务项 NodeView 渲染 `button[role=checkbox][aria-checked]`（18px 方框、≥24×24 点击热区），点击或 `Tab` 聚焦后 `Space`/`Enter` 切换完成态并回写 Markdown（`[x]` ↔ `[ ]`）走既有自动保存；普通列表项回退默认渲染。
- Enter 切分：`splitTaskItem` + keymap 只为真正新建的任务项置未勾选，覆盖段首 / 段中 / 段尾 / 空嵌套末项，原项文字与勾选不变、有序序号连续重排；只读态 `Enter` 不切分不改文档。
- 有序任务列表三列稳定布局（序号列 / 复选框列 / 正文列），序号列宽按该列表实际最大序号位数写 `ol[data-ordinal-digits]` 分 6 档（`100.` / `1000.` 不溢出、不换行）；混合无序列表圆点与复选框同列；已完成项文字弱化 + 删除线（不只靠颜色）。
- 导出与富文本剪贴板静态化：`stripChrome` 先 `staticizeTaskItems` 换成 `span.task-checkbox-static` + 内联 SVG（`role="img"` + `aria-label` 暴露完成态）；`copyRichText` 另走 `flattenTaskItemsForClipboard`，无应用 CSS 时复选框与正文首行同行。

### 源码模式往返不标脏改写磁盘并保真语法（#497，PR #518）

- `useSourceModeTransition.ts` 退出源码模式的整文档替换事务打 `SKIP_MARKDOWN_PUBLISH_META`，`markdown-publisher.ts` 新增 `isSkipPublishTr` 沿 `appendedTransaction` 回溯根事务；`formula-numbering.ts` 排除带 skip meta 的批次——仅切换源码模式不再标脏、不触发自动保存、磁盘字节逐字不变。
- `markdown-serialize.ts` 新增 `configureMarkdownFidelity`（`text` raw 通道与按节点 `marker` 选 bullet 的 `list` handler）、`remarkBulletMarkerPlugin`（记录原文无序列表 marker）、`bulletListMarkerSchema` 与 `listItemSpreadSchema`（`spread` 布尔化 + 安全相邻白名单）——紧凑列表保持紧凑与原有 bullet 风格（`-`/`*`/`+`）。
- `callout.ts` 保留原文 `[!TYPE]`（含大小写 / 别名）与首行行内格式、首段非空时合段消除多余 `>` 空行；`toc.ts` 让 `[TOC]` 走 raw 文本原样输出——真实编辑保存后 Typora / GitHub Alerts 仍正确识别。

## [3.8.0] - 2026-12-27

> **墨纸·青瓷视觉升级 + 原生标题栏 + 版式与编辑手感**：自 v3.7.0 起 **54 个提交（含 14 个 merge，合并 11 个 PR）/ 148 个文件（+17462 / −1488，不含本版发版文档提交）**。
>
> 用一句话说：这一版把看着的「墨纸·青瓷」和用着的手感一起补齐——整套视觉令牌与暖色代码高亮、可拖拽调宽的左右栏与代码块一键复制、跟随主题的沉浸标题栏（Windows 11 原生贴靠布局与系统菜单）、Fraunces 空状态欢迎页、三档内容行段间距与文档内试读；同时堵上 Typora 主题代码块外壳/选择器缺陷，并修掉斜杠菜单与工具栏在非首段 / 复杂内容上触发的整窗崩溃。

### 墨纸·青瓷视觉升级与暖色代码高亮（#472，PR #472）

- 全应用统一「墨纸 · 青瓷」方向：暖纸 / 墨绿炭底、青瓷单一强调色、衬线标题与展示字、更大圆角与软阴影；顶栏、工具栏、斜杠菜单与按钮统一线性 SVG 图标，压缩顶部 chrome 高度。
- 代码语法高亮改为暖米色 + 青绿两套语义色板（`@lezer/highlight` 按 tag 语义映射），移除 `@codemirror/theme-one-dark`；暗色源码模式按主题动态挂载 dark facet，并补齐选区 / 搜索面板 / 搜索命中 / 匹配括号等 CM 外观 token（墨夜代码块选区对比度 1.02:1 → 6.65:1，暗色源码模式 1.03:1 → 7.57:1）。
- 次要文字对比度达 WCAG AA，动效尊重 `prefers-reduced-motion`。

### 左右栏拖拽调宽与代码块一键复制（#473，PR #474）

- 左侧栏 / 大纲栏新增分隔条拖拽调宽：Pointer Events + rAF 实时读数，松手落盘 `sidebarWidth` / `outlineWidth`；左栏 200–420（默认 260）、右栏 180–400（默认 230）。
- 四条复位入口（双击 / 浮层按钮 / 右键 / `Enter`）与完整键盘可达性（`←/→ ±8`、`Shift ±24`、`Home/End`）；窄窗按公平水位只收窄可视宽度，不改写偏好。
- 代码块工具栏新增一键复制：写入真实源码并切换「已复制 / 失败」回执（1.2s 回 idle），空块禁用，失败时给出手动复制提示；分屏第二编辑器同样可用。

### 沉浸标题栏与 Win11 原生贴靠布局（#476 / #481，PR #480 / #486）

- Windows / Linux 主窗口与派生窗口改为无边框 + 自绘标题栏（macOS 保留原生装饰）；标题栏复用主题变量并跟随明暗切换，最小化 / 最大化 / 关闭统一交互。
- Windows 11 最大化按钮通过原生不绘制子窗口返回 `HTMAXBUTTON` 唤出贴靠布局（Snap Layouts）；指针悬停 / 按下状态、DPI 变化、右键系统菜单（`GetSystemMenu` + `TrackPopupMenuEx`）均与原生一致；浮层打开时自动停用原生命中区域。
- 新增 `titlebar.rs` 与权限 / 契约测试，锁定「不回退 `SetWindowSubclass` / `WS_EX_LAYERED`」等不变量。

### 空状态欢迎页重设计（#478，PR #484）

- 引入 Fraunces 展示字体（OFL，随包附带字体文件与许可副本）渲染双色字标，重构青瓷光晕避免圆角硬裁；欢迎页直接提供「打开文件夹 / 打开文件」主入口，侧栏隐藏时也可操作。

### 三档内容行段间距与文档内试读（#479，PR #485）

- 新增 `宽松 / 适中 / 紧凑` 三档行段间距偏好（默认适中）：`preferences.css` 统一定义正文行高、段距、列表、引用、表格、标题边距与代码块 / 公式 / Mermaid / callout / toc / frontmatter 间距；跨窗口同步，切换不重建编辑器、不丢选区。
- 偏好设置提供三张真实排版「小书页」样张；「在文档中试读」收起设置后在真实文档底部用浮条切换（`←/→` 切换、`Esc` 返回设置并恢复滚动位置）。
- 第三方面板主题不能覆盖垂直节奏（31 个节奏 token 归入 `base` 拒绝集）；导出 HTML / PDF / PNG 跟随当前档位，富文本剪贴板仅输出语义内容不含间距样式。

### Typora 主题代码块外壳隔离与选择器修复（#477 / #488 / #489，PR #482 / #490 / #491）

- 隔离 Typora 主题对 `.md-fences` / `.code-block` 外壳与语言栏、工具栏、复制按钮、CodeMirror 宿主等内部节点的覆盖；伪元素 / 非白名单规则丢弃并登记诊断，普通分支追加零特异性 `:where(:not(...))` 排除，不抬高特异性；默认代码块主题改为暖纸「纸页」，移除大模糊投影。
- 类名 / 标签 / at-rule 映射查找改为只认自有键，`.constructor` / `.toString` / `@constructor` 不再被原型链改写成非法选择器。
- 根级剥离要求 compound 内存在真实根锚点，裸 `:has()` / `*:has()` 不再被误当根级别名，并清理全部根组合子与末尾悬空组合子（`#write > :has(> code)` 输出合法 CSS）。

### 斜杠菜单与工具栏代码块崩溃修复（#492，PR #494）

- 修复非首段使用 `/标题 1-3`、`/代码`、`/mermaid` 回车时整窗 `RangeError: No node at given position`（存量缺陷，v1.1.0 起）：所有块命令与 `Esc` 统一从段落内容起点（`anchorPos + 1`）删到光标，只删 `/query` 不删段落节点。
- 列表项首段经 `prepareBlockSlash` 退出列表并搬运尾随内容，避免 `Invalid content for node list_item`；表格单元格 / 表头不再触发斜杠菜单；段首存在 hardbreak 或行内原子节点时不再误触发。
- 工具栏与斜杠菜单共享 `convertToCodeBlock`：内容满足 `code_block` 契约时原位替换，否则保留原段落并在其后追加空代码块；同步补齐工具栏转换的选区 / 父节点合法性守卫，避免 `Invalid content for node code_block` 崩溃。

### Benchmark 非 tag 误判治理（#483，PR #487）

- headless CI 下 `scroll-*` 场景的 `frameMs.p95` / `jankRatePct` 只作披露、不参与 FAIL 与三轮复核（仍写入基线记趋势），`frameMs` median 主指标继续完整判定；非 CI / headed / uncapped 口径不变。
- 非 tag 全链路步骤放行并补齐披露门控边界测试；协议外退出码统一按「结论不完整」披露并归一为 2。

## [3.7.0] - 2026-12-14

> **数据安全（Epic #384）与崩溃恢复 + 大文档流畅性（Epic #387）**：自 v3.6.0 起 **286 个提交（含 56 个 merge，合并 50 个 PR）/ 478 个文件（+69828 / −2774，不含本版发版文档提交）**。
>
> 用一句话说：这一版把「编辑器崩了 / 文件被外部删了 / 磁盘被换成另一份了」这三种最伤数据的情况各自补齐了兜底——保存前先证明「磁盘还是我上次读到的那份」，写盘改成原子替换并留回执，未保存内容按文件级草稿持续落盘、崩溃后能一键恢复；同时把切 tab 的 0.6–0.8s 单次长任务拆成增量水合，搜索 / 输入 / 统计的数十至数百毫秒长任务显著压低，一次性重活按口径只披露；并为性能基准补上生产构建通道与分档长任务判定。

### 读写成对与原子写盘（#362，PR #393 / #394）

- 新增 `read_document` + `file_stat` 成对读取：正文与 `mtime(µs)+size` 来自同一次句柄双检，`DocumentSnapshot` 一起返回。切 tab 时用这一对建立磁盘基线，不再出现「旧内容 + 新 stat」被记成自身基线、下次保存静默覆盖外部写入的情况。
- Rust 移植写盘引擎（`write_engine.rs`）：提交语义三态（`CreateOrReplace` / `ReplaceExisting` / `CreateExclusive`）；`ReplaceExisting` 走 `ReplaceFileW` / `renameat2(RENAME_EXCHANGE)` / `renamex_np`（POSIX 交换后主动清理 temp 路径上的旧目标），`CreateOrReplace` 走 `MoveFileExW(REPLACE_EXISTING)` / `rename`，`CreateExclusive` 走 `MoveFileExW`（不带替换）/ `RENAME_NOREPLACE` / `RENAME_EXCL`；替换失败按 `ReplaceError` 归并（1176/1177 不匹配 / Unknown 为未定态，temp 路径登记在册；`NotFound` / `ParentMissing` / `ParentNotDir` 等确定性失败另行返回）。
- 新增 `save_document(expected)`：`expected` 是可选前置断言，磁盘 stat 与断言不符返回 `Conflict`（带磁盘真实 stat），不再直接覆盖；例外是 `overwrite_existing=true`（用户已确认覆盖）——带 `expected` 时仍要求目标仍在、只跳过身份比对，避免确认后二次弹框；`expected=None + overwrite_existing=true` 的另存为走 `CreateOrReplace`，允许创建。提交语义三态（`CreateOrReplace` / `ReplaceExisting` / `CreateExclusive`），未确认覆盖的另存为走 `CreateExclusive`，目标出现即返回 `Conflict`。
- 写盘命令的 11 个结构化错误码与前端 `src/lib/cmd-error.ts` 一一对应（另保留 4 个过渡用大写码，避免与既有前后端契约漂移），不再靠字符串前缀猜测；GBK / Big5 等非 UTF-8 文件保留可读文案。
- 半失败登记 `TempKeptRegistry`：未定态半失败（1176/1177 不匹配 / Unknown）时 temp 可能仍是唯一一份正文，把 temp 路径登记在册（正文留在该 temp 文件中）供后续清理与诊断，避免「报错即丢内容」。
- 编辑器侧保存改走写盘回执：成功 / 冲突 / 失败三路判定，失败信号落到 tab 自身；另存为可覆盖已存在文件、覆盖确认只问一次，后台冲突不再每轮读盘。

### 数据安全：不再把已删除 / 已移动的文件悄悄写回磁盘（#363 / #366，PR #391，@TomGoh 主导）

- 文件在外部被删除、改名，所在文件夹被删，或外接盘 / 网络盘断开后，自动保存、切回标签页、退出前保存都不再把它写回原位置（以前约 2 秒后就会连同文件夹一起重建，外接盘断开时还会写进系统盘的空挂载点）。
- 这类文件的自动保存会暂停，编辑内容保留在编辑器中；状态栏显示「文件已删除（已暂停自动保存）」，点击或按 `Ctrl+S` 可选择「重新创建 / 另存为… / 取消」。文件被恢复（如 `git checkout` 回来）后自动保存自动恢复。
- 原路径被同名文件夹占用、或所在文件夹路径被同名文件占用时同样暂停，不再每隔几秒静默重试；这两种情况只提供「另存为…」（原地重新创建必然失败）。
- 未做任何编辑的文件被删除后，同样可以经状态栏入口或 `Ctrl+S` 重新创建 / 另存为。
- 标签页上的「已在磁盘上被删除」标记不再需要等下一次输入才刷新：切回标签页 / 保存尝试时立即复核，被动场景由 3 秒轮询发现。
- 文件树里重命名文件夹后，其中已打开的文件、最近打开与书签跟随到新路径；删除文件夹时其中已打开的文件一并关闭，最近打开与书签里的子项一并移除，不会再被保存到旧位置。
- 删除文件 / 文件夹的确认框一次说清影响：几个打开中的标签页会关闭、哪些文件有未保存修改、它们会先备份到侧边栏「可恢复文件」（备份空间不足时明确警告会丢失），不再误报「删除将丢失修改」，也不再把同前缀的兄弟文件夹（如 `notes-old` 之于 `notes`）算进来。删除后自动展开「可恢复文件」。
- 修复确认框停留期间自动保存把文件存成「已保存」、导致删除时漏建恢复备份的竞态：提示时未保存的文件一律备份。
- 粘贴图片只会在文档旁补建 `assets/` 这一层；文档所在文件夹已被删除时插入失败并提示，不再重建整条目录。
- 写盘接口按意图区分：保存已有文档要求文件仍在原处，默认不再补建父目录；仅「重新创建」经用户确认后补建。

### 按标签页保存与退出等待（#364 / #367，PR #395）

- 自动保存覆盖所有 dirty 标签页，不再只保存当前激活的那个；后台标签页在崩溃 / 强制退出时不再丢编辑。
- 退出流程等待所有在途保存落定后再销毁窗口，不再误报「未保存」或让写盘完成前窗口先关。
- 保存完成状态纳入订阅键，批量关闭按 rev 断言，退避只在真正失败时升级。

### 文件内容保真与工作区可见性（#368 / #369 / Epic #385，PR #401；#366 的 watcher 重写，PR #394；目录改名迁移 #166，PR #391）

- 打开后首次保存不再把 CRLF 文件整体改写成 LF：保存跟随磁盘既有换行风格（新建文件仍用 LF）。
- 工作区根与已展开目录的 3 秒轮询（#369，PR #401）：已展开目录里的外部新建 / 删除 / 重命名在 3 秒内反映到文件树与 Quick Open，不再需要手动刷新才能看到 AI Agent 产出的文件。
- watcher 重写 + 快照配额（#366，PR #394）：外部删除 / 改名的判定不再依赖保存时的偶然发现；`deletedOnDisk` 的标签页刷新（#366，PR #391）。
- 目录改名时在途读取、加载态与忽略黑名单（#166）一并迁移到新路径；已删除目录内的 tab 不会被自动保存复活。

### 崩溃恢复与会话草稿（#365 / #378，PR #396 / #399 / #405 / #407 / #408）

- 新增文件级草稿日志：输入停止 1.2s 后把标签页内容落到 `recovery/<windowLabel>/drafts/`（桌面端 localStorage 只有数 MB 量级，存不下大文档）；保存成功（且保存期间无新输入、回执可信时）或关闭标签页（未选择「保留恢复副本」时）删除对应草稿，`pinned` 副本需保存成功或在恢复面板显式丢弃才清除；正常退出写 `cleanExit: true`，被 kill / 断电写 `false`。
- 启动时若上次 `cleanExit=false`，或存在关闭时保留的 pinned 副本，弹系统提示（列出前 5 份副本的标题与总数）；**不自动恢复**——让用户明确选择「恢复 / 丢弃 / 稍后」，避免过期草稿顺手保存覆盖文件。设置页的「恢复未保存内容」面板列出标题 / 时间 / 大小 / 原路径，可逐份勾选；恢复后的 tab 带回光标与滚动位置。
- 恢复出的 tab 携带光标 checkpoint（#378），坏掉的 `cursor.json` 自愈；恢复 / 合并出的 tab 不进自动保存，路径守卫收窄到恢复区边界。
- 崩溃会话归档：`handled` 按会话记账，旧 `crashed-*` 归档在「草稿已不在磁盘」的前提下才回收，枚举失败一律保留账本。
- 会话元数据 `session.tabs` 落盘：记录哪些 tab 属于本次会话；正常退出清理已保存 tab 的 cursor checkpoint；孤儿草稿判定加入身份、账龄与整体可信守卫。

### 恢复区配额与隐私（#409，PR #410 / #437 / #440 / #448 / #449 / #450 / #451 / #452）

- 单条草稿上限 10MB（按序列化后 JSON 的 UTF-8 字节计），超限跳过并给非阻塞提示；恢复区读取同样有护栏。
- 草稿总量 32MB 配额：超限只淘汰「已 handled 的崩溃会话副本」（按 `updatedAt` LRU），跨窗口求和；饱和后停止为盘上尚无副本的新文档建副本并提示一次，已处理的副本仍可被淘汰。
- 关闭标签页可选择「保留恢复副本」（pinned）：跨正常退出存活，下次启动仍可见；隐私模式下不提供该选项。
- 批量关闭同样按 path 保留副本，孤儿 temp 分级清理（按 path 登记、副本延迟释放）。
- 恢复建 tab / 合并 draft 共用一套 pathLocks，避免同一路径被并发恢复与打开（`saveTab` 走独立的串行保存队列）。
- 新增设置项「隐私模式：不把正文写到磁盘」：开启后草稿通道完全关闭，开启瞬间清掉本窗口已落盘副本（含原子写残留的 `.name.tmp.*`）；清理期间用户关掉隐私会立即中止，写盘与同名删除串行，不会「删了又想写」或「清完又留下登记」。

### 大文档流畅性（Epic #387，PR #400 / #419 / #431 / #439 / #442 / #444 / #462 / #469 / #471）

- **切 tab 复用编辑器实例 + 分片水合**（#426，PR #431）：不再销毁重建整棵编辑器，按 250 块/片分片补齐内容，消除切 tab 路径 0.6–0.8s 的单次长任务；分片大小统一为 250，不再为压单帧牺牲总时长（#468，PR #469）。
- **搜索高亮分批写入**（#427，PR #439）：装饰每批 160 处，消除搜索路径 53–78ms 长任务；超大结果集从游标继续补齐，不重复扫描。
- **大纲列表元素复用**（#375，PR #419）：输入期不再重建整份大纲 DOM，缓存命中判定加入回调身份，换文件后不会点到旧处理器。
- **源码模式输入防抖 + 归因**（#374 / #375 / #379，PR #400）：源码模式按键不再同步重解析全文大纲；统计与大纲成本能按场景归因到基准。
- **状态栏统计节奏感知**（#457，PR #462）：统计防抖改为按输入节奏的静默窗口，合并一次 input burst 内的重复全量统计；`countStats` 单遍化，样本幅度上限与时效对齐。
- **大纲链接解析消除 O(n²)**（#441，PR #442）：链接候选裁决与目标区过滤改成栈 / 滑动窗口，深嵌套与链接密集标题不再平方退化。
- **关闭与导出不再全局 flush**（#438，PR #444）：删除关闭与单文档导出的 Markdown publish flush 按文档收窄，分屏大文档不再被同步序列化拖住。
- **Mermaid 空闲预渲染削峰**（PR #471）：在既有空闲预渲染上补静默 / 间隔 / 距离三闸门，避免多张唯一图表逐张渲染形成主线程风暴；新增 `fpsRecoveryMs` 披露指标（掉帧后恢复到 45fps 并维持 1s 所需时间）。

### 性能基准：生产构建口径与分档绝对判定（#420 / #470，PR #421 / #447 / #471）

- 基准新增生产构建通道（`prod`，PR #421）：dev 期 React 工具开销会污染长任务绝对阈值，故按执行 `vite build` 的产物测量；改为三段 job、覆盖率门禁与口径化报告头。prod 三段 job 的唯一 check 名由 #453（PR #454）补齐；prod 结果**不进** PR rollup（#455 / PR #460 修正了口径与核对入口），核对要走 commit 级 check-runs（`-prod` 后缀）或 run 本身，不能用 `gh pr checks` 判断。
- 判定覆盖率门禁与口径化报告头：`判定覆盖：N/M` 必须相等，覆盖不足即「没比出结论」（exit 2）；PR 运行只披露、不阻断合并，tag 与 prod 常规 dispatch 均要求完整比较（`PERF_REQUIRE_COMPARISON=1`）。
- 单次 Long Task 绝对判定改为**按档位分层**：增量场景 S ≤ 50ms、M ≤ 100ms、L / XL / C ≤ 1000ms；open / save 等一次性重活的长任务只披露、不判定（`fpsRecoveryMs`、`longTaskMaxMs` 进入披露指标）。
- 播种 prod 构建口径基线三套（quick/headless、quick/uncapped、full/uncapped），`-retest` 中档产物映射锚定；跨口径重播种会裁剪 history 并显式声明 `historyEpoch`，避免拿旧口径参考值判新口径数据。

### 查找、导出与大纲（#371 / #372 / #373 / #380 / #381 / #382 / #383 / #412 / #428）

- 富文本查找支持跨行内标记的连续文本（#371，PR #397）：`**粗**体` 这类被切开的词现在能整体命中。
- 导出 / 复制改用可移植快照（#372 / #373，PR #397）：去掉代码块语言选择器、行号、`contenteditable`、Mermaid 工具栏等 UI 装饰；本地图片内联为 data URL（桌面端 HTML 导出超过单资源 2MB 预算时旁挂到 `<name>_assets/` 并以相对路径引用），脱离应用后不再全部失效；协议相对 CSS 保持原语义。
- 正则替换展开捕获组 `$1` 与命名组 `$<name>`（#380 / #428，PR #425 / #429），源码模式与 WYSIWYG 结果一致。
- 源码侧栏与导出共用同一份 Markdown 大纲解析（#382，PR #434）：引用式链接、嵌套链接与可见文本清洗按渲染器口径统一；行内目标失败时回落短式引用（#443，PR #446）。
- 活跃 tab 的镜像状态在三个出入口整体派生（#383，PR #435），异步保存 / 切换路径不再手工同步；全局搜索先 flush 序列化防抖，把 dirty tab 与未命名草稿并入内存缓冲搜索，命中带「未保存」标记（#370，PR #401）；面板明确只支持工作区搜索、替换走单文件查找（#381，PR #433）。
- 源码模式旧回调守卫（#412，PR #417）：过期 `pos` 兜底、卸载后 rAF 回写不再改动新文档。

### 便携模式与主题（#402 / #403 / #404）

- 便携模式把应用数据根一并指向 exe 同级 `data`（#404，PR #423）：主题与恢复区不再写 Roaming AppData；补齐 `save_document` 等 5 条命令的 ACL 权限并加完整性门禁；迁移结算改为逐子目录判定（空目录也算可迁）。
- 便携 ZIP 打包预装主题（#402，PR #415），并在产物上传前审计最终 ZIP 布局。
- 预装主题缺失不再静默（#403，PR #414）：区分「全新 profile」与「包内资源缺失」，扫描诊断去重、符号链接路径不随包分发；release 产物按清单对账。

### 细节修复

- 粘贴图片落盘前校验锚点文档仍在原处（#392，PR #422）：外接卷卸载后不再把 `assets/` 写进系统盘空挂载点。
- Windows 任务栏图标改用 256px 档（#432，PR #436），修掉任务栏图标发糊；窗口图标注入时序守卫同属该 PR；水合重置搜索态补齐字段（PR #445）修复 main 构建失败。
- 应用换用 Logo v3 全套品牌图标（#398，PR #430）。
- CI：`benchmark.yml` 注释纠偏并加触发器守卫（#413，PR #418）；`perf-baseline-history` 上限用例按真实 p95 标定超时（#411，PR #416）。

### 质量门禁

- Vitest **265 文件 / 3094 passed + 1 skipped（本机 Windows）**；Playwright **300 passed**；Rust **215 passed / 1 ignored**；`tsc --noEmit` 零错误、`vite build` 通过。

## [3.6.0] - 2026-10-21

> **链接跟随闭环**：相对路径能打开、锚点兼容外部文档、任何点击都不再把应用导航走。自 v3.5.0 起 **18 个提交（含 6 个 merge，合并 6 个 PR）/ 70 个文件（+3523 / −841，不含本版发版文档提交）**。
>
> 用一句话说：以前 `Ctrl+点击` 只认 http 外链，点相对路径没反应、GitHub 拷来的重复标题锚点找不到、原始 HTML 里的 `<a>` 裸点一下甚至会把整个应用导航走。本版把这条链路重做成「统一判定 → 动作分派 → Rust 兜底」，并补上了能真正拦住回归的测试。

### 链接打开（#296，PR #357）

- 工作区内相对路径（`notes/a.md`、`../index.md`）现在会打开目标文件；已在标签页里则直接切过去。
- `x.md#anchor` 打开文件后自动滚到标题；打开失败给出「无法打开：<后端原因>」，并撤销待滚动登记。
- 自链接（点自己）只滚动不重开；分屏里点自链接只滚分屏，不会抢走主面板的标签。
- Windows 上只差目录大小写的路径（`C:\Work\Notes` vs `c:\work\notes\a.md`）不再被误判为「越出工作区」。
- 浏览器 mock 对不存在的文件改为抛「文件不存在」，与桌面端一致；失败提示在 E2E 里有了真实断言对象。

### 锚点匹配（#297，PR #356）

- 标题 DOM id 统一为应用 slug（`Hello, World!` → `hello-world`，不再是 `hello,-world!`），TOC / 大纲 / 锚点 / 导出 HTML 口径一致。
- 锚点表五级匹配：原始 slug → 精确 DOM id → 宽容 slug → GitHub `-1` → Milkdown `-#N`。
- 支持中文标题、含标点标题、URL 编码锚点、重复标题的 `-1` / `-#1` / 真实 `-#2`；写错的锚点保持静默。
- 严格拒绝不存在的序号（`#x-9` / `#x-0` / `#x-01` 不再误跳）。

### 导航兜底（#298，PR #355）

- 编辑器根节点 capture 层统一接管所有 `<a>`：先 `preventDefault`，再判定与分派；link mark 与原始 HTML 走同一条通路。
- Rust 插件级 `on_navigation` 白名单：任何 webview 只允许留在应用自身 origin 与 `asset:`，脚本主动跳转也拦得住。
- `file://` 链接给「不支持 file:// 链接」提示；非 md、越界、无工作区各有固定文案，4 秒自动消失。

### 原始 HTML 内的相对链接（#360，PR #361）

- 渲染模式只对 `<a href>` 放行无协议相对值，`<a href="readme.md">` 可以 Ctrl+点击打开。
- `src` / `xlink:href` 的相对值仍拒绝；`javascript:` / `data:` / `file:` / `vbscript:` / `C:\...` 继续拦截。

### 测试防线（#299 / #358，PR #354 / #359）

- `link-follow.spec.ts` 的 L3 改为「滚动量 + 标题进入视口」强断言，L4 补 URL/hash 断言。
- TOC3 改为按目标标题的预期落点断言；TOC4 改轮询等层级缩进真正生效，消除高并发假红。
- 本版每条修复都做了变异验证：删 `preventDefault`、挪判定顺序、去解码、放宽序号、去掉自链接分支、全局放宽 html 白名单等，对应用例均转红。

### 行为变更与兼容性

- **标题 DOM id 变了**：从 Milkdown 默认的「保留标点」形态改为应用 slug。若有外部工具依赖导出的旧 id（如 `hello,-world!`），需要按新 id 调整。
- **重复标题导出 id 为 `-#N`（1-based）**：第 2 处是 `-#2`，与 GitHub 的 `-1` 不同；应用内两种都能匹配。
- **原始 HTML 相对链接现在会保留 href**：此前被丢弃；这是本版唯一放宽的安全白名单，范围仅限 `<a href>`。
- **裸点击语义不变**：仍然不跟随链接，只阻断默认导航。

### 质量门禁

- Vitest **176 文件 / 1983 用例**；Playwright **265 passed**（CI ubuntu / windows 双平台）；Rust **118 passed / 1 ignored**；`tsc --noEmit` 零错误；`vite build` 通过。
- 桌面真机（WebView2，CDP 驱动）**15/15 通过**：10 组合点击 + JS 强导航被 Rust 拦截 + 首次加载不被误伤 + 全流程后编辑器可用。

### 已知边界

- 源码模式没有标题 DOM：`x.md#frag` 打开文件但不滚动。
- 原始 HTML 内的绝对 Windows 路径（`C:\ws\x.md`）仍不支持；只放行相对值。
- macOS WKWebView 未自动化，保留为人工核对项。
- 不支持 `{#custom-id}` 自定义锚点语法。

## [3.5.0] - 2026-10-17

> **主题系统（Theme Epic #221）交付**：Typora 兼容层、自定义主题导入（zip / 文件夹 / 复制）、预装 3 款 MIT 第三方主题、4 套自研内置主题、导出与 Mermaid / KaTeX 主题跟随，配套 S1–S17 断言防线与 asset 协议真机探针。自 v3.4.0 起 **92 个提交（含 25 个 merge，合并 25 个 PR）/ 181 个文件（+24117 / −1824，不含本版发版文档提交）**。在主题菜单里换主题、把 Typora 主题 CSS 直接导入、导出长图 / PDF / HTML 全部跟随当前主题。

### Typora 兼容层（#306，PR #314）

- `src/theme/typora/rewrite.ts` 纯函数改写器：选择器映射（`#write` → `.editor-scroll .milkdown`，恒 2 段前缀防外溢）、类名映射（`.md-fences` → `.code-block`、`.md-toc` → `.toc-block` 等）；`.cm-*` / `.CodeMirror-*` 一律丢弃（语法高亮归 `codeBlockTheme`）；窗口级 UI 皮肤规则丢弃（Epic 明确的非目标，实测 6 款基线主题合计约 520 条）。
- 兼容性矩阵登记为**活文档** `docs/typora-compatibility-matrix.md`（逐条状态：原生 / 映射 / 降级 / 不支持）；`scripts/theme-compat-report.ts` 可对任意主题目录重跑复算。

### 内容级设计令牌 + 级联层收敛（#223 / #224，PR #310）

- 层序 `@layer base, theme, user` 唯一声明在 `index.html` 内联；18 个样式入口全部进 `@layer base`。
- token 分族：内容级 `--content-*` 与外壳级 `--shell-*`，白名单 `src/theme/token-whitelist.json` 与 App.css 自动对账；S9 断言清单内文件零硬编码色（豁免点级化）。
- CodeMirror 宿主外观只能写在 `EditorView.theme`（style-mod 运行时注入未分层 `<style>`，应用 CSS 里的 `.cm-*` 必然失效）；选防线指引固化进 CONTRIBUTING「样式改动与主题断言」。

### 主题包机制（#225，PR #315）

- 主题身份（themeId）、注入（`@layer theme` 包裹）、网络型 CSS 快照（防闪烁）、首帧 `data-theme`、多窗口收敛；dark 变体归并为同 identity 的覆盖层。

### 主题导入与菜单（#307，PR #316）

- Rust 目录 IO 层（扫描 / 递归复制 / zip 解压含 zip-slip 防护）+ 导入纯核心（包结构归一化 / 重名策略 / 体积分档；压缩炸弹按**实际字节**计限、`@import` 越界读取拦截）+ store 接线（索引落盘、读盘补主题、移除与隐藏）。
- 菜单 UX：分组列表 / 变体切换 / 三条导入路径 / 打开主题目录；预装清单机制（`manifest.json` 最小字段集 + `bundle.resources` + 幂等补齐，清单驱动识别 `bundled:<slug>`）。

### 预装第三方主题与许可合规（#308，PR #317）

- 3 款 MIT Typora 主题（Drake / Lapis / Notion，各明暗成对，共 6 个 themeId）随安装包分发。
- 许可登记 `docs/theme-licenses.json`（逐文件 sha256）、随包 `themes/NOTICE`（许可全文逐字节）、`THIRD-PARTY.md` 署名清单；CI 三道门禁：`check:theme-licenses` / `check:theme-manifest` / `check:theme-notice-drift`（生成物与提交一致，手改会被拦）。

### 自研内置主题 + 导出一致性（#226，PR #321）

- 4 套自研主题：技术·亮 / 技术·暗（成对）、纸感阅读（衬线正文，新增 `--content-font`）、高对比 a11y；`builtin:<slug>` 身份 + 构建期文本载体（同步可得，零闪烁）。
- 导出三路同口径（`src/lib/exportTheme.ts`）：PNG 长图复用当前文档样式表（不注入第二份主题 CSS）；HTML 独立文档内联全部样式表（多表 `@import` 统一外提，#322）；PDF 打印不裁切；`data-theme` / `data-theme-id` 元数据对齐。
- Mermaid 跟随（theme 随 `data-theme` 映射 + 缓存 key 并入主题身份 + 主题变化广播重渲染、容器断开自动注销）与 KaTeX 跟随（`--content-math` 继承 `--text`，E2E 以**计算颜色**断言）。

### 主题断言防线加固（#312 / #318 / #319 / #325 / #327 / #332 / #336）

- S9 命名色判据迭代收敛：默认全判命名色、仅非颜色属性白名单放行（#332）；改用 postcss 真解析、只判声明节点、选择器与条件前置不再误报（#335 / #336）；色值形态与函数实参边界（#327）；断言三项补强（#312）。
- S17 CodeMirror 宿主权威收口：编辑器文字色提升到 `&.cm-editor`（0-2-0，#313 / PR #324）、`--code-block-focus` 光标提升到 0-3-0（#325）；S17e Windows 竞态改轮询等待（#343，实测 106ms 竞态窗口）。
- mermaid 工具栏暗色白块修复（未定义 token `--bg` → `--bg-elevated`，#311）；NOTICE 门禁改边界判据 + 生成物漂移门禁接入 CI（#318 / #319，PR #320）。

### asset 协议真机探针与口径守卫（#309 / #334 / #340 / #342 / #347 / #348 / #350 / #351）

- 两个真机探针（均须 `pnpm tauri build --debug --no-bundle` 打包形态，`cargo build` 产物走 devUrl 无 CSP）：
  - `scripts/probe-asset-csp.mjs`：**Windows / WebView2 对 `asset.localhost` 施加 CSP**，`img-src` token 本平台即承重（第一版结论跑反，靠阳性对照自检修正，#309 / PR #337）；
  - `scripts/probe-asset-bg-export.mjs`：asset 背景图 × `html2canvas(useCORS: true)` 导出**不丢图**（`tauri 2.11.5` 实测 exit 0；根因是 asset 协议响应自带 ACAO），#348。
- 退出码口径三处一致（脚本头注释 / CONTRIBUTING「依赖升级」/ `tests/unit/asset-*-probe.test.ts` 逐码对账）；挂起防护（诊断 fetch 5s、渲染 20s 超时哨兵，#342 / #350）；错误出口统一取 message 首行剥 ANSI、CDP 连不上给可读错误（#342）；结论绑定 tauri 版本并进升级清单（#351）。
- 文档同步门禁加固：跳过判定搬进脚本 + 浅克隆信号（#302，PR #329）；首个发布跳过补「必须完整克隆」前置 + 远端 tag 旁证，single-branch 克隆不再吞真实违规（#331 / #334）；docs-sync 真 git I/O 用例显式超时（#347）。

### 文档与仓库卫生（本版发版提交）

- **删除 6 份 issue 过程文档**（`asset-csp-309` / `theme-builtin-226` / `theme-dark-rules-split-223` / `theme-import-307` / `theme-pack-mechanism-225` / `theme-packaging-308`）：实施口径属 PR / issue / 版本设计文档，探针退出码表迁至 CONTRIBUTING「依赖升级」并由守卫测试锚定（引用处：App.css 注释、预装主题 README、NOTICE 生成脚本、CONTRIBUTING 同步改指）。
- **重整 v3.4.0 变更记录**：原条目为高密度长句不可读，CHANGELOG / README / 需求文档 8.2 三处统一改为结构化摘要。
- `.gitignore` 补本地过程产物目录（`tmp/` / `.perf-verify/` / `dist-verify/` / `release-portable/` 等）与本地指引文件。

### 质量门禁

- Vitest **171 文件 / 1843 用例**（基线 v3.4.0 为 146 文件 / 1324 用例）。
- Playwright E2E **232 用例**（基线 v3.4.0 为 196）。
- Rust `cargo test` 本机 Windows **115 通过**（另 1 例 `#[ignore]` 真实 HTTPS 下载用例）；CI 双平台全绿。
- `tsc --noEmit` 零错误；CI 双平台全绿。
- 详见 `docs/v3.5.0 设计文档.md`。

## [3.4.0] - 2026-10-02

> **智能粘贴（Smart Paste）交付 + Benchmark 假 FAIL 根治**：Epic #217 三个子项落地——网页 / 富文本 HTML 粘贴转 Markdown（#219）、Markdown 源码粘贴自动解析（#229）、远程图片落盘与内容哈希去重（#220）；随后 #248–#290 一串「列表 / 任务项往返保真」修复收敛为 `<!-- -->` 锚点统一方案；Benchmark 判定改为「第三个 runner 确认」（#294）。自 v3.3.0 起 **80 个提交（含 36 个 merge）/ 123 个文件（+11147 / −1059）**。从网页、Word、GitHub README、VS Code 里复制内容粘进来就是结构化富文本，图也跟着落到本地。

### 智能粘贴（#219 / #229 / #220，PR #244 / #245 / #246，@TomGoh 主导）

- **HTML → Markdown（#219）**：`html-to-markdown.ts` 纯函数转换器——段落 / 标题 / 列表（含嵌套、任务列表）/ 引用 / 链接图片 / 代码块 / GFM 表格 / HTML 实体，识别 Google Docs 与 Word 的 span 样式和 `MsoListParagraph`；布局表格按块展开、>6 层嵌套提升为兄弟项（内容不丢）；强调定界符按 CommonMark flanking 规则处理。`sanitizeHTML` 新增 paste 模式（危险标签整棵丢弃、未知块级容器改写 `div`、行内标签拆包），`isSafeUrl` 堵 `java\nscript:` 类混淆。接线在 ProseMirror `readHTML` / `parseSlice` **之前**接管（否则 5000 元素降级纯文本的主线程保护形同虚设）；标题 / 列表 / 代码块 / 表格保持闭合独立成块；一次粘贴 = 一个撤销步；私有区占位字符（U+E000–U+E006，与图标字体码位冲突）统一编码为字符引用并在解析后还原。
- **Markdown 源码粘贴（#229）**：`markdown-detect.ts` **至少 2 类独立信号**才认定（14 类信号，任务列表单独成类，只扫前 64KB）——宁可漏判不误判；判定成立走与 HTML 路径同一出口；新增 `MAX_MARKDOWN_PASTE_CHARS`（64K）主线程保护（实测 160KB 卡死约 6s、1.1MB OOM）；仅粘贴事件解析，拖放保持原行为。
- **远程图片落盘 + 去重（#220）**：Rust `download_remote_image` 只接受 http/https、重定向 ≤5 次、**不发送 Referer**、单图 ≤10MB（流式读取超限即中止）、按**魔数**识别格式（SVG 一律拒绝）、403 单独标记提示防盗链；`find_asset_by_hash` 先按大小过滤再算 SHA-256。图片先以远程 URL 即时插入（不被网络阻塞），后台并发 3 下载后替换为 `assets/` 相对路径，失败 / 超时 / 超限保留远程引用；撤销回放重新入队（#251）。
- **新增可自定义快捷键「粘贴为纯文本」**（`mod+shift+v`；macOS WKWebView 兜底读剪贴板并吞掉迟到的原生 paste）。

### 列表 / 任务项往返保真（#248–#290）

Smart Paste 落地后暴露的「parse → serialize → parse 不幂等」家族问题，统一用不可见的 `<!-- -->` 锚点：

- #248 表格单元格内链接 / 图片的目标、标题与 `alt` 中的 `|` 不再拆裂 GFM 列结构（PR #255）；#249 相邻同型列表插分隔保边界与编号（PR #256）。
- #264 / #266 列表项内各块的拼接纳入统一分隔（此前绕开了 `joinBlocks`），修正 `listBlockKind` 对裸标记 `-` / `3.` 的漏判（PR #265 / #267）。
- #268 首块是子列表的列表项不再写出字面 `<br />`——根因在 `list_item` schema 补出的空段落，新增 `markdown-serialize.ts` 写盘前剔除结构占位段落（PR #269）；#272 空列表项改「保留段落、换掉内容」（PR #278）；#273 任务标记独占一行、子列表不丢（PR #279）；#284 空任务项改非空锚点防 checkbox 丢失（PR #287）；#286「空任务项 + 子列表」不再把勾选项退化成普通列表，锚点收敛到 `TASK_ITEM_ANCHOR`（PR #289 / #292）。

### Benchmark 判定：假 FAIL 根治（#270 / #274 / #285 / #291 / #294）

- **#270**：派生指标的佐证改用**终判证据基础**（「本场景存在同样被判 FAIL 的主指标」，杜绝已判 WARN 的主指标发豁免券）；小基数计数指标新增推导地板 `effectiveAbsMin = max(登记常数, 1.5×历史极差)`（只收紧不放松）；基线参考值改 `max(全历史中位数, 最近 4 点中位数)`——只跟随环境变慢上抬、刻意不下压。
- **#274 / #285**：生效地板披露边界修正（等于登记常数不算抬高、无登记常数不列入），判据抽到 `judgment.isRaisedFloor` 供单测直接断言。
- **#291**：`benchmark.yml` 加静态组名 `concurrency`（`queue: max`、`cancel-in-progress: false`）全局串行——共享 runner 争用会让首轮与复测**双双**变慢、直接穿透独立 retest 防线。
- **#294**：**「双超即 FAIL」改为第三个 runner 确认**——`confirmVerdict(overRounds)` 要求参与判定的每一轮都超、末轮回落即降 WARN；新增 `--phase=confirm` / `retest2.json` / `UNCONFIRMED` / 三轮终判；标定越界只决定要不要再验一轮、不作 FAIL 抑制门禁；退出码「更根本的结论优先」（`UNMEASURED` / `UNCONFIRMED` → exit 2 优先于 FAIL 的 exit 1，确认轮整轮没测到属链路故障一律 exit 2）；补上此前完全缺失的编排层入库测试 `perf-orchestration.test.ts`（读 YAML 契约 + 桩端到端）。
- 真实证据：PR #295 自身 CI 在无演练钩子下跑出真实三段路径——`searchMs.p95` 的 R1/R2 = 559.8/685.5 双超被第三轮（505.4）判为 `WARN（末轮回落）`，FAIL 0、exit 0。

### 其他修复

- **#241** 搜索代次改由 Rust 侧分配，消除多窗口「后开窗口被永久判过期」（PR #261）；**#247** L 档单测超时按档位放宽、单场景超时降级「未测量」不再整轮作废（PR #260）；**#257** 托管测试期定时器消除随机 `exit 1`（PR #262）；**#259** 会话标定披露两轮偏差（PR #263）；**#252** PR 触发 Build 只跑 test job、打包 job 显式跳过（PR #253）；**#277** 删除无调用方导出 `isOverIgnoringNoise`（PR #283）。

### 社区贡献

- **@TomGoh（Haoze Wu）** 主导本版**智能粘贴整条特性线**——三个子项全部由他完成（#219 / #229 / #220，PR #244 / #245 / #246），并修掉列表项内两类子列表分隔锚点缺失（#264 / #266，PR #265 / #267）：本版共 **5 个 PR / 13 个提交**（含 4 个分支合并提交）。

### 质量门禁

- Vitest **146 文件 / 1324 用例**（基线 130 文件 / 942 用例）；Playwright E2E **196 用例**（基线 181）；Rust `cargo test` CI **ubuntu 103 / windows 107 全绿**（另 1 例 `#[ignore]` 的真实 HTTPS 下载用例）；`tsc --noEmit` 零错误。
- 每个修复均带「先红后绿」验证（去掉修复后精确失败）。
- 详见 `docs/v3.4.0 设计文档.md`。

## [3.3.0] - 2026-09-25

> **Quick Open 交付完成**：Epic #222 的两个子项一并落地——子项 1/2 #227（PR #240）把忽略规则收敛成唯一真值源并新增 Rust 工作区文件索引，子项 2/2 #228（PR #242）在其上做出键盘优先的快速打开面板；#243 补齐符号链接断言，闭合 #222 计划 §7.1 清单。自 v3.2.0 起 21 个提交（含 3 个 merge 提交）/ 41 个文件（+3707 / −213，不含本版发版文档提交）。`Ctrl/Cmd+P` → 输入几个字符 → 回车，打开文件不再需要鼠标逐层找目录。

### 子项 1/2：忽略规则唯一真值源 + 工作区文件索引（#227，PR #240）

**根因（三处 issue 未写到的实情）**：忽略黑名单实际有**三份**（`searchIgnore.ts` 14 项 / `search.rs` 同 14 项 / `commands/mod.rs` 5 项子集，靠注释手工同步）；前端那份是**死代码**（全仓只被自己的测试 import，生产零调用）；**`.gitignore` 完全不生效**——`venv/`、`vendor/`、`Pods/`、`__pycache__/` 里的 `.md` 会被全局搜索扫到，索引建起来后该问题会被放大。

- **`commands/ignore_rules.rs` 成为唯一真值源**，忽略来源穷举三项：默认目录黑名单（沿用原 14 项，集合与语义不变）、工作区内 `.gitignore`（含嵌套子目录）、点号前缀隐藏项。明确**不启用** `.ignore` / git 全局排除 / `.git/info/exclude` / 祖先目录 `.gitignore`；`.ignore(false)` 显式关闭——旧实现也不读它，但把「不生效」写成契约 + 用例锁定，防默认值将来变化。
- **`hidden(false)` + 自行按点号判定**：不复用 ignore crate 的 Windows 隐藏属性判定，否则带隐藏属性的普通文件会被连带过滤，与文件树语义不一致（`#[cfg(windows)]` + `attrib +h` 用例锁定）。
- **新增 `list_workspace_files` 命令**：`MAX_INDEX_FILES = 50_000` + `truncated`；路径字节序升序（与历史 `files.sort()` 一致，保证分片合并顺序确定）；平台原生分隔符；`root` 为文件时不特判（由 walker 产出自身，避免两份 markdown 判定漂移）。
- **代次改由 Rust 侧分配（评审裁决：改机制而不是改注释）**：`fetch_max` + 各 webview 独立计数器 = 「先到的窗口永久胜出、后开的窗口被饿死」，与注释声称的「后发起者胜出」相反；改为 Rust 侧 `fetch_add(1) + 1` 严格单调，「最新请求胜出」跨窗口自然成立，前端因此**零状态**。`INDEX_GENERATION` 与 `SEARCH_GENERATION` **刻意分离**——共用一个计数器会让「打开 Quick Open」把在途的全局搜索取消掉。
- **测试竞态结构上消除（P2-1）**：取消链路改为注入固定桩、代次分配与过期判定改为接收计数器引用，仅剩「索引/搜索代次不同源」一个用例写全局并与 `search::generation_cancel_semantics` 共用测试锁；**证据边界如实说明**——摘掉锁连跑 15 轮未复现失败，故修复依据是**结构性**（窗口在任何调度下都不复存在）而非统计性复现。
- **行为变化（已裁决）**：文件树忽略目录 5 → 14 项，**实际新隐藏的只有 `coverage/`**（`out` 原就在旧清单、9 个点号条目原就被点号判定覆盖；并更正了上一轮「`out/` 不再显示」的错误描述）；全局搜索新增 `.gitignore` 过滤（结果为**减少**，用户预期内）；隐藏项语义统一为点号前缀（不含 Windows 隐藏属性）。
- **性能**（合成树、交替顺序各 5 轮取中位数）：1 万文件 **1.543 s → 52 ms**、5 万文件 **7.536 s → 257 ms**（均 ~29×，线性）；差异来自旧实现每条目多调 `is_dir()`/`is_file()`（Windows 上是额外 stat）与每文件名一次 `to_lowercase()` 分配。不进 CI 门禁，仅作后续基线。

### 子项 2/2：Quick Open 面板（#228，PR #242）

- **索引缓存层 `workspaceIndex.ts`**：懒构建 + `INDEX_TTL_MS = 30_000` + stale-while-revalidate（TTL 过期**先返回旧结果**再后台重建，不出现空面板等待）+ 失效 + 失败降级 + 单文件模式候选集；`fileTree.ts` 的 `refreshTree` 成功后失效缓存——重命名/删除/另存为转正都以它为出口，**失效点只有一处**。
- **`invalidateEpoch` 世代号（评审 P2-1，阻塞项）**：失效拦不住「在途请求落定后写回」——旧清单会以新 `builtAt` 被当成新鲜数据，TTL 内一直读到重命名前的路径。修法为发起前捕获 epoch、落定时比对，**并额外**标记 `stale` + 立刻补一次重建（只挡住回写的话，调用方仍会渲染到失效前的旧清单）。
- **递归消费 `refresh` 链（TomGoh 复审 P2，真 bug）**：面板只挂一层 `.then`，`fresh.refresh` 被丢弃——只要**一次**失效落在「TTL 后台重建在途」窗口里，就会渲染中间版本且永远等不到最终数据；改为可自引用的 `consume` 递归跟进到 `refresh === null`。
- **单文件模式 relPath 基准（TomGoh 复审 P2，真 bug）**：`relativeToRoot` 对基准外路径返回 basename，而单文件模式的 rootPath 只是其中某个文件的父目录 → `/a/report.md` 与 `/b/report.md` 无法区分、搜 `b/report` 搜不到；新增 `commonParentDir()` 取最深共同父目录。未改用完整路径：绝对嵌套深度会进打分，2/级 惩罚可能压过更近打开的文件。
- **两条 mint 路径统一兜底**：epoch 与 TTL 路径产出的 `refresh` 都可能在「已取消」路径失去消费方，补重建失败会冒出 `unhandledRejection`；统一到 `startBackgroundRebuild()` 在 **mint 处**兜底——模块自己保证不产出孤儿 promise，任何调用方都受益。
- **打分排序纯函数 `quickOpenScore.ts`**：`已打开(+1000) + 最近打开(0~100) + 匹配档位分(0~100) − 深度×2`，六档取最高不叠加；排序键 `score↓ → relPath(小写)↑ → 绝对路径↑`，全部 code-unit 比较（**禁 `localeCompare`**，保证跨平台 / 跨 locale 确定）。**修正计划书**：深度惩罚必须是 `− depth * 2`（原书写 `+`，会让越深的文件越靠前，与「优先根附近文件」相反）。
- **面板 UI `QuickOpenPanel`**：实时过滤、↑/↓、Enter、Esc；`MAX_RENDERED_RESULTS = 200` + 底部提示，**不做虚拟滚动**（上限已把 DOM 封顶 200 行，为被封顶的列表引入虚拟化等于无实际作用的代码；且虚拟滚动 + 键盘高亮是已知易 flaky 区域）；空态 / 错误 + 重试 / 打开失败保持面板开启（失败以 `role="alert"` 面板内提示，不隐藏列表以便改选）。
- **可访问性用 combobox 模式**：焦点**始终留在输入框** + `aria-activedescendant` 指向当前项 + `aria-label`（否则屏幕阅读器只念「组合框」）+ `aria-expanded/controls/autocomplete`；面板声明 `aria-modal="true"` 故补**焦点陷阱**（Tab / Shift+Tab 双向环绕）让该语义名副其实。**未复用 `useMenuA11y`**——它会把 DOM 焦点移到 `[role="menuitem"]`，夺走输入框焦点、打断连续输入，与该条目要求的 `aria-activedescendant` 互斥。
- **IME 组字守卫**：组字期间（`e.nativeEvent.isComposing`）的 Enter / 方向键不是命令——拼音按 Enter 确认候选原本会同时打开文件并关掉面板；同类扩展到面板的 Esc 关闭监听（组字期间 Esc 通常是取消候选）。用例含正向对照（组字结束后同一按键仍生效），防守卫过宽。
- **模态互斥收敛**：`modals.ts` 新增 `resolveModalAction` 三分支，`App.tsx` 的 6 个模态布尔量收敛为单个 `activeModal`，`requestModal` 成为**唯一**归并点；**模态层提为 `modalLayer` 并在两个分支都渲染**——禅模式分支此前不渲染模态而 `requestModal` 仍置位，形成全局静默锁（`mod+p` 无反馈、随后的 `mod+shift+f` 被 `ignore` 吞掉），并顺带把 `ConflictDialog` 纳入该层（阻塞式确认弹不出来 = 保存被静默卡住）；Esc 层级经 `GlobalShortcutHandlers.isModalOpen` 让位给模态自身监听（已核对六个模态都有 Esc，不会变死键）。
- **快捷键 `mod+p`**：与 Typora / VS Code 一致；实测备选键 `mod+shift+p` **同样**被占用，溯源为 CM `defaultKeymap` 内嵌 emacsStyleKeymap 的 `Ctrl-p`，按项目**早已为同源 Ctrl-n 做过的过滤**一并处理（代价：源码模式下 emacs 风格 `Ctrl-p` 让位；`shortcuts.test.ts` 断言锁定，防 CM 升级漂移）。
- **性能实测**：Rust 遍历 5,000 文件中位数 **20.3 ms**（验收线「< 2s」，约 100× 裕量；50,000 文件 154.9 ms，线性）、打分排序 5,000 候选 **1.8 ms**、渲染行数 **≤ 200**、打字**不触发**磁盘 / 索引工作（均为确定性断言）；**真机 DOM 渲染耗时无有效自动化手段量化**（happy-dom 随行数陡增，不是 DOM 计时的有效仪器），按计划 §7.6 属**人工核对**项，不写成「已验证达标」。

### 测试补全（#243，闭合 #222 计划 §7.1 第 3 项）

- 计划 §7.1 的 15 项行为清单逐项对账后，只有第 3 项「目录符号链接不被跟随（不成环）」**没有断言**：行为本身是对的（`ignore` crate 的 `follow_links` 默认 `false`，且目录链接会落到 `!is_file` 分支 `continue`），但将来谁把 `follow_links` 打开都不会有测试变红。补 `directory_symlinks_are_not_followed`（同时建指向真实目录的链接与**自指链接**，被跟随即无限递归；Windows 用 `mklink /J` 目录联接，无需管理员 / 开发者模式）与 `file_symlinks_are_treated_as_files`（锁定「只跳过**目录**链接、文件链接按文件处理」这条既有语义）。
- **环境守卫口径订正**：评审指出原叙述把单一环境的表现当成通用语义——独立复测确认 **`Err(1314)`（特权不足）与本机 `Ok` 但 `link.exists() = false` 两种表现都真实存在**（取决于进程环境），故跳过判据落在「链接确实可用」（`!created || !exists()`），注释不再宣称单一机制。变异验证：`follow_links(true)` → 目标用例精确失败。

### 质量门禁

- Vitest **130 文件 / 942 用例**（基线 126 / 869；#242 新增 73 例）、Playwright E2E **181 用例**（基线 171 + Q1–Q10）、Rust `cargo test` CI **ubuntu 85 / windows 90 全绿**（#240 新增 29 例、#243 新增 2 例）；本机发版实测 **90 通过 / 0 失败**，与 CI windows 侧逐数吻合（历史上曾记为「85 通过 + 3 个 symlink 用例失败」，那是未开启开发者模式的环境差异，非代码问题）、`tsc --noEmit` 零错误、`vite build` 通过、rustfmt 0 diff。
- **变异验证 21 项全部精确命中**（#240 七项 / #242 十三项 / #243 一项）；并主动删掉一条**不成立**的断言——原想锁定「rank 不重复计算档位分」，写完发现算两遍断言照样绿，该约束改由 `scoreCandidate(candidate, matchScore)` 的类型签名保证。
- CI：PR #242 run [35613352774](https://github.com/zhkp/InklingMD/actions/runs/35613352774) 全绿、PR #243 run [35756802502](https://github.com/zhkp/InklingMD/actions/runs/35756802502) 全绿（`build.yml` **不在 PR 上自动触发**，由 `gh workflow run "Build" --ref <branch>` 手动派发）。
- 详见 `docs/v3.3.0 设计文档.md`。

## [3.2.0] - 2026-09-13

> **性能回归防线基建**：关闭 issue #216，合入 PR #231 → 09-14~09-16 四轮评审加固（PR #232 / #235 / #237 / #239），**本版本为重发**，总计 86 个文件（+12817 / −8，含基线数据），详见文末「发布后加固」。**本版本不含产品代码改动**（`src/`、`src-tauri/` 零改动），全部为工程质量投入——把「这次改动有没有把性能改坏」从主观感受变成**有基线、有噪声门槛、有退出码**的客观结论。

### 为什么做（三个已暴露的痛点）

1. **有回归却看不见**：性能没有基线，只能等用户实测反馈（v3.1.0 的 #212 万行文档掉帧即如此——120Hz 用户先察觉，60Hz 环境不易暴露）。
2. **有阈值也判不准**：共享 runner 上同一份代码的跨运行漂移极大。实测 5 次同代码运行的跨运行 3σ——`inputSyncMs` 1.25ms（占基线 66%）、`saveMs` 32.5ms（61%）、`longTaskMs` 161ms（53%）、`ttiMs` 241ms（27%）；而 vsync 量化的 `frameMs.p95` 只有 0.39ms（2.3%）。**"哪个指标能分辨多大差异"是环境属性**，15% 这类固定百分比本身就低于多数指标的噪声（开发中实测同一份代码被连续判 5 次"回归"）。
3. **尖刺漏检**：只看中位数会漏掉「每 10 帧一次 40ms 尖刺」这类周期性卡顿。

### 测量（`pnpm run benchmark`）

- **6 场景 × 4 档位**：打开 / 连续输入 / 滚动 / 编辑内查找 / 标签切换 / 保存；S=1k、M=5k、L=2 万、XL=5 万行。`quick` 档 16 个组合约 2.5 分钟。fixture 按真实负载生成（每 10 节一个 Mermaid 块、每 5 节一张真实图片），并为打开/滚动提供纯文本对照。
- **指标**：样本型 `ttiMs` / `inputPaintMs` / `inputSyncMs` / `frameMs` / `switchMs` / `searchMs` / `saveMs`（median 与 p95 双行参与判定）+ 派生标量 `longTaskMs` / `longTaskCount` / `longFrameCount` / `jankCount` / `jankRatePct` / `cls` / `heapDeltaMB`。
- **原始采样落盘**（含 `mode` 与绝对判定资格），判定可事后独立复算，不会因执行环境变化翻转结论。
- **高刷与真机口径**：`PERF_HEADED` / `PERF_UNCAPPED` / `PERF_FRAME_BUDGET_MS` / `PERF_DOC_FILE` / `PERF_REPEAT`。

### 判定（三层并行，缺一不可）

- **噪声门槛（3σ）**：基线为每个指标保留最近 8 次运行的聚合值，σ 由此估计；**参考值用历史中位数**（滚动参考，避免单点基线把整批指标判成改善/恶化）。变化未超 3σ 时判 WARN 并标注「变化在运行噪声内（3σ=…）」而不是 PASS——确实动了，但幅度不可行动。历史不足 3 次时显式退化为「百分比 + 绝对地板」并写在报告头部。
- **判定分层**：主指标（`ttiMs`/`frameMs`/`switchMs`/`searchMs`/`saveMs`/`inputSyncMs`/`inputPaintMs` 及其 `.p95`）可单独判 FAIL；派生指标需同场景有主指标佐证，否则 WARN 并标注原因。小量级指标另有**实测绝对地板**（`inputSyncMs` Δ≥1ms、`saveMs` Δ≥8ms 等，`.p95` 行继承）。
- **两阶段复现**：首轮超阈值 → 只复测该场景 → 仍超判 FAIL，回落判 WARN；退出码 `0`/`1`/`2`（2 = 没测到，别当成"没回归"）。
- **绝对目标**：滚动场景帧间隔 p95 ≤ 2×帧预算、掉帧率 ≤10%，**仅在定向模式（headed/uncapped）产出**（headless 的 vsync 锁 60Hz 衡量的是机器忙不忙，不是代码质量），判定资格随采样落盘。
- **基线身份 = 测量配置**：`.perf-baseline/[local/]<profile>/<mode>/r<rounds>/<id>.json` —— headless 日常回归与 uncapped 定向验证各自维护、互不覆盖；fixture（被测对象）不进路径，换文档即同路径重建历史。
- 控制台 WARN 摘要按成因分组（复测回落 / 未复测 / 无主指标佐证 / 运行噪声内 / 低于绝对地板）。

### 工程质量

- **新增 CI 工作流** `benchmark.yml`：PR 触发、**不阻断合并**，上传采样与基线产物并写入 Job Summary；`update_baseline` 手动触发用于重建基线。
- **单测 760 → 869 例**（126 文件），perf 相关 9 个文件覆盖判定策略、可比性矩阵、绝对判定资格、绝对失败路径、基线历史累积、CLI 参数映射；两个端到端测试用**子进程真实跑 `report.mjs` 全流程**，断言打在编排交接点（如 check 阶段的复测清单）而非只看终态。
- 每个修复均带**变异验证**（改坏被测行为 → 新测试必须失败），并据此修掉了三条真实断链：绝对判定的 FAIL 路径曾被复测筛选架空（用户跑 120fps 验证时超标却拿到绿灯）、`--scenario` 参数解析了却无消费点（argv 形式静默全量跑）、基线历史跨测量模式污染（σ 被污染后真实回归被判成抖动）。
- `CONTRIBUTING.md` 新增「性能 Benchmark」完整章节（判定规则、基线维护、可比性五维、噪声门槛）。

### 发布后加固（2026-09-14 ~ 09-16，**本版本为重发**）

> 09-13 首次发布的 v3.2.0 资产只到 PR #231。此后 benchmark 又经历四轮评审加固（PR #232 / #235 / #237 / #239，关闭 #233 / #234 / #236 / #238），
> 本次以**当前 `main` 重建 tag 与安装包**——版本号不变，基线数据一并重新播种。

**PR #232（09-14）——判定可信度**

- **检出下限显式披露**：报告列出 3σ ≥ 参考值 30% 的指标并注明「这些指标只能检出更大的变化，行上的 PASS 不等于没问题」——「假 FAIL 会被人发现，静默漏检不会」，宁可把"测不出来"说清楚。
- **整机漂移迹象披露**：互不相关的指标大面积同时变差时显式提示（判定不变，只披露）——共享 runner 上「机器慢」与「代码慢」无法仅凭报告区分，必须先说清楚（#234 实测一次慢会话里 88% 的相对行同时变差、中位 Δ +18.7%）。
- **判定覆盖口径修正**：覆盖只算**相对行**（绝对行不构成相对覆盖）；空指标基线同样计入"未覆盖"；覆盖不足时必须显式失败——不允许"没比"伪装成"没回归"，也不允许 `exit 1` 抢先掩盖覆盖问题。

**PR #235（09-15，#233 / #234）——复测独立性与基线维护**

- **复测拆到独立 runner（#234）**：`benchmark` + `retest` 两个 job——首轮只做测量 + check，检出疑似回归才把清单移交**新 runner** 复测并出 final 判定。同 runner 顺序复测无法过滤"整台 runner 变慢"的会话（两轮一起超阈值、穿过「连续 2 次」过滤）；换 runner 后两轮才统计独立。无嫌疑的常规运行仍只有 1 个 job。
- 编排抽成纯函数 `planRetestPhases` + 6 例单测；新增 `PERF_SPLIT_RETEST` / `PERF_RETEST_ONLY` / `force_suspects`（可确定性演练移交路径，不必等真实回归）。
- **基线维护纪律（#233）**：目标 8 点、**每次发版后补 1 次**、必须串行、**不要与 PR/发版检查并发**（共享 runner 争用会让当次基准整体变慢）；quick 基线补到上限 8 点。
- **播种产物名写清**：检出疑似回归时基线更新发生在 retest job，须取 `perf-benchmark-<profile>-retest`——取 job1 产物等于本次播种静默丢失（两个 job 的 Job Summary 均就地提示）。

**PR #237（09-16，#236）——环境归因**

- **会话标定负载**：每次运行在页面内跑一段**与编辑器代码无关**的固定工作量（1500 个节点的 DOM 构建/样式/布局 + 2000 万步纯计算，本机实测 ≈36ms），落到 `probeMs` / `probeLayoutMs` / `probeCpuMs` 并进基线。
- 它**进基线但不参与判定**（机器变慢不是代码回归）：报告据此给出**环境归因**——本次机器 vs 基线参考、是否超出历史范围（实测标定值分布即"机器档位"分布，双峰下 3σ 不适用，改判"是否超出历史范围"）。
- **两轮对账**：复测 probe 超范围 → 「复测环境异常，FAIL 未必成立」；首轮超范围而复测在范围内且 FAIL 复现 → 「回归在两台 runner 上复现」；无复测数据 → 明确写"本次没有复测轮"（不无中生有）。
- **覆盖边界如实声明**：只覆盖 CPU 与 DOM 构建/样式/布局，**不含 IO / 网络**。
- 用 #234 那次慢会话的真实产物回放验证：历史原样时报告无任何环境归因，注入慢标定值后即给出「复测环境异常，FAIL 未必成立」。

**PR #239（09-16，#238）——文案与白名单一致**

- 报告「判定分层」行的主指标名单改为从 `PRIMARY_METRICS` **派生**（原先手写，含一个不存在的 `inputMs`），并加"名单逐字等于白名单"的断言防漂移。

### 统计口径与测试

- 版本范围：`git diff --stat v3.1.0..main` → **86 个文件（+12817 / −8）**：40 个基线数据、34 个 tests、2 个 docs、`CONTRIBUTING.md` / `README.md` / `vitest.config.ts` / `package.json` 各 1；`src/` **零改动**，`src-tauri/` 仅 3 处版本号（`Cargo.toml` / `Cargo.lock` / `tauri.conf.json` 各 1 行）→ **不含产品行为变更**。
- 质量门禁：Vitest **126 文件 / 869 用例**、Playwright E2E 171 用例、Rust `cargo test` 59 用例（Windows；本机 56 通过 + 3 个 symlink 用例受「未开启开发者模式」限制——测试守卫失效，非代码问题，CI 全绿）、`tsc --noEmit` 零错误、CI 双平台全绿。
- 使用入口：`pnpm run benchmark`；详见 `docs/v3.2.0 设计文档.md`。

## [3.1.0] - 2026-09-07

> **性能与测试可靠性修复**：关闭 2 个 GitHub Issues（#212、#214），合入 2 个 PR（#213、#215），3 个代码提交、10 个文件（+747 / −82，不含发版文档提交）。v3.0.0 大版本质量攻坚后收到的两份实测反馈——高刷屏大文档滚动掉帧，以及 #136 门禁用例的首跑 flaky——一并收敛。

### 万行复杂文档滚动流畅性（#212，PR #213）

- **根因**：#136（v2.8.0 引入，PR #139 落地）的模式切换锚点缓存 `cacheTopPos` 在滚动路径上每帧执行 `view.posAtCoords`——其内部 `elementFromPoint` 在代码块懒挂载 / 图片 / Mermaid 持续脏化布局时，每帧强制同步重排整篇文档（实测单次 6~32ms，120Hz 帧预算 8.33ms 被吃满），万行复杂文档滚动帧率跌至 ~60-68fps。自 v2.8.0 起影响所有含大量代码块 / 图表 / 表格 / 图片的大文档用户。
- **修复（机制换血而非降频）**：把锚点采样从「滚动路径每帧」改为「切换指令触发时同步采样」——`setTabSourceMode` 翻转 `sourceMode`（React 将 `.md-editor-wysiwyg` 置 `display:none`）之前，经新增注册表 `lib/wysiwyg-anchor-sampler.ts` 同步采样视口顶部内容锚点（此刻编辑器仍可见，`posAtCoords` / `scrollHeight` 几何现场读可靠）。切换由 click/keydown 离散事件触发，React 同步 flush，采样与切换消费之间无滚动事件可插入，锚点必然新鲜——比旧 B1「切换时 flush 待执行 rAF」更稳，覆盖「滚动进行中不等停稳立即切换」的竞争场景。滚动路径几何读取归零，仅保留停歇 150ms 后的防御性保鲜补采。锚点缓存语义（含代码块不透明 nodeview 的 `blockStartAtTop` 吸附）与 #139 完全一致。
- **p99 尖刺治理（次要项）**：①outline-tracker 的失效检测与 `rebuildHeadingTops`（425 标题批量 rect，单次 27ms 强制布局）从滚动采样路径移到滚动停歇 200ms 后，滚动帧保持纯二分；②CM6 代码块懒挂载由「IO 回调即挂载」改为「入队 + 滚动让位（250ms 无滚动）后每帧最多挂载 1 个」，消除同帧批量挂载的 25~75ms 帧尖刺（占位 `<pre>` 等高，无视觉跳变）。
- **实测**（本机 headless 60Hz，万行 1200 代码块文档，rAF 25px/帧 × 360 帧）：median **16.7ms（满 vsync）**、p90 16.7ms、max 33.4ms（个别 vsync 漏帧量化值）、超过 2×median 的帧数 **0**。对照 issue 基线：v3.0.0 @120Hz median 16.6ms（掉帧一半）。120Hz 精确复测建议在 120Hz 开发机按 issue 方法学复核。
- **新增回归用例**：`tests/e2e/source-mode-scroll-race.spec.ts` C1/C2——万行级 + 1200 代码块文档，rAF 连续滚动 30 帧**不停稳**、最后一帧内同步切换，断言源码侧视口顶部内容与切换瞬间 WYSIWYG 视口顶部内容一致（内容锚点级断言）。现有 #136 门禁均「停稳后切换」，此用例补齐滚动在途切换的竞争窗口。

### #136 门禁用例 B 首跑 flaky（#214，PR #215）

- **根因**：`source-mode-scroll.spec.ts` 用例 B 前置断言存在高失败率 flaky（main 33%、被 CI retries:2 掩盖）。`buildLongDocInWysiwyg` fixture 在文档顶部进入源码模式灌长文，退出时 #136 过渡恢复的 settle 收敛循环（最长 30 帧）按「进入前锚点」持续校正滚动回顶部；fixture 退出后仅 `waitForFunction(scrollHeight)` 等布局撑起、不等过渡收敛，调用方紧接着的 `scrollTop = scrollHeight` 滚底赋值与 settle 剩余帧竞争被拽回。
- **修复**：fixture 退出源码模式后改用 `waitScrollConverged`（scrollTop + scrollHeight 连续 3 次稳定，同时覆盖布局撑起与过渡收敛）再返回，与用例 A 既定路径对齐。产品代码不改动——settle 有 30 帧上限与 <1px 收敛即止，覆盖窗口属模式切换过渡的既定行为。
- **验证**：用例 B `repeat-each=20` → 20/20（修复前 1/10 失败）；全量 E2E 无 retries 下无 flaky。

### 统计口径与测试

- 版本范围：`git diff --stat v3.0.0..main` 10 个文件（+747 / −82），全部为 src / src-tauri / tests。
- 质量门禁：Vitest 116 文件 / 760 用例、Playwright E2E 171 用例（新增 scroll-race C1/C2）、Rust `cargo test` 59 用例（Windows；ubuntu 55，4 个 `#[cfg(windows)]` 用例不参与编译）、`tsc --noEmit` 零错误、CI 双平台全绿。



> **主版本发布**：自 v2.8.1 以来最大规模的一次质量攻坚，共关闭 **45 个 GitHub Issues**（#146–#188、#192、#200）、合入 **19 个 PR**（#189–#211），涉及 61 个代码提交、113 个文件（+8486 / −722 行，不含发版文档提交）。本版本不含新功能，全部投入于**数据安全、竞态治理、崩溃兜底、性能优化、安全加固与可访问性**六个方向，使应用的可靠性基线整体抬升一个层级。

### 数据安全与文件操作（Rust 侧加固）

- **Windows 写入回退路径非原子（#146）**：原子替换失败后的回退分支原本「先删目标再 rename」，中间存在进程被杀即永久丢失文件的数据窗口。改为最多 4 次 × 50ms 退避的原子替换重试，全部失败则**保留原文件并报错**，绝不留下已删未建的中间态。新增 `replace_file_with_retry` 3 例 Rust 单测（可替换 / 独占占用保留原件 / 临时文件缺失保留原件）。
- **跨盘移动失败 + 目标存在性检查 TOCTOU（#161）**：`rename_path` 不支持跨卷移动，且 `exists()` 检查与替换式 `fs::rename` 之间存在「目标被并发创建后静默覆盖」的窗口。改为文件移动优先走**「硬链接 + 删源」原子占用目标名**（目标已存在时以 `AlreadyExists` 原子失败，闭合 TOCTOU 窗口；硬链接跨卷不支持时回落）；`fs::rename` 跨卷失败（`ERROR_NOT_SAME_DEVICE`/`EXDEV`）回退为**递归复制 + 删源**，复制失败时源原件保持完整、文件残块尽力清理，不再把裸 OS 错误抛给用户。
- **读取编码错误生硬 + 无大小上限（#159）**：`read_text_file` 增加 **10MB 大小护栏**（先元数据判断，防止数百 MB 文件整体读入内存并经 JSON IPC 传输）；非 UTF-8 与超限场景返回**结构化错误标记**（`ENCODING_UNSUPPORTED` / `FILE_TOO_LARGE`），前端可据此给出可读提示而非原始 `FromUtf8Error`。
- **删除文件快照的两处竞态（#166）**：快照早于序列化防抖发布采集、在途读取在删除后生成漏网 tab，两处时序缺陷一并修复。
- **重命名与在途文件读取竞态（#177）**：重开文件可能拿到陈旧内容、加载状态永久卡死。修复后重命名期间的在途读取能正确收敛。
- **读取在途重命名产生幽灵 tab（#200，PR #199/#207）**：#177 修复后的已知边界——读取在途时重命名，完成后 `ensureTab` 仍按旧路径创建幽灵 tab。改为读取完成后按**当前路径**归属 tab；共享在途请求的「加入方」也能拿到落定路径（PR #207 评审项），堵住并发幽灵 tab 与黑名单漏拦。

### 保存与冲突链路

- **全局 saving 标志按整个工作区生效（#148）**：任一保存挂在对话框期间，其他标签页的保存被静默吞掉。改为 `OpenTab` 各自持有 `saving` 标志，`saveCurrent` 只拦本 tab 重入；`switchTab` / 写盘完成 / 异常路径的顶层 `saving` 镜像统一从活跃 tab 派生。
- **自动保存遇非交互冲突后无限 2s 重试（#149）**：无退避、无错误态、每轮全量读盘。`conflictPending` 期间**暂停自动保存**，消除空转；失败退避计数 `failCount` **按文件隔离**，A 文件的失败不再拖慢 B 文件。
- **conflictPending 冲突解决后不清除（#164）**：`reloadFile` 统一清除 tab 与镜像的 `conflictPending`，冲突经重载 / 另存副本解决后状态栏不再误报、指示器点击恢复有效。
- **文件监听重载决策竞态（#170）**：`useFileWatcher` 重载决策前 flush 发布防抖、弹窗后复核 dirty，消除「丢编辑」与「重载失效」两类竞态（PR #208 评审项：冲突流读盘往返后再次 flush，把 `localContent` 收进尾部输入）。
- **冲突对话框层级与键盘可达性（#186）**：层级低于全局搜索 / 快捷键面板导致被遮挡，补 Esc 关闭与打开时的焦点管理。

### 编辑器与查找替换

- **空替换串点击替换直接崩溃（#178）**：`schema.text("")` 会抛 `RangeError: Empty text nodes are not allowed`。改走 `tr.delete`，`replaceCurrent` / `replaceAll` 显式接收替换串参数。
- **关闭查找面板后高亮残留（#185）**：`SearchPanel` 卸载时 dispatch `clear`，关闭 / 切源码模式后高亮立即清除（此前需切换文件才消失）。
- **查找面板打开时编辑性能劣化（#151）**：`replace` 移出搜索 effect 依赖（不再每敲一字符全文重扫并拽动视口）；`SearchOpts` 移除仅面板使用的 `replace` 字段；`DecorationSet` 按 `(matches, current, doc)` 引用缓存，无关 transaction 不再全量重建装饰。
- **编辑器内查找每键全文重扫（#192）**：`docChanged` 且为单步事务（按键形态）时走增量路径——变更窗口外的旧匹配区间经 `tr.mapping` 平移到新文档位置，仅对变更波及的文本节点窗口重扫，装饰集经 `DecorationSet.map` 平移后移除窗内旧装饰、补入新装饰；旧匹配整体被删除坍缩为空区间时直接丢弃（防 `{n,n}` 幽灵空匹配）。多步事务（如全部替换）回退全量重算。新增 8 例增量单测。
- **auto-pair 选区非空时输入被吞（#152）**：选区非空时输入右符号不再吞掉输入，选区不再意外塌缩。
- **编辑器慢启动被误判为失败（#172）**：旧的 3 秒超时一律 `setFallback(true)` 卸载 `<Milkdown/>`，而卸载会对仍在 `create()` 的 editor 调 `destroy()`，create 随后完成又重挂重建，形成加载失败闪烁 + 双倍初始化。重构为 `useEditorFallback` 监督器，区分「工厂同步抛错」（立即降级）与「`create()` 在途慢启动」（超阈值只亮提示、**不卸载**），`loading=false` 后 `getEditor()` 仍为空才判定异步失败降级。
- **代码块语言异步加载竞态（#173）**：快速切换语言可能应用过期的高亮配置，加竞态守卫使过期结果不覆盖最新语言。
- **源码模式卸载快照 scrollTop 现场读取（#174）**：直接读 `view.scrollDOM.scrollTop` 依赖元素仍挂 DOM，React 卸载时序下不可靠（`clientHeight` 可能为 0 导致 `scrollTop` 被钳制）。改用 `readDetachSafeScrollMetrics`：`clientHeight > 1` 时取现场读数，否则回退组件内缓存的最近一次有效快照。

### 全局搜索与启动性能

- **命中行整行克隆导致 OOM（#176）**：含内嵌 base64 图片的文档搜索时整行克隆可直接 OOM 崩溃。preview 改为命中点附近**字符级窗口**（前后 120 字符 + 命中片段封顶 200 字符），5000 条命中的预览总量常数级封顶。
- **5000 条截断对前端不可见（#160/#163）**：返回结构改为 `{ hits, truncated }`，前端状态栏明确提示「已达 5000 条上限，结果已截断」；`scan_files` 返回 `exceeded` 标记，仅在确认存在第 `MAX_TOTAL_HITS+1` 条命中时置 `truncated`，**命中数恰好 5000 不再误报截断**。
- **全局搜索无取消机制、单线程全量扫描（#163）**：引入搜索代次（generation），代次推进时在途旧任务在检查点提前退出，面板卸载即取消（cleanup 发起空查询 + 新代次让命令入口登记新代次，空查询立即返回）；目录符号链接不跟随后去掉逐目录 `canonicalize`；文件扫描按 CPU 数分片并行，按片序合并保持结果确定性。
- **Mermaid 与 KaTeX 静态导入（#168）**：应用启动即加载约 1.1MB（gzip）与编辑器无关的大依赖。改为**首次遇到对应节点才动态 `import()`** 并 Promise 缓存复用：`mermaid-view.ts` / `math.ts` 移除模块级静态导入（约 3.1MB vendor 不再进入启动加载图），KaTeX 的 JS + 样式 + mhchem 首次渲染公式节点时一并加载，render 回调以 `seq` 守卫丢弃过期结果。新增 `mermaid-lazy-load` / `math-lazy-load` 单测。
- **DeletedSnapshots 每 2 秒重写全部快照（#153）**：健康探测改为只写 1 字节哨兵键，不再 `JSON.stringify` 整个快照列表；区块刷新改事件驱动（挂载读一次 + 同窗口变更事件 + 跨窗口 `storage` 事件），删除 2 秒轮询定时器，**空列表时零开销**。

### 多窗口、持久化与工作台

- **多窗口 localStorage 后写覆盖先写（#165）**：新增 `storageSync` 模块，为 `recents` / `bookmarks` / `expandedDirs` 三个持久化 key 注册原生 `storage` 事件，他窗口写入后本窗口立即重读合并，与既有 `settings` / `theme` / `shortcuts` 模式一致；删除快照 key 的跨窗口变更同样经 `storage` 事件刷新。
- **侧边栏折叠状态不记忆 + 低窗口文件树被挤没（#167）**：区块折叠状态持久化记忆，并修复低窗口高度下三区块把文件树完全挤没的问题。
- **单实例 open-file 固定发往主窗口（#147）**：主窗口关闭后单实例回调的 `emit` 落到不存在的窗口上静默失效。改为 `pick_open_file_target_label` 从**存活窗口**中选择（主窗口存活优先，否则字典序首个），并对目标窗口 `unminimize` + `set_focus`；emit 失败显式 `eprintln`。前端 `useStartupFile` 同步重构：所有窗口（含派生窗口）都注册 open-file 监听，主窗口负责拉取 pending，派生窗口打开自身路径。
- **另存为到已打开路径产生重复 tab（#150）**：未命名草稿另存为时，从取到对话框路径到构造 `nextTabs` 之间无重复路径校验，草稿被直接改名为已存在的 path → TabsBar key 重复、按 path `find`/`filter` 的编辑写错项、关闭同时删掉两个。修复：写盘前检测目标路径是否已有「其他」tab（排除正在保存的自身），命中则走合并路径——草稿内容写入目标文件、并入已有 tab 并关闭草稿、激活目标；目标 tab 有未保存内容时先经 `ask` 确认，拒绝则双方原样保留；**写盘窗口期草稿又新增编辑则保留草稿不丢弃新编辑**。
- **激活的 tab 不滚入视野（#187）**：`TabsBar` 按 path 登记 tab 元素，监听 `activeTabPath` 变化执行 `scrollIntoView({ inline: "nearest", block: "nearest" })`，并让此前被隐藏的滚动条可见。

### 稳定性与崩溃兜底

- **全局崩溃兜底过于激进（#171）**：良性错误 / 未捕获 rejection 会把整个应用替换成永久崩溃页。新增 `src/lib/crash-guard.ts`，`isBenignGlobalError` 纯分类函数过滤 `ResizeObserver loop` 噪音、空 message 与跨域 `Script error`；`main.tsx` 的 window error **仅对致命错误**触发崩溃页；`unhandledrejection` 改为只记日志不替换界面（异步链断裂多可恢复）；`useStartupFile` 的 `take_pending_file` 补 `.catch`，启动不再因单个命令异常直接进崩溃页。

### 安全加固

- **asset 静态 scope 过宽 + 远程跟踪图（#162）**：`tauri.conf.json` 的 `assetProtocol.scope` 原含 `$DATA/**` 与 `$TEMP/**`，而 Tauri v2.11 中 `$DATA` 展开为通用数据目录（Windows 即整个 `%APPDATA%`，覆盖所有应用）、`$TEMP` 为系统临时目录，静态放行面远超图片加载所需。收缩为 `$APPDATA/**` + `$APPLOCALDATA/**`（图片实际存放于文档同目录 `assets/`，经运行时 `allow_asset_dir` 按需放行）。远程图片（http/https）经 `image-node-view` 渲染 `<img>` 时加 `referrerpolicy="no-referrer"`，避免文档被打开时把页面上下文经 Referer 头泄露给外部图床（跟踪像素场景）。CSP `img-src` 保留 `https:` 以维持「文档内远程图片可显示」的功能。

### 可访问性（Accessibility）

- **键盘可操作性与 ARIA 语义系统性缺口（#188）**，共 5 处：
  1. 全局搜索「区分大小写 / 正则」开关：checkbox 从 `display:none` 改为 `visually-hidden`（保留原生聚焦与切换），补 `:focus-visible` 焦点环。
  2. 冲突态保存指示器：`role=button` 的 `<span>` 改为真实 `<button>`（Tab 聚焦 + Enter/Space 原生触发），补按钮样式重置与焦点环——该入口是自动保存已暂停状态下的关键操作点。
  3. 标签页：`tabs-list` 声明 `role=tablist`；每个 tab 带 `role=tab` / `aria-selected` / roving `tabIndex`；Enter/Space 激活、左右方向键与 Home/End 切换并把焦点移到新激活 tab；`.tab-close` 补 `:focus-within` 与 `:focus-visible` 显形（原 `opacity:0` 时键盘聚焦不可见）。
  4. 菜单系统：新增 `useMenuA11y` hook（打开聚焦首项 + 方向键 / Home/End 导航），接入三个下拉菜单（导出 / 主题 / 更多）与两个右键菜单；菜单项补 `role=menuitem`、下拉容器 `role=menu`；触发器补 `aria-haspopup` / `aria-expanded`；顶栏任一菜单打开时 Esc 统一关闭。
  5. 文件树：`role=treeitem` 补 `aria-level={depth+1}`（此前运行时实测全为 `null`，屏幕阅读器无法感知层级）。

  新增 4 个组件测试文件 + TabsBar 键盘用例 + 源级静态断言（`aria-a11y-static`，读 CSS/TSX 防止 `display:none` / `opacity` 等纯视觉修复被反向回退）。

### 交互细节

- **文件树非 Markdown 行右键菜单无法唤起（#158）**：原生 `disabled` 表单控件被 Chromium/WebView2 抑制 `contextmenu` 等鼠标事件，txt/png 等文件失去重命名 / 删除 / 复制路径等唯一可用操作。改用 `aria-disabled` 表达禁用态（保留视觉弱化类名），`onClick` 内拦截打开，`contextmenu` 事件恢复可达。
- **图片右键菜单泄漏与叠加（#184）**：实例持有当前菜单与 document 级 close 监听引用，新增幂等 `closeContextMenu` 统一清理（DOM + 监听 + 单例游标）；模块级单例保证同一时间只有一份菜单，打开新菜单先关旧菜单（含其他图片节点残留）；`destroy()` 清理打开中的菜单；`setTimeout` 注册监听加存活守卫。

### 社区贡献（@TomGoh）

本版本的重要一部分由社区贡献者 **Haoze Wu（[@TomGoh](https://github.com/TomGoh)）** 完成（PR #194/#195/#196/#201，关闭 #154–#157、#169、#175、#179–#183 共 11 个 issue），共 9 个提交：

- **大纲（TOC）实时性与性能**：标题扫描防抖（debounce heading scans）、标题变化时刷新大纲（refresh toc when headings change），并新增「大纲节点身份保持稳定」单测与 TOC E2E——`src/components/Editor/toc.ts`。
- **链接对话框主题一致性**：恢复链接对话框主题样式（restore link dialog theme styles）、让自定义链接配色真正生效（honor custom link dialog colors），配套 `Issue180ThemeTokens` 主题令牌单测与 `link-dialog-theme` 浏览器端 E2E。
- **桌面端能力配置**：开启动态图片目录 ACL 权限（`src-tauri/capabilities/default.json` + `permissions/app-commands.toml`），并重构 `capabilities` 测试覆盖新增权限。
- **关键路径测试补齐**：为桌面端与持久化路径补上真实测试覆盖——二进制编解码 / 二进制写入 / 桌面端图片源 / PNG 导出 / 退出保存（新增 `src/lib/useExitHandler.ts`）/ ACL 能力配置 / 工作区存储，以及 Rust `commands/mod.rs`、`commands/search.rs`、`lib.rs` 的测试用例；并把既有回归测试与运行时真实行为对齐（align regression tests with runtime behavior）。

### 测试与质量

- **Vitest**：115 个单测文件、**745 个用例**全部通过（较 v2.8.1 的 82 文件 / 542 用例大幅增长）。
- **Playwright E2E**：**169 个用例**全部通过，零 flaky。
- **Rust**：`cargo test` **Windows 59 / ubuntu 55 个用例**全部通过（ubuntu 少的 4 个为 `#[cfg(windows)]` 专属用例，在 Linux 不参与编译；较 v2.8.1 的 27 个翻倍）。
- **构建门禁**：`tsc --noEmit` 零错误、`vite build` 通过、CI（windows-latest + ubuntu-latest 双平台矩阵）全绿。
- **变异验证**：本批次每个修复均按项目规范做反向改动验证——确认新测试会失败、还原后恢复，杜绝恒真断言（如 #188 关闭菜单聚焦首项 / 禁用 Enter-Space / 移除 `aria-level` / 指示器回退 `<span>` / `gs-toggle` 改回 `display:none` 均验证到对应用例失败）。

> **符号链接用例的环境依赖（非代码缺陷）**：`cross_device_copy_rejects_directory_containing_symlink`、`cross_device_copy_rejects_symlink_source`、`same_volume_rename_moves_symlink_itself_not_its_target` 三个 Rust 用例需要操作系统支持创建符号链接。三个用例均带 `try_make_symlink_in` 守卫：无符号链接权限（如 Windows 未开启开发者模式且非管理员）时创建调用返回 `Err`，守卫据此跳过用例，不会误报失败。CI windows-latest 与本机 Windows 实测均 **59/59 全绿**；ubuntu-latest 为 **55/59**，差异来自 4 个 `#[cfg(windows)]` 专属用例（`replace_file_with_retry` 系列 3 例 + 搜索侧符号链接用例的 Windows 变体 1 例）在 Linux 不参与编译，属预期行为。

## [2.8.1] - 2026-08-30

### 修复与优化

- **自身自动保存写盘被文件监听误判为外部修改（#144）**：桌面端源码模式高频输入时随机弹出「文件已被外部修改」/ ConflictDialog，Diff 两边内容几乎一致。根因：`useFileWatcher` 保存忽略窗只推迟检查、从不刷新 `knownMtimesRef` 基线，而 `tabs.ts` 的 `saveCurrent` 已把写盘后读回的 `savedMtime` 存进 `tab.diskMtime`，两套 mtime 记录互不通信，窗口一过轮询必然对比出新旧差异。三道防线：
  - **A（主修）**：store 订阅中保存事件发生时，把 `tab.diskMtime` 主动登记为 watcher 基线。
  - **B（兜底）**：轮询中 mtime 变化但与 `tab.diskMtime` 在 5ms 容差内判定为自家写盘，静默登记基线，覆盖后台 tab 保存时 store 级 `lastSavedAt` 未变化的竞态。
  - **C（语义修正）**：保存忽略窗内不再整体跳过检查，改为刷新基线但跳过弹窗——窗口一过不补误报，且窗内删除检测不再被整体跳过。

### 测试与质量

- 新增 `tests/unit/file-watcher-save-mtime.test.tsx`（5 例 + 2 回归），覆盖三道防线各自路径与「真实外部修改仍弹窗」回归。
- 全套 82 个单测文件（542 用例）、Build、27 个 Rust 用例 100% PASS。

## [2.8.0] - 2026-08-30

### 新增功能

- **模式切换内容锚点还原阅读位置与光标（#136）**：以「内容锚点」替代 v2.7 的滚动高度**比例映射**，密度不均（表格/代码块/图片密集）文档下切换也不再丢阅读位置。
  - **进入方向（WYSIWYG → CM）双候选锚点采集**：视口顶部块 position → Markdown 偏移；code_block 吸附到块起始避免代码块解析浮动漂移。
  - **退出方向（CM → WYSIWYG）精确文本匹配**：`resolveAnchorProsePos` 用锚点行纯文本在 PM doc 定位（重复行取权重最近处 + 二分），最多 8 条候选行兜底，失败退回比例映射。
  - **视口顶部块定位**：`blockStartAtTop` 对顶层块起始二分 `coordsAtPos`。
- **源码模式标准导航键（移植 #137）**：CM 补齐 `defaultKeymap`，`Ctrl+Home/End`、方向键、词移动等此前全部无效的键恢复可用，同时保留应用级快捷键冲突黑名单。
- **评审 N1~N8 质量加固**：真实路径单测注入、"源码模式"菜单文案统一、`tsconfig` 恢复 `tests/e2e` 类型门禁（补 `@types/node`）、`waitScrollConverged` 轮询替固定 sleep、快捷键冲突对等于默认值的绑定放行等。

### 修复与优化

- **模式切换滚动/光标双写者竞态（#136 稳定性）**：引入 `useCursorStateRestore` 单一写者原则，翻转帧跳过自身恢复；settle 收敛循环处理 CM 首帧高度估算。
- **滚动热路径性能（评审 B1）**：`cacheTopPos` 加 rAF 合帧 + `flushWysiwygTopPosRef`，滚动热路径绝不同步跑 `posAtCoords`。
- **回归 E2E 锚点漂移 flaky（#136 根因）**：定位为退出源码 remount 的异步滚动恢复与下一次 `scrollIntoView` 竞态，将滚动投递改为「滚动 → 收敛 → 校验标题贴顶，不达标重滚」。
- **源码模式冲突黑名单对默认绑定过严（评审 N8）**：捕获值等于快捷键自身默认值时放行（如 `mod+f` 与 CM searchKeymap 共存）。

### 测试与质量

- 新增 `tests/e2e/source-mode-scroll.spec.ts`、`source-mode-table-heavy.spec.ts`、`source-mode-mixed-content.spec.ts`、`tests/unit/source-mode-editor-initial-scroll.test.tsx`、`useCursorStateRestore.test.ts`，扩充 `useSourceModeTransition.test.ts`、`source-mode-cursor.test.ts`。
- 全套 81 个单测文件（537 用例）、161 个 E2E、27 个 Rust 用例与 `npm run build`（含 `tests/e2e` tsc 门禁）100% PASS，E2E 零 flaky。

## [2.7.0] - 2026-08-25

### 新增功能

- **Ctrl+K 应用内插入链接对话框（#122）**：新增 `LinkDialog.tsx`，支持同时输入链接文本与 URL，选中文本预填，Esc / backdrop 关闭，替换原生阻塞 `window.prompt`。
- **外部文件修改盲区与 switchTab 重载/冲突（#124）**：监听范围扩大至全部 `openTabs`，`switchTab` 核验磁盘 mtime，外部修改且本地无改动时以磁盘为准重载、有本地改动时置 `conflictPending` 并拉起冲突对话框。
- **多窗口 Storage 同步 E2E（#133）**：重写 `multi-window-sync.spec.ts`，用浏览器原生 storage 事件驱动，断言窗口 B 应用更新 DOM `data-theme`（真实应用行为）。

### 修复与优化

- **模式切换视口与滚动比例映射还原（#121）**：恢复 `sourceMode && enterSnapshot` 渲染守卫，缓存 `wysiwygScrollTopRef` 规避 `display:none` 重排钳 0，退出源码模式按两端 `scrollHeight` 比例映射还原滚动位置。
- **删除快照配额保护与写入失败用户提示（#123）**：新增 `probeSnapshotStorageHealth` 健康探测，快照写入失败时向用户展示 `showMessage` error 告警（不再静默），`DeletedSnapshots` 面板展示不可写/接近配额状态。
- **快捷键自定义冲突黑名单补全（#125）**：`RESERVED_SHORTCUTS` 补齐全部硬编码组合（`mod+s`/`mod+n`/`mod+shift+f`/`mod+r`/`mod+k`/`mod+alt+0`/`mod+0`/`f11`），杜绝与核心功能冲突。
- **全局搜索异步竞态守卫（#126）**：递增 `seq` 序列号，丢弃过期搜索结果。
- **源码模式导出 Word 解绑（#127）**：移除 `exportDocx` 上的 `blockedBySourceMode` 拦截。
- **全部替换提示非阻塞化（#128）**：以面板内 `search-notice` 状态徽章替代阻塞模态提示。
- **清空删除快照二次确认（#129）**：`DeletedSnapshots` 清空操作接入 `askConfirmation` 警告确认。
- **设置面板 Esc 键关闭（#130）**：`SettingsPanel` 增加 Escape 监听触发 `onClose`。
- **图片插入与上传异常反馈（#131）**：`image-upload` 捕获保存/写入异常并弹出带文件名的错误提示。
- **自动保存冲突状态呈现（#132）**：非交互自动保存遇外部冲突时置 `conflictPending`，`SaveIndicator` 展示"自动保存已暂停"并可点击拉起冲突对话框。
- **未命名草稿内联大图体积护栏（#134）**：未命名草稿粘贴/拖入超 512KB 内联图片输出体积警告。

### 测试与质量

- 新增 `tests/store/filetree-snapshot-feedback.test.ts`，真实 QuotaExceededError 驱动快照写入失败告警与健康探测分支。
- `tests/unit/file-watcher-opentabs.test.tsx` 补齐 #124 switchTab 外部修改 → reload / conflict 两分支用例。
- 全套 79 个单测文件（518 用例）、154 个 E2E、27 个 Rust 用例与 `npm run build` 100% PASS。

## [2.6.3] - 2026-08-23

### 新增功能

- **源码模式大纲双向联动与点击跳转（#118）**：
  - **纯 Markdown 大纲解析引擎**：新增 `extractMarkdownOutline`，精准提取 Markdown 标题级别、行号与字符偏移量；内置防御机制，自动跳过 YAML Front Matter（含最大 100 行异常上限截断保护）以及围栏代码块（``` / ~~~）内部的伪标题行。
  - **CodeMirror 精准滚动定位与光标聚焦**：构建独立源码滚动管理器，支持点击大纲面板项时平滑居中滚动至目标标题行，并同步光标位置与编辑区聚焦；采用三级级联匹配策略彻底杜绝同名/重复标题跳转错位。
  - **阅读位置实时跟随高亮**：在源码模式编辑与滚动过程中，自动基于当前可见视口与光标位置反查最近标题索引，实时同步高亮大纲面板对应项。

### 修复与优化

- **模式切换视口与滚动位置无损还原（#117）**：
  - **RAF 多帧布局沉降与重试机制**：富文本与源码模式双向切换时，引入连续 RAF 帧排版沉降检测，在 DOM 完全重排稳定后再精准恢复 `scrollTop` 与选区快照，彻底根治从富文本切源码从头开始、源码切富文本视口漂移的问题。
  - **卸载时序防御**：源码模式组件销毁时优先清理待执行的滚动 RAF，杜绝并发卸载时的野指针与异步报错。

### 测试与质量

- **全量测试套件补齐**：
  - 新增 `tests/unit/source-mode-outline-tracker.test.ts` 单元测试套件；
  - 新增 `tests/unit/source-mode-navigation.test.ts` 单元测试套件；
  - 扩充 `tests/unit/outline.test.ts` 与 `tests/e2e/source-mode.spec.ts`（SM6 大纲联动）；
  - 全套 68 个单测文件（491 个用例）与 153 个 E2E 用例 100% PASS。

## [2.6.2] - 2026-08-23

### 新增功能与架构加固

- **P0 写入安全与灾难恢复机制**：
  - **Rust 物理落盘与并发临时文件唯一性**：`write_binary_file`、`write_text_file` 与 Pandoc 临时文件生成引入 `PID + 时间戳 + AtomicU64` 绝对唯一 Nonce，并在 `rename` 原子替换前强制执行 `sync_all()` 物理刷盘，杜绝文件损坏与截断为 0 字节风险。
  - **大文件 IPC 二进制分块传输**：前端 `writeBinaryFile` 与 `exporter.ts` 采用 32KB 分块 Base64 编码，Rust 端高效解码落盘，彻底解决超大文件通过 IPC 传递时的 JSON 序列化膨胀与 JavaScript 栈溢出（#2）。
  - **外部删除快照恢复面板与管理**：侧边栏新增 `DeletedSnapshots.tsx` 恢复面板与 Store 动作，支持一键将外部误删文档以未命名标签页形式无损恢复或清理（#3）。

### 修复与优化

- **P1 精度对齐与工程稳定性**：
  - **毫秒级 mtime 精度统一**：Rust `file_mtime` 升级为 Unix 毫秒时间戳，FileWatcher 容差过滤收紧至 `< 5ms`，消除 5 秒漏检盲区（#4）。
  - **保存冲突 Fast-Path**：`saveCurrent` 引入 `diskMtime` 内存缓存比对，无外部修改时直接快速安全覆盖，消除冗余弹窗干扰（#5）。
  - **自定义 CSS 路径持久化**：`customCSS` 路径持久化至本地配置并在启动时通过 `initCustomCSS` 静默容错加载（#6）。
  - **搜索规则双端对齐与深度防御**：前后端统一共享忽略目录列表，Rust 端新增 `MAX_SEARCH_DEPTH = 64` 防递归溢出（#8）。
  - **统一原生对话框封装**：封装 `src/lib/dialogs.ts`（`showMessage` / `askConfirmation`），替换全工程散落的 `window.confirm` 与 `alert`，桌面端无缝接入 Tauri 原生 Dialog，Web 端安全降级（#9）。

### 测试与重构

- **P1 全量 TypeScript 测试类型健全**：
  - `tsconfig.json` 将 `tests/` 目录显式纳入类型检查。
  - 修复全部 50+ 个测试文件中的隐性类型问题与缺失断言，杜绝 `any` 糊弄，`tsc --noEmit` 0 报错通过。
  - 修复 Playwright E2E 大纲面板在多时序下的定位等待逻辑。

## [2.6.1] - 2026-08-23

### 新增功能与架构加固

- **P0 严重缺陷修复与安全防线加固**：
  - **保存死锁根治（#91）**：对话框插件加载与文件另存完全移入 `try` 块内部，确保 `finally` 必定释放 `saving: false` 互斥锁，彻底杜绝全局保存死锁。
  - **冲突弹窗异常防御（#100/#91）**：冲突确认弹窗被取消或异常时明确视为放弃覆盖，立即释放保存锁并安全退出，杜绝数据静默覆盖。
  - **CSS 16 进制转义注入拦截（#86）**：实现 `unescapeCss` 对 CSS 样式值进行反转义还原后匹配过滤，拦截 `u\72 l(...)` 变形注入；给 SVG `xlink:href` 增加 `isSafeUrl` 协议白名单。
  - **严格 CSP 与权限收紧（#111）**：配置严格 CSP 策略，收紧 Tauri `assetProtocol` 静态访问范围为仅应用数据目录。
  - **隔离 Mock 数据（#113）**：`src/lib/fs.ts` 改为按需动态导入 `mockFs`，防止浏览器 Mock 污染生产包。

### 修复与优化

- **P1 架构与稳定性优化**：
  - **自动保存指数退避与非阻塞（#100）**：`useAutoSave` 实现 2s ➔ 4s ➔ 8s ... 最长 60s 指数退避；`saveCurrent` 增加非阻塞模式（遇到冲突静默跳过不弹窗）。
  - **Rust 原子写盘物理落盘与 Pandoc 异步化（#89）**：写入临时文件后强制调用 `file.sync_all()` 确保物理刷盘；`pandoc_check` 与 `pandoc_export_docx` 异步化并卸载至 `spawn_blocking` 线程池。
  - **跨 Tab saveError 隔离（#92）**：保存报错仅在活跃 Tab 一致时更新顶层状态，杜绝切换 Tab 报错漂移。
  - **删除文件内存保护快照（#93）**：删除存在未保存修改的文件时自动写入 `localStorage` 快照备灾。
  - **修复 fileRequests 泄漏（#98）**：文件重命名时同步迁移 `fileRequests` 缓存键。
  - **监听容差精度优化（#96）**：外部修改监听防抖时间容差精度优化至毫秒级（0.001s）。
  - **Store 校验与死 mock 清理（#97）**：`ui.ts` 与 `shortcuts.ts` 补充逐字段防御校验；清理测试中失效的 `resolveAssetUrl` 引用。
  - **右键菜单边界防溢出与防闪烁（#108）**：图片菜单接入 `clampMenuPosition`，`useContextMenuClamping` 升级为 `useLayoutEffect`。
  - **路径工具统一收敛与 UNC 兼容（#115）**：统一使用 `path-utils.ts` 的 `baseName` 并补充 Windows UNC 路径测试。

### 测试与重构

- **真实测试重构与覆盖率提升**：
  - 重写 `tests/unit/issue-91-save-guard.test.ts`（真实测试并发保存互斥与异常释放）。
  - 重写 `tests/unit/issue-95-slash-menu.test.ts`（真实测试斜杠菜单匹配、选择与精确范围回退）。
  - 重写 `tests/unit/issue-105-diff.test.ts`（真实断言 LCS / Diff 行算法对不同修改、新增、删除边界的准确性）。
  - 增强 `tests/unit/issue-86-html-sanitize.test.ts`（转义注入与 SVG `<use xlink:href>` 安全测试）。
  - 增强 `tests/unit/issue-92-tab-save-isolation.test.ts`（跨 Tab 状态隔离测试）。
  - 增强 `tests/unit/issue-94-export-flush.test.ts`（Spy 验证 `flushAllMarkdownPublishers`）。

## [2.6.0] - 2026-08-23

### 新增功能与架构加固

- **32 项 GitHub Issues 全面攻坚与架构加固（#85 ~ #116）**：
  - **数据安全与持久化（#85/#89/#91/#92/#93/#100/#102）**：Rust 端实现原子写盘（临时文件写入 + 原子替换重命名覆盖），消除掉电/崩溃截断损坏；保存期间引入 `saving` 状态防重入与快照隔离；多 Tab 保存回写精准按路径隔离；外部删除带修改文件弹窗确认；自动保存错误指数退避与非阻塞提示。
  - **交互与编辑体验（#94/#95/#98/#99/#103）**：导出与复制（富文本/Markdown/Docx/PNG/大纲）前统一强同步 flush 编辑器发布器；斜杠菜单 Esc 取消仅精准删除关键字范围；文件重命名原子化状态迁移（Tab/书签/展开态/光标位置同步迁移）；右键菜单视口边缘自动翻转与防溢出钳制。
  - **安全与防护（#86/#87/#96/#111）**：收紧 DOM-based Sanitizer 白名单，彻底拦截 `<style>` 注入、外联 CSS `@import` 与追踪信标 `url()`；`reloadFile` 全链路异常捕获与友好通知；Rust 搜索跳过 `node_modules`、`.git`、`target` 等依赖目录并增加符号链接防死循环环路检测。
  - **性能与底层模块（#105/#113/#114/#115/#116）**：Diff 算法优化为 $O(N)$ 空间 Myers / LCS 滚动数组；提取统一的 `path-utils.ts` 与 `storage.ts` 工具；浏览器端 `fs-mock.ts` 独立抽离；修复全部测试 TypeScript 类型定义与全面覆盖。

## [2.5.8] - 2026-08-23

### 测试与重构

- **Rust 后端指令防线补齐**：为 `src-tauri/src/commands/mod.rs` 补充文件原子写入（`save_file_atomic`）在父目录不存在时的自动递归创建能力测试、大文件与并发覆盖 CRUD 测试；为 `commands/search.rs` 补充超大文件（>2MB）跳过、结果上限截断与非法路径的集成单测。
- **前端扩展插件与 Store 单元测试**：新增 `tests/unit/footnotes.test.ts`（脚注双向跳转）、`tests/unit/formula-numbering.test.ts`（公式动态重新编号与禁用清除）、`tests/unit/workspace-bookmarks-recents.test.ts`（书签与最近打开 LRU 淘汰及持久化）、`tests/unit/useAutoSave.test.ts`、`tests/unit/useStartupFile.test.ts`、`tests/unit/useCtrlWheelZoom.test.ts`、`tests/unit/exporter.test.ts`。
- **Playwright 端到端测试扩展**：新增 `tests/e2e/tabs-extended.spec.ts` 与 `tabs-drag-reorder.spec.ts`（覆盖 Tab 右键全菜单、中键点击关闭与原生拖拽重排）、`tests/e2e/sidebar-bookmarks-recents.spec.ts`（书签与最近打开交互）、`tests/e2e/conflict-dialog.spec.ts`（外部变动冲突对话框全分支）、`tests/e2e/split-screen.spec.ts`（分屏双栏独立渲染）、`tests/e2e/zen-focus-mode.spec.ts`（禅模式全屏与段落专注模式）。

## [2.5.7] - 2026-08-22

### 修复与加固

- **修复窗口退出 ACL 权限缺失报错**：在 `src-tauri/capabilities/default.json` 补齐 `core:window:allow-destroy` 与 `core:window:allow-close` 权限，消除退出流程触发 `Command plugin:window|destroy not allowed by ACL` 弹窗报错。
- **ACL 权限防回归单测**：在 `tests/unit/capabilities.test.ts` 中增加窗口关闭与销毁权限的自动化校验断言。

## [2.5.6] - 2026-08-22

### 优化与测试

- **退出取消标签页还原**：`App.tsx` 记录退出前初始 `activeTabPath`，若用户取消退出留在应用中，自动还原切回初始标签页，保持多文件编辑上下文连贯。
- **退出多 Tab 保存逻辑单元测试**：新增 `tests/unit/exit-save.test.ts`，为多 Tab 状态下的退出遍历保存、dirty 清理与标签页还原逻辑提供可靠单元测试保障。

## [2.5.5] - 2026-08-22

### 修复与加固

- **Mermaid DOMParser 惰性安全解析**：使用 `new DOMParser().parseFromString(..., "text/html")` 进行惰性安全解析，消除 `innerHTML` 活跃执行窗口，纠正注释与实现矛盾，并完美兼容 `foreignObject` / `htmlLabels`。
- **全量 Dirty Tab 退出落盘**：`App.tsx` 关窗拦截真正遍历所有处于 `dirty` 状态的标签页依次激活并保存，杜绝后台标签页内容丢失。
- **Fail-Safe 退出容错与重渲染 Pan 重置**：`ask()` 抛出异常时采取 fail-safe（中止退出）策略；图表重渲染时重置平移量 `panX = 0, panY = 0` 避免偏移出视口，并保留用户当前 `zoom` 缩放等级。

## [2.5.4] - 2026-08-22

### 修复与加固

- **Mermaid 空闲预渲染与脱落节点守卫**：修复守卫逻辑为 `firstRenderDone || !container.isConnected || container.offsetParent === null`，防止已销毁容器空闲渲染导致高度被 0 覆盖。
- **Mermaid 首渲染防缩高度保护**：重排高度覆盖顺序，优先读取覆盖前的估算高度保底，确保 `Math.max(height, reserved)` 真实生效。
- **SVG 清洗器恢复 XML DOMParser**：恢复使用 `DOMParser(image/svg+xml)` 解析 SVG，杜绝 `innerHTML` 阶段的 XSS 执行窗口与宽松解析隐患。
- **窗口退出多 Tab 落盘与取消保存保护**：`onCloseRequested` 拦截后按序落盘所有 dirty 的 Tab，取消保存或保存失败时弹窗确认，避免数据意外丢失。
- **SMIL 标签安全硬化**：增加对 `<set>` 标签 `attributeName` 过滤与 `href`/`xlink:href` 清洗。
- **单测真实性加固**：`imageSrcCache.test.ts` 补充旧缓存刷新免淘汰真实用例。

## [2.5.3] - 2026-08-22

### 修复与完善

- **窗口关闭拦截与落盘保障**：在 `App.tsx` 中使用 `@tauri-apps/api/window` 的 `onCloseRequested` 拦截原生窗口关闭，同步执行 `flushAllMarkdownPublishers()` 并在未保存时 `await saveCurrent()` 真正写回磁盘后退出，根除最后 150ms 编辑丢失隐患。
- **`saveCurrent` 入口防抖 Flush 契约**：在 `saveCurrent` 执行体首行调用 `flushAllMarkdownPublishers()`，确保入口快照与磁盘写入始终为最新状态。
- **真实 LRU 缓存测试覆盖**：重写 `imageSrcCache.test.ts`，打桩调用计数器真实验证 500 容量淘汰与命中时的 LRU 顺序调整。
- **消除 Mermaid 渲染孪生实现**：收敛并由 `NodeView.render()` 与单测统一复用 `renderMermaidWithSeq` 核心渲染函数，杜绝双轨逻辑漂移。
- **SMIL `<animate>` 属性名注入硬化**：清洗器拦截 `<animate attributeName="onload/on*">` 注入，安全防线更加完备。

## [2.5.2] - 2026-08-22

### 修复与完善

- **Mermaid XSS 纵深防御与属性清洗**：清洗器支持对属性值去除 `\t\n\r` 控制字符，拦截 `javascript:`、`vbscript:`、非图片 `data:` 及 `expression(`，并清理 `iframe/embed/object/form/base` 等危险嵌入标签。
- **保存并发静默回滚防御**：`saveCurrent` 改为局部 patch 模式，避免 `ask`/`readTextFile` 异步窗口内被旧快照整体覆盖。
- **应用退出 Flush 保护**：在 `beforeunload` 时统一触发 `flushAllMarkdownPublishers()`，防止退出前击键丢失。
- **Tab 管理 Store 层 Flush 闭环**：`closeOthers`、`closeToRight`、`closeAll`、`newTab` 均在 store 入口处统一 flush。
- **源码模式性能优化**：Mermaid 视图在隐藏状态（`offsetParent === null`）下跳过空闲预渲染，避免资源浪费与高度缓存污染。
- **测试套件重构与强化**：删除伪测试，重写 `MermaidSanitize`、`MermaidPerf`、`workspace-reload-tab`、`imageSrcCache` 单测，覆盖真实产品逻辑。

## [2.5.1] - 2026-08-22

### 修复与优化

- **Mermaid 渲染修复**：修复 HTML/SVG 白名单清洗中未对 SVG 节点使用 `createElementNS` 导致图表无法正常显示的问题，并完善渐变、滤镜等 SVG 子标签与属性支持。
- **顶栏交互优化**：移除顶栏外层冗余的设置按钮，统一由 `···` 更多操作菜单收纳，优化 E2E 测试定位器。
- **防抖序列化状态保护**：在切换 Tab 与关闭 Tab 前主动 flush 序列化防抖队列，确保编辑状态实时同步。
- **图片缓存 LRU 策略**：图片缓存命中时更新访问顺序，实现标准 LRU 淘汰机制。
- **工作区全局搜索排序**：Rust 目录文件搜索增加排序，确保截断结果跨平台确定性。

### 测试

- 补充 SVG 命名空间与标签属性过滤单测，单测总数提升至 421 项全部通过。

## [2.5.0] - 2026-08-21

UI/UX 视觉与交互全面重构 issue #79-#84：

### 界面与体验

- **#79** 统一 Design Tokens：在 `App.css` 建立 4px 栅格（`--space-1`~`--space-8`）、三层背景架构（`--bg-canvas` 至 `--bg-elevated`）、四阶文字层级、圆角与超快阻尼动效变量。
- **#80** 编辑器排版垂直节奏（Typography & Rhythm）：正文行高提升至 1.75，H1 篇章大间距与轻边框分割，优化代码块、引用块与表格呼吸感。
- **#81** 顶部工具栏重构：实现轻量 Command Bar，新增 `MoreMenu` 收纳低频设置/搜索/快捷键功能，消除按钮堆叠。
- **#82** 侧边栏与标签栏精细化：文件树采用 Subtle Pill 柔和全圆角胶囊选中态，标签栏交互更平滑。
- **#83** 统一全站弹窗浮层：统一所有 Modal 圆角（10~12px）、阴影与入场微动效。
- **#84** 深色模式校准与响应式适配：精调深色主题对比度，增加 `<960px` 自动折叠大纲与 `<768px` 窄屏适配。

### 测试

- 新增 `tests/components/DesignTokens.test.ts`，验证核心变量体系。

详见 [docs/v2.5.0 设计文档.md](docs/v2.5.0%20设计文档.md)。

## [2.4.0] - 2026-08-21

性能专项攻坚 issue #73-#78：

### 性能

- **#73** 消除 App 根组件击键全量重渲染：抽离 `EditorBody` 独立组件，切断 `App.tsx` 对 `currentContent` / `splitContent` 的全量订阅，杜绝高频按键时的全站 React Reconciliation 开销。
- **#74** Markdown 序列化与大纲提取防抖：ProseMirror AST 序列化与大纲递归扫描增加 200ms 防抖调度，在失焦或存盘时立即强制同步。
- **#75** Vite 代码分包与主包瘦身：配置 `manualChunks` 将 Milkdown、CodeMirror、KaTeX、Mermaid 与 Lucide 独立拆包，主包体积减少约 65%。
- **#76** 本地图片流式 Asset 协议与内存缓存池：引入 `convertFileSrc` 流式二进制读取，建立容量 500 的 WeakMap/Map 本地图片缓存池，避免重复 IPC 与 Base64 内存膨胀。
- **#77** Mermaid 异步渲染防抖与过期请求中断：引入 `renderSeq` 令牌，连续键入时自动作废旧渲染任务，仅执行最新 SVG 计算。
- **#78** Rust 全局搜索流式逐行读取：`search.rs` 改用 `BufReader` 逐行扫描与匹配，避免超大文件全量载入内存。

### 测试

- 新增 `tests/lib/imageSrcCache.test.ts` 与 `tests/components/MermaidPerf.test.ts`，全套 419 个单测全绿。

详见 [docs/v2.4.0 设计文档.md](docs/v2.4.0%20设计文档.md)。

## [2.3.9] - 2026-08-21

批量修复缺陷与安全 issue #68-#72：

### 修复

- **#68** reloadFile 触发后富文本 WYSIWYG 编辑器未同步更新：为 `OpenTab` 增加 `revision` 序号，在 `reloadFile` 成功后自增，并联动编辑器 key，确保磁盘重载时强制卸载重建最新 ProseMirror 文档树，杜绝旧缓存覆盖磁盘。
- **#70** openFile 异常时 openingFiles 状态未被清理：将核心流程包裹在 `try ... finally` 中，确保无论加载成功还是抛出错误，侧边栏对应文件的 loading 态 100% 被清理。
- **#71** 外部文件冲突对话框选择「保留我的修改」后未更新基线导致后续保存重复弹窗：新增 `setTabDiskContent` action，在保留修改时将冲突的磁盘内容同步为新基准。
- **#72** Windows 盘符大小写不一致导致路径判定失效：在 `isPathWithin` 中增加盘符统一大写归一化处理，避免跨盘符和子路径比较误判。

### 安全

- **#69** Mermaid 动态渲染 SVG 缺乏 DOM 清洗存在 XSS 风险：在 `html-view.ts` 中增强 SVG 图形标签与属性白名单，将 Mermaid SVG 插入方式重构为 `diagram.appendChild(sanitizeHTML(svg))`，阻断恶意脚本注入。

### 测试

- 新增 5 个前端测试用例（Mermaid SVG 清洗 2 / revision 自增与 openingFiles 清理 2 / 盘符与基线测试补全），全套 416 个测试通过。

详见 [docs/v2.3.9 设计文档.md](docs/v2.3.9%20设计文档.md)。

## [2.3.8] - 2026-08-21

批量修复 issue #59-#67：

### 修复

- **#59** 外部修改保存保护：`OpenTab` 记录 `diskContent` 磁盘基线，Ctrl+S 保存前直读磁盘与基线比对，外部已改则弹二次确认（拒绝即中止保存），消除 3 秒轮询窗口期内的静默覆盖；新增 `reloadFile` store 方法强制从磁盘重读（`openFile` 对已打开 tab 只切缓存不重读，此前冲突对话框 / 文件监听的重载是假重载）。
- **#60** 未命名草稿粘贴/拖拽图片报错：检测 `untitled-N` 虚拟路径（此前仅判空会漏掉草稿场景，按 CWD 解析出错误路径导致写盘失败），草稿场景跳过目录解析与写盘，图片以 Data URL 内联插入，另存后随文档自带。
- **#62** 全局搜索点击结果总跳到本文件第一处匹配：改为按「点击项是本文件第 N 处命中」定位对应第 N 次出现（ProseMirror 块节点文本不含换行符，行号累计算不出目标位置）；正则模式先从命中行提取实际匹配文本再找；未命中回退块级定位。
- **#65** 多级嵌套列表子项内点删除块误删整个顶级列表：删除前先沿祖先链找最近 `list_item`，只删当前子项；父列表仅剩这一项时删整个列表（不留空列表）。
- **#67** PNG 长图导出丢失 Callout/代码块/Mermaid/表格样式：离屏容器原先把 `editor-scroll`/`milkdown` 挂在同一元素上，无法命中 `App.css` 的后代选择器；改为复刻真实编辑器三层嵌套 `[data-theme] > .editor-scroll > .milkdown`，导出图与编辑器所见一致（含深色主题）；截图前等待全部图片 decode/load（3s 超时保护），背景色取 `.milkdown` 实际计算的主题背景。

### 安全

- **#64** 收敛 Tauri assetProtocol 权限：静态 scope 从 `**`（全盘任意路径）收敛到 `$APPDATA`/`$DOCUMENT`/`$HOME` 等用户目录；新增 Rust `allow_asset_dir` 命令，前端解析图片路径时按需把文档所在目录加入运行时白名单（模块级 Set 去重避免重复 IPC，失败回退静态白名单），只放行用户实际打开的目录，最小权限。

### 变更

- **#61** 多窗口实例间主题 / 偏好设置 / 快捷键覆盖实时同步：三个 store 监听 `storage` 事件（仅在 other 窗口修改时触发，天然无回环），一窗修改全部窗口即时生效。
- **#63** Pandoc 导出 Word 临时文件名固定导致并发导出互相覆盖：改为 `inkling-export-{pid}-{纳秒时间戳}-{原子自增序号}.md` 唯一命名。

### 文档

- **#66** CONTRIBUTING 补 Linux（Ubuntu/Debian）Tauri 系统依赖安装清单、Pandoc 三平台安装指引、本地测试命令；README 导出功能说明同步 Pandoc 安装链接与 PNG 导出样式对齐描述。

### 测试

- 新增 13 个前端用例（草稿贴图 3 / 保存冲突与 reloadFile 7 / 嵌套列表删块 3）+ 1 个 Rust 用例（临时路径唯一性），全套 411 个测试通过。

详见 [docs/v2.3.8 设计文档.md](docs/v2.3.8%20设计文档.md)。

## [2.3.7] - 2026-08-16

### 新增

- **外部文件变动冲突对话框**（用户口头反馈）：本地有未保存修改且磁盘文件被外部修改（Git 切分支/网盘同步）时，不再用 confirm 二选一，改为冲突对话框提供四选项——①保留本地并另存副本（`*.backup.md`，已占用自动递增编号，存后重载磁盘最新）②查看差异对比（自研行级 LCS diff，公共前后缀修剪 + 大差异降级，unified 视图标注「本地未保存 / 磁盘外部修改」两侧）③丢弃本地修改重载磁盘 ④继续编辑（明示稍后保存将覆盖磁盘）。修复原先「取消后直接保存会静默覆盖外部修改，无备份无感知」的数据丢失风险。非脏状态保持原有 confirm 重载询问。

### 工程化

- **发版前置校验（CI release-guard）**：仅 `v*` tag 触发，平时提交不受影响。校验①`package.json`/`tauri.conf.json`/`Cargo.toml`/`Cargo.lock` 四处版本号一致且与 tag 名一致（`scripts/check-version.mjs`）；②自上一 tag 以来有代码变更时 `CHANGELOG.md`/`README.md`/`docs/` 至少一处已更新（`scripts/check-docs-updated.mjs`）。任一失败则阻止 Release 发布。

## [2.3.6] - 2026-08-16

### 重构

- **#49**：将 1025 行的 `src/store/workspace.ts` 拆分为 `src/store/workspace/` 下的 4 个 Zustand slice（`fileTree` / `tabs` / `bookmarks` / `recents`）+ `shared.ts` / `types.ts`，`workspace.ts` 仅保留 slice 组合与导出，对外 API 不变。
- **#50**：拆分三个巨型组件，行为不变：
  - `Sidebar` 912 → 128 行：抽出 `WorkspaceFileTree` / `FileTreeNode` / `TreeContextMenu` / `RecentFiles` / `Bookmarks` / `FileOpenStatus` 子组件 + `useRename` / `useNewItem` hooks + `treeShared` 共享类型；
  - `Editor` 741 → 472 行：抽出 `cursor-saver` / `table-tracker` / `select-all` 三个 ProseMirror 插件 + `useSourceModeTransition` hook + `editor-root-click` 空白点击定位；
  - `App` 734 → 281 行：抽出 `Topbar/`（`EditorTopbar` / `ExportMenu` / `ThemeMenu` / `SaveIndicator`）+ `SplitPane` 分屏组件 + `useGlobalShortcuts` / `useStartupFile` hooks。

### 文档

- **#51**：版本历史从 `README.md` 迁移到独立 `CHANGELOG.md`（Keep a Changelog 风格），`README.md` 仅保留最近 5 个版本摘要并链接本文件。
- **#52**：新增 `ARCHITECTURE.md`，梳理整体分层、关键模块职责与数据流，链接 `docs/` 深度设计文档。

## [2.3.5] - 2026-08-16

专注模式复合块高亮修复 + Rust 命令单测补全 + 版本号同步：

- **#56** 修复专注模式点击列表/表格当前块不高亮——`editor-modes.ts` 装饰原先取光标所在「最内层块」（`findParentNodeClosestToPos(n => n.isBlock)`），列表（`bullet_list > list_item > paragraph`）/表格（`table > table_row > table_cell > paragraph`）内命中内部 paragraph，而 CSS 只高亮 `.ProseMirror` 直接子节点，导致外层列表/表格被整体弱化到 0.35 点不亮；改为取光标所在「文档顶层块」（`$head.node(1)`，即 `.ProseMirror` 直接子节点），装饰粒度与 CSS 高亮粒度一致，列表→`bullet_list`/`ordered_list`、表格→`table` 均正确点亮，新增 `tests/unit/editor-modes.test.ts` 5 个用例验证各块类型。
- **#47** 为 `search.rs` 的 `search_in_workspace` 补 9 个单测（空查询/工作区不存在/大小写切换/非法正则/跨文件行号与路径/隐藏目录跳过/非 UTF-8 静默跳过/UTF-8 列号计数/超大文件跳过），复用 `mod.rs` 既有临时目录模式。
- **#48** 为 `pandoc.rs` 补单测并做「参数拼装与执行分离」重构（`build_pandoc_command`/`run_pandoc`），用注入假脚本覆盖 `--resource-path` 追加/非目录忽略/pandoc 缺失/非零退出码/成功 5 个分支，无需 CI 安装 pandoc。
- CI `test` job 增加 Rust `cargo test` 步骤；同步 Cargo.toml/Cargo.lock/tauri.conf.json/package.json 版本号至 2.3.5（此前 Cargo.toml 滞后在 2.2.0）。

详见 [docs/v2.3.5 设计文档.md](docs/v2.3.5%20设计文档.md)。

## [2.3.4] - 2026-08-14

打开瞬间抖动根治 + 切 tab 大纲定位修复：

- v2.3.3 后用户实测仍有两个问题——打开文件瞬间抖动一下且文件越大越抖；切 tab 后大纲高亮停在顶部需手动滚动才恢复。
- 问题①根因是打开路径上三个「渐进改变高度」环节都在首帧后发生、浏览器滚动锚定逐次补偿：代码块懒挂载前 `cmHost` 为空 div、Mermaid 未缓存首渲染高度跳变、滚动恢复被未撑开的 scrollHeight 钳制。修复：代码块挂载前用与 CodeMirror 同字体/行高/padding/max-height 的 `<pre>` 纯文本占位（挂载前后高度差≈0）；Mermaid 首渲染 min-height 取 max(占位, 实测) 只增不减；滚动恢复逐帧重试到 30 帧上限。
- 问题②为 v2.3.3 采样重构引入：切 tab 重灌文档后选区被钳到文档头，大纲重算按选区推导高亮跳回顶部且此后无 scroll 事件触发采样。修复：重算完成后按当前 scrollTop 采样定位，防抖窗口内标记 stale 跳过采样与选区推导，插件创建后追加 rAF 初始采样兜底。

详见 [docs/v2.3.4 设计文档.md](docs/v2.3.4%20设计文档.md)。

## [2.3.3] - 2026-08-12

大文档窗口抖动 + 引用块滚动掉帧根治：

- ①视口上方图表后台预渲染变高触发滚动锚定反复补偿（抖动），且重复图表每张仍 ~150ms 全量渲染形成 ~9s 预渲染风暴。修复：按源码 LRU 缓存 SVG + 实测高度（命中仅 ~2ms），创建即预留精确高度（占位→渲染跳变为 0），空闲队列跳过视口上方图表（锚定补偿消失）。
- ②`posAtCoords` 采样在万行文档线性扫描文档级子节点 rect，引用块区域单次 55-67ms。修复：批量缓存标题元素滚动坐标，采样退化为 scrollTop 与缓存数组二分比较 + 120ms 节流，彻底移除 posAtCoords，缓存随文档变更防抖重建并在总高/宽度变化时自动重建。

详见 [docs/v2.3.3 设计文档.md](docs/v2.3.3%20设计文档.md)。

## [2.3.2] - 2026-08-10

万行多图文档滚动掉帧修复：v2.3.1 的视口懒渲染把渲染开销从「打开时」转移到「滚动时」——滚到未渲染图表处逐张 ~150ms 卡顿。修复：`mermaid-view.ts` 新增空闲预渲染队列，`requestIdleCallback` 每个空闲槽渲染一张，滚动停歇 250ms 内自动暂停，滚得快落在未预渲染图表时仍由视口即时渲染兜底。实测静止 16s 后 59/60 张后台完成；全文滚动 51 长任务/4.2s → 27/2.8s。详见 [docs/v2.3.2 设计文档.md](docs/v2.3.2%20设计文档.md)。

## [2.3.1] - 2026-08-08

万行多图文档打开卡顿修复：Mermaid 图表打开即同步渲染全部（每张 ~150ms，60 张 ~9s 长任务）。修复：图表改为 IntersectionObserver 视口懒渲染（300px 预载边距），视口外仅保留占位容器，`update` 在进入视口前跳过渲染。实测打开时长任务 6.5~7.4s → 1.9s。详见 [docs/v2.3.1 设计文档.md](docs/v2.3.1%20设计文档.md)。

## [2.3.0] - 2026-08-06

性能回退修复 + 源码模式增强 + 保存链路稳健性 + 社区修复：

- **#31** 修复万行文档编辑/滚动掉帧（保存路径 flush 跳过 idle 编辑器，避免重复全文序列化）。
- **#29** 源码模式查找替换——`Ctrl/Cmd+F`/`Ctrl/Cmd+R` 在源码模式路由到 CodeMirror 内置查找/替换面板。
- **#26** 光标/滚动映射增强——按源行权重映射 PM 位置 + 光标行片段匹配回退。
- **#27** 退出源码模式重置撤销历史；**#28** 源码模式可访问性（ARIA 属性）。
- 打开文件不再误判 dirty（publisher 以解析后 doc 序列化结果为同步基线）。
- **#25** Markdown 往返保真单测——无头 Milkdown 驱动真实 parser/serializer，修复 toc 节点序列化静默丢失 `[TOC]` 的真 bug。
- 保存链路（PR #34）、多标签滚动/光标位置按文件路径读写（#30/PR #35）、macOS E2E 平台按键兼容（#36/PR #37）、CI 双平台矩阵。

详见 [docs/v2.3.0 设计文档.md](docs/v2.3.0%20设计文档.md)。

## [2.2.0] - 2026-07-30

新增源代码模式（#19）：整页切换为 CodeMirror 6 编辑原始 Markdown（GFM 高亮 + 行号）；顶栏按钮 + 默认 `Ctrl/Cmd+Alt+S`；按标签页记忆；与专注/打字机互斥；退出 re-parse 回 WYSIWYG；分屏独立切换。详见 [docs/v2.2.0 设计文档.md](docs/v2.2.0%20设计文档.md)。

## [2.1.0] - 2026-07-20

合并社区贡献者 @TomGoh 的三项工作区/主题修复并新增 Linux 发行版：

- **#11/PR #15** 大型工作区按需加载与文件树渲染（Rust `list_dir` 单层浅扫 + `spawn_blocking`，前端按需加载 + 窗口化渲染）。
- **#14/PR #16** 同步原生控件与主题配色（`color-scheme`）。
- **#12/PR #17** 打开文件保留侧边栏文件树（行内 spinner/错误图标 + 竞态处理）。
- **#13/PR #18** Release 增加 Linux amd64 构建（AppImage + deb）。

详见 [docs/v2.1.0 设计文档.md](docs/v2.1.0%20设计文档.md)。

## [2.0.2] - 2026-07-10

补全 E2E 测试覆盖并修复测试驱动的三个生产 bug：`auto-pair.ts` 无选区配对崩溃；`callout.ts` 解析器不兼容 Obsidian 常见写法；`frontmatter.ts` NodeView 漏设 `data-value`。新增 8 个 E2E 文件 67 用例，修复 4 个 flaky 测试。详见 [docs/v2.0.2 设计文档.md](docs/v2.0.2%20设计文档.md)。

## [2.0.1] - 2026-07-08

修复 Mermaid 多行节点文字底部被边框裁切：三因素叠加（`:root line-height` 继承、`useMaxWidth` 回流、`stroke-width` 向内侵占）。修复：`mermaid-view.ts` 提取 `MERMAID_CONFIG` 常量补 `htmlLabels:true`/`padding:20`/`useMaxWidth:false`/`fontSize:14px`，`App.css` 锁定两阶段 `line-height`/`font-size`，新增 9 个回归用例。详见 [docs/v2.0.1 设计文档.md](docs/v2.0.1%20设计文档.md)。

## [2.0.0] - 2026-07-01

UI 视觉与交互体验全面优化：①设计令牌系统（CSS 变量统一配色/阴影/圆角/动效/聚焦环）；②统一 SVG 图标库（`icons.tsx` 线性风格）；③现代化滚动条；④`:focus-visible` 键盘聚焦环；⑤菜单/模态弹入动效；⑥ghost 顶栏按钮；⑦渐变品牌标题；⑧活跃 tab 卡片样式；⑨活跃文件左侧指示条；⑩iOS 风格 Toggle；⑪模态毛玻璃遮罩；⑫文本选择色；⑬过渡曲线统一令牌。纯样式重构，编辑器逻辑不变。详见 [docs/v2.0.0 设计文档.md](docs/v2.0.0%20设计文档.md)。

## [1.2.10] - 2026-06-20

修复全部替换 alert 报错：Tauri ACL 缺 `dialog:allow-message`/`dialog:allow-ask` 权限，补齐后修复全项目 20 处 alert/confirm 调用；新增 10 个测试用例。

## [1.2.9] - 2026-06-18

三项回归修复：①表格列宽拖拽手柄不可见（补 hover 显形）；②全部替换/保存报错 `message not allowed by acl`（新增 `permissions/app-commands.toml` 为 13 个 command 显式定义权限）；③代码块点击第一行光标跳到 9-11 行（`CodeBlockNodeView.setSelection` 位置翻译修正）。新增 6 个测试用例。

## [1.2.8] - 2026-06-15

三项改进：①新增行内公式插入入口（`insertInlineMath`）；②彻底修复 frontmatter 删除块误删底部块（增加 DOM 焦点回退路径）；③修复列表内点代码块/表格/标题按钮报错（新增 `exitListIfNeeded`）。新增 7 个测试用例。

## [1.2.7] - 2026-06-12

修复工具栏 5 个边界 bug（删除块误删、toc 删除无反应、末尾块越界、列表重复 wrap、代码块内 wrap 报错）。新增 14 个测试用例。

## [1.2.6] - 2026-06-08

修复块级公式插入「不能用」：插入空 `math_display` 节点后自动 `NodeSelection` 选中并 dblclick 进入编辑态，空值显示虚线占位框。新增 6 个测试用例。

## [1.2.5] - 2026-06-05

新增 Mermaid 图表拖动平移：缩放 >100% 时拖动查看、双击重置、重新渲染时重置平移、`destroy` 清理监听器。新增 11 个测试用例。

## [1.2.4] - 2026-06-02

修复万行文档滚轮失效（`passive:false` 监听器改按需挂载，抽到 `useCtrlWheelZoom` hook）；修复表格「删列/删行」按钮无效（改用 `prosemirror-tables` 直接删除）。新增 24 个测试用例。

## [1.2.3] - 2026-05-28

新增 HTML 嵌入/行内标签渲染（白名单 + DOMParser + LRU 缓存，过滤 XSS）；新增脚注支持；Mermaid 新增下载按钮和 Ctrl+滚轮缩放。

## [1.2.2] - 2026-05-25

新增 `Ctrl/Cmd+滚轮` 缩放文档（50%~300%）；修复 GitHub Action 中 actions/upload-artifact@v5 的 node20 弃用警告。

## [1.2.1] - 2026-05-22

修复 GitHub Action E2E 测试全部失败（需先点击「打开文件夹」加载 mock 工作区）；修复 Node.js 20 弃用警告（actions 从 v4 升级到 v5）。

## [1.2.0] - 2026-05-20

性能优化（插件回调 `docChanged` 守卫、cursor-saver 防抖、TabsBar/useAutoSave 精准订阅、代码块视口懒挂载、查找面板防抖）；新增 Ctrl+R 替换快捷键；建立自动化测试体系（169 用例，GitHub Action 阻断构建）。

## [1.1.5] - 2026-05-15

修复快捷键系统致命 bug（`matchBinding` 的 `MODIFIER_KEYS` 漏了 `"mod"`，导致 Ctrl+F/Ctrl+\/Ctrl+'/Ctrl+, 失效）；新增 Ctrl+K 插入链接、Ctrl+Alt+0 转普通段落。

## [1.1.4] - 2026-05-12

修复点击文档右侧空白区跳到文档最底部：把 x 坐标夹到内容区内重查 `posAtCoords`。

## [1.1.3] - 2026-05-10

修复无序/有序列表插入报错（wrap 漏包 `list_item`）；工具栏新增「删除块」按钮；优化 mermaid/frontmatter 的 `stopEvent`。

## [1.1.2] - 2026-05-08

更换应用图标（`tauri icon` 重新生成全平台图标）。

## [1.1.1] - 2026-05-06

修复多个块插入问题（分割线/表格/公式/callout/TOC 落行、列表/引用 wrap 报错、表格列宽调整报错）；Mermaid 与公式支持双击编辑源码；Ctrl+A 全选全文；点击空白追加段落；Ctrl+N 新建草稿自动聚焦。

## [1.1.0] - 2026-05-01

新建文件（Ctrl+N 未命名草稿，Ctrl+S 另存为）；工具栏重构成固定行并把斜杠菜单块类型全部做成按钮；修复斜杠菜单插入表格无法填写。

## [1.0.1] - 2026-04-25

修复文件关联（双击 .md 自动打开）；新增单实例支持（程序已运行时转发文件路径到主窗口）。

## [1.0.0] - 2026-04-20

首个正式版。品牌重命名 Inkling → InklingMD，新增 MIT 开源许可证与贡献者指南；修复中文句号字形（#9）、合并 PR #8 本地图片相对路径；侧边栏打开按钮改为图标样式。

## [0.9.0] - 2026-04-10

多面板分屏（标签页右键「在分屏打开」）、拖拽块排序（⋮⋮ 手柄）、导出长图 PNG、文档大纲导出、多窗口（Tauri WebviewWindow）。

## [0.8.4] - 2026-04-05

拼写检查开关；单文件模式（打开散落 md 不绑定文件夹）。

## [0.8.3] - 2026-04-03

修复专注模式无效果（CSS 选择器层级写反）。

## [0.8.2] - 2026-04-02

定位并修复打开 md 白屏根因（remark-frontmatter 缺少 options）。

## [0.8.1] - 2026-04-01

修复打开 md 白屏 + 侧边栏关闭后无法打开文件死锁（编辑器降级与全局错误捕获）。

## [0.8.0] - 2026-03-28

禅模式（F11）、文件夹折叠状态记忆、书签/收藏、自动配对补全、图片缩放/对齐、行内图片、快捷键帮助补充 F11。

## [0.7.0] - 2026-03-20

全局搜索（`Ctrl+Shift+F`）、斜杠菜单 `/`、callout 提示框、标签页右键菜单 + 拖拽重排、文件树重命名/删除/新建、最近打开文件列表、编辑位置记忆、编辑器错误边界。

## [0.6.0] - 2026-03-12

导出 Word（.docx，走 Pandoc）、应用级快捷键自定义面板（含冲突检测、一键恢复默认）。

## [0.5.0] - 2026-03-05

专注模式 / 打字机模式、查找替换（正则）、偏好设置面板、YAML Front Matter、脚注、`[TOC]` 目录自动生成、文件外部修改监听、快捷键体系与帮助面板、复制为富文本/Markdown。

## [0.4.0] - 2026-02-25

多标签页编辑（标签页切换、关闭确认、文件树已打开标记）。

## [0.3.0] - 2026-02-15

主题系统与明暗模式、导出 HTML/PDF、大纲面板、Mermaid 图表、KaTeX 公式。

## [0.2.0] - 2026-02-05

图片渲染与拖拽/粘贴上传、链接跟随。

## [0.1.0] - 2026-01-20

基础所见即所得编辑器。