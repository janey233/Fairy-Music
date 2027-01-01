// Fairy Music v5.82：任务栏按钮悬停辅助程序
// 作用：
//   1. 通过 UI Automation 找到 Fairy Music 在任务栏上的按钮位置（支持 Win10 传统任务栏与 Win11 XAML 任务栏）；
//   2. 轮询鼠标是否悬停在该按钮上（用 WindowFromPoint 校验，全屏游戏/窗口遮挡任务栏时不会误判）；
//   3. 悬停期间隐藏 Windows 自带的缩略图预览窗口（Win10 的 TaskListThumbnailWnd；Win11 新任务栏的
//      Xaml_WindowedPopupClass「主机弹出窗口」/ XamlExplorerHostIslandWindow 悬停浮出层），让主程序弹出的迷你控制组件取而代之。
// 进程只通过 stdout 输出单行 JSON 事件，stdin 收到 quit 或关闭时退出。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

namespace FairyTaskbar
{
    static class Program
    {
        [StructLayout(LayoutKind.Sequential)]
        struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        struct RECT { public int L, T, R, B; }

        [StructLayout(LayoutKind.Sequential)]
        struct MSG { public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; public uint lPrivate; }

        delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

        [DllImport("user32.dll")]
        static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")]
        static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")]
        static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]
        static extern bool IsWindow(IntPtr h);
        // v6.6.1：DWM 隐身（cloak）—— 让系统预览窗口对合成器「隐形」，explorer 仍认为它处于显示状态，
        // 不会反复重播显示动画 / 反复重显，从根源消除 ShowWindow 隐藏 ↔ 系统重显造成的闪烁与“顶开”迷你面板
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
        const int DWMWA_CLOAK = 13;
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")]
        static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")]
        static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll")]
        static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
        // v5.85：窗口显示事件钩子 —— 系统预览浮出层刚显示就同步隐藏，比轮询更快，消除一帧级闪现
        [DllImport("user32.dll")]
        static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);
        [DllImport("user32.dll")]
        static extern bool UnhookWinEvent(IntPtr hWinEventHook);
        [DllImport("user32.dll")]
        static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
        [DllImport("user32.dll")]
        static extern bool TranslateMessage([In] ref MSG lpMsg);
        [DllImport("user32.dll")]
        static extern IntPtr DispatchMessage([In] ref MSG lpMsg);
        [DllImport("user32.dll")]
        static extern uint MsgWaitForMultipleObjects(uint nCount, IntPtr pHandles, bool bWaitAll, uint dwMilliseconds, uint dwWakeMask);
        [DllImport("user32.dll")]
        static extern short GetAsyncKeyState(int vKey);

        const int SW_HIDE = 0;
        const uint EVENT_OBJECT_CREATE = 0x8000;
        const uint EVENT_OBJECT_SHOW = 0x8002;
        const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        const uint WINEVENT_SKIPOWNPROCESS = 0x0002;
        const uint PM_REMOVE = 0x0001;
        const uint QS_ALLINPUT = 0x04FF;
        static WinEventDelegate winEventDelegate = new WinEventDelegate(WinEventProc);
        static IntPtr winEventHook = IntPtr.Zero;
        static string aumid = "com.sona.music";
        static string appName = "Fairy Music";
        static bool probe = false;
        static IntPtr mainHwnd = IntPtr.Zero;
        static volatile bool suppressPreview = true;
        static uint shellGen = 1;
        static long msgGen = 0;
        static IntPtr lastShellHwnd = IntPtr.Zero;
        static long lastStdinTick = 0;

        static AutomationElement btnEl = null;
        static IntPtr btnRoot = IntPtr.Zero;
        static long lastFindTick = 0;
        static long lastRectTick = 0;
        static long nowTick = 0;
        static bool hasRect = false;
        static bool rectTrusted = false;
        static long lastPreloadTry = 0;
        static long lastHookRectTry = 0;
        static RECT rect;
        static bool lastOver = false;
        static bool first = true;
        static long lastEmit = 0;
        static long lastScan = 0;
        static int hidTotal = 0;
        static int xamlHidTotal = 0;
        // Win11 新任务栏的悬停缩略图是 explorer 的 XAML 浮出层窗口（Xaml_WindowedPopupClass「主机弹出窗口」）。
        // 记录悬停开始时就已经可见的 XAML 浮出层（例如用户先打开的右键菜单），只隐藏悬停期间新冒出来的预览层。
        static HashSet<IntPtr> xamlPreexisting = new HashSet<IntPtr>();
        // v6.6.1：当前被 DWM cloak（隐身）的预览/提示窗口集合；离开按钮或窗口被系统自行隐藏后解除隐身
        static HashSet<IntPtr> cloaked = new HashSet<IntPtr>();
        static long lastCloakCleanup = 0;
        static long leftOverAt = 0;
        static bool wasOver = false;
        static long overLeaveSince = 0; // v6.5.2：离开任务栏按钮的消抖起点，防止预览浮层遮挡探测点导致 over 抖动重弹面板
        static uint trayPid = 0;
        // v6.10.19：按 pid 缓存 topbar 进程名判定，避免每次光标探测都创建 Process 对象
        static uint wrPid = 0;
        static bool wrPidChecked = false;
        static bool wrPidIsTopbar = false;
        // v5.86.1：Win11 的 XAML 预览宿主窗口（Xaml_WindowedPopupClass「主机弹出窗口」）会被系统复用且长期保持可见状态，
        // 如果悬停开始时它刚好可见并被记入 xamlPreexisting，后续预览内容复用到同一窗口就再也不会被隐藏（系统预览暴露）。
        // 因此只有用户在任务栏上刚刚点过鼠标（右键菜单 / 音量等系统浮出层）时才豁免已存在的浮出层，普通悬停一律隐藏。
        static int lastTaskbarClickTick = -100000;
        static bool prevLButtonDown = false;
        static bool prevRButtonDown = false;
        static int nowTick32 = 0;
        // v6.3：光标位置缓存与轻量探测节流（减少 WindowFromPoint / 跨进程 UIA 调用频率）
        static int lastCursorX = -2147483647;
        static int lastCursorY = -2147483647;
        static long lastCursorProbeTick = 0;
        static bool cachedOnTaskbar = false;
        static long lastProbeScan = 0;

        static string ClassOf(IntPtr h)
        {
            StringBuilder sb = new StringBuilder(128);
            try { GetClassName(h, sb, sb.Capacity); } catch { }
            return sb.ToString();
        }

        static bool IsTaskbarRoot(IntPtr h)
        {
            if (h == IntPtr.Zero) return false;
            string c = ClassOf(h);
            return c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd";
        }

        static bool IsTaskbarAt(IntPtr h)
        {
            if (h == IntPtr.Zero) return false;
            if (IsTaskbarRoot(h)) return true;
            try { return IsTaskbarRoot(GetAncestor(h, 2)); } catch { return false; }
        }

        static bool RectHasPoint(IntPtr h, POINT p)
        {
            RECT r;
            if (!GetWindowRect(h, out r)) return false;
            return p.X >= r.L && p.X < r.R && p.Y >= r.T && p.Y < r.B;
        }

        static IntPtr FindTaskbarUnderCursor(POINT p)
        {
            IntPtr tray = FindWindow("Shell_TrayWnd", null);
            if (tray != IntPtr.Zero && RectHasPoint(tray, p)) return tray;
            // v6.10.17：WinRust 的 topbar 是分层/穿透窗口，WindowFromPoint 在任务栏按钮上会返回桌面 Progman/SHELLDLL_DefView，
            // 因此这里不能只看 WindowFromPoint，还要用 topbar 及其 Shell_TrayWnd 根窗口的屏幕矩形判断。
            if (tray != IntPtr.Zero && IsWinRustTaskbar(tray))
            {
                RECT br;
                if (GetWinRustBarRect(tray, out br) && p.X >= br.L && p.X < br.R && p.Y >= br.T && p.Y < br.B) return tray;
            }
            IntPtr found = IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (ClassOf(h) == "Shell_SecondaryTrayWnd" && RectHasPoint(h, p)) { found = h; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        // v6.10.17：按屏幕坐标判断光标是否位于任务栏（含 WinRust topbar）
        static bool IsPointOnTaskbar(POINT p)
        {
            IntPtr at = WindowFromPoint(p);
            if (IsTaskbarAt(at)) return true;
            try
            {
                IntPtr tray = FindWindow("Shell_TrayWnd", null);
                if (tray != IntPtr.Zero && IsWinRustTaskbar(tray))
                {
                    RECT br;
                    if (GetWinRustBarRect(tray, out br) && p.X >= br.L && p.X < br.R && p.Y >= br.T && p.Y < br.B) return true;
                }
            }
            catch { }
            return false;
        }

        static bool GetWinRustBarRect(IntPtr root, out RECT bar)
        {
            bar = new RECT();
            if (root == IntPtr.Zero || !IsWinRustTaskbar(root)) return false;
            try
            {
                if (!GetWindowRect(root, out bar) || bar.R <= bar.L || bar.B <= bar.T) return false;
                uint pid;
                GetWindowThreadProcessId(root, out pid);
                IntPtr topbar = FindTopbarWindow(pid);
                RECT realBar;
                if (topbar != IntPtr.Zero && GetWindowRect(topbar, out realBar) && realBar.R > realBar.L && realBar.B > realBar.T) bar = realBar;
                return bar.R > bar.L && bar.B > bar.T;
            }
            catch { return false; }
        }

        static IntPtr FindTopbarWindow(uint pid)
        {
            IntPtr topbar = IntPtr.Zero;
            if (pid == 0) return IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                uint hp;
                if (GetWindowThreadProcessId(h, out hp) == 0 || hp != pid) return true;
                if (ClassOf(h) == "topbar") { topbar = h; return false; }
                return true;
            }, IntPtr.Zero);
            return topbar;
        }

        static AutomationElement FindButton(IntPtr root)
        {
            try
            {
                AutomationElement tb = AutomationElement.FromHandle(root);
                if (tb == null) return null;
                try
                {
                    PropertyCondition byId = new PropertyCondition(AutomationElement.AutomationIdProperty, aumid);
                    AutomationElement el = tb.FindFirst(TreeScope.Descendants, byId);
                    if (el != null) return el;
                }
                catch { }
                try
                {
                    PropertyCondition byType = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
                    AutomationElementCollection all = tb.FindAll(TreeScope.Descendants, byType);
                    int n = Math.Min(all.Count, 160);
                    for (int i = 0; i < n; i++)
                    {
                        try
                        {
                            string nm = all[i].Current.Name;
                            if (nm == appName || nm.StartsWith(appName + " -") || nm.StartsWith(appName + " —")) return all[i];
                        }
                        catch { }
                    }
                }
                catch { }
            }
            catch { }
            return null;
        }

        // v6.10.13：WinRust（rust-explorer 的 topbar.exe 任务栏外壳）适配
        // WinRust 任务栏同样是 Shell_TrayWnd 类窗口，但按钮由 Direct2D 自绘、UIA 子树为空（descendants=0），
        // 因此无法通过 UIA 找到 Fairy Music 按钮；且它的悬停预览窗是顶层窗口 topbar_preview（360x270，位于按钮正上方）。
        static bool IsWinRustPreviewClass(string c)
        {
            return c == "topbar_preview" || (c != null && c.StartsWith("topbar_preview"));
        }

        static bool IsWinRustTaskbar(IntPtr root)
        {
            if (root == IntPtr.Zero) return false;
            try
            {
                uint pid;
                if (GetWindowThreadProcessId(root, out pid) == 0 || pid == 0) return false;
                if (wrPidChecked && wrPid == pid) return wrPidIsTopbar;
                bool ok = false;
                try
                {
                    using (Process p = Process.GetProcessById((int)pid))
                    {
                        ok = string.Equals(p.ProcessName, "topbar", StringComparison.OrdinalIgnoreCase);
                    }
                }
                catch { ok = false; }
                wrPid = pid;
                wrPidIsTopbar = ok;
                wrPidChecked = true;
                return ok;
            }
            catch { return false; }
        }

        static bool ReadWinRustPinIndex(out int pinIndex, out int pinCount)
        {
            pinIndex = -1; pinCount = 0;
            try
            {
                string fp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "topbar-pin-order.txt");
                if (!File.Exists(fp)) return false;
                string[] lines = File.ReadAllLines(fp);
                for (int i = 0; i < lines.Length; i++)
                {
                    string ln = (lines[i] ?? "").Trim();
                    if (ln.Length == 0) continue;
                    if (pinIndex < 0 && ln.IndexOf("fairy music", StringComparison.OrdinalIgnoreCase) >= 0) pinIndex = pinCount;
                    pinCount++;
                }
                return pinCount > 0;
            }
            catch { return false; }
        }

        // WinRust 任务栏布局：图标行从参数栏左内边距开始等距排列（实测 72px 高任务栏间距 74px、首图标中心距左边 31px），
        // 依次为开始/设置(等系统按钮) -> 固定应用(topbar-pin-order.txt 顺序) -> 运行中未固定应用(追加在末尾)；右侧为托盘区 TrayNotifyWnd。
        static bool TryGetWinRustRect(IntPtr root, out RECT outRect)
        {
            outRect = new RECT();
            if (!IsWinRustTaskbar(root)) return false;
            try
            {
                RECT bar;
                if (!GetWinRustBarRect(root, out bar)) return false;
                int barH = bar.B - bar.T;
                if (barH < 28) return false;
                double scale = barH / 72.0;
                double pitch = Math.Max(40.0, 74.0 * scale);
                double firstCx = bar.L + 31.0 * scale;
                double trayL = bar.R;
                EnumChildWindows(root, delegate(IntPtr h, IntPtr l)
                {
                    if (ClassOf(h) == "TrayNotifyWnd")
                    {
                        RECT cr;
                        if (GetWindowRect(h, out cr) && cr.R > cr.L) trayL = cr.L;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);
                int pinIdx = -1, pinCount = 0;
                ReadWinRustPinIndex(out pinIdx, out pinCount);
                double cx;
                if (pinIdx >= 0)
                {
                    // 开始 + 2 个系统按钮之后依次是固定应用
                    cx = firstCx + (3 + pinIdx) * pitch;
                }
                else
                {
                    // 未固定：运行中的 Fairy Music 图标追加在图标行末尾（紧邻托盘区左侧）
                    cx = trayL - Math.Max(48.0, 59.0 * scale);
                }
                double bw = Math.Max(34.0, 44.0 * scale);
                double bh = Math.Max(34.0, barH - 16.0);
                double cy = bar.T + barH / 2.0;
                outRect.L = (int)Math.Round(cx - bw / 2.0);
                outRect.R = (int)Math.Round(cx + bw / 2.0);
                outRect.T = (int)Math.Round(cy - bh / 2.0 - 3.0);
                outRect.B = (int)Math.Round(cy + bh / 2.0 + 3.0);
                return outRect.R > outRect.L && outRect.B > outRect.T;
            }
            catch { return false; }
        }

        static bool winRustFallback = false;

        // v5.91：对指定任务栏根窗口定位按钮并读取矩形，不要求光标先落在任务栏上。
        // 这样后台可以提前预热（启动时立刻缓存、平时低频刷新），光标进入按钮的瞬间钩子就能用上准确的矩形。
        static bool RefreshRectForRoot(IntPtr root, bool forceFind)
        {
            long now = Environment.TickCount;
            nowTick = now;
            if (root == IntPtr.Zero) { rectTrusted = false; return false; }
            // v6.10.19：WinRust 任务栏 UIA 子树为空，直接走 D2D 布局计算，避免每 15 秒一次跨进程 UIA 遍历阻塞钩子消息泵
            if (IsWinRustTaskbar(root))
            {
                btnRoot = root;
                btnEl = null;
                lastFindTick = now;
                RECT wr;
                if (TryGetWinRustRect(root, out wr))
                {
                    rect = wr;
                    hasRect = true;
                    rectTrusted = true;
                    winRustFallback = true;
                    lastRectTick = now;
                    return true;
                }
                winRustFallback = false;
                rectTrusted = false;
                return false;
            }
            if (forceFind || btnEl == null || btnRoot != root || lastFindTick == 0 || now - lastFindTick > 15000)
            {
                btnRoot = root;
                btnEl = FindButton(root);
                lastFindTick = now;
                lastRectTick = 0;
            }
            if (btnEl == null)
            {
                RECT wr;
                if (TryGetWinRustRect(root, out wr))
                {
                    rect = wr;
                    hasRect = true;
                    rectTrusted = true;
                    winRustFallback = true;
                    lastFindTick = now;
                    lastRectTick = now;
                    return true;
                }
                winRustFallback = false;
                rectTrusted = false;
                return false;
            }
            winRustFallback = false;
            // UIA 跨进程读取 BoundingRectangle 较慢：250ms 内复用缓存，后台预热保证缓存足够新
            if (lastRectTick != 0 && now - lastRectTick <= 250 && rectTrusted) return true;
            try
            {
                System.Windows.Rect r = btnEl.Current.BoundingRectangle;
                if (r.IsEmpty || r.Width < 2 || r.Height < 2)
                {
                    btnEl = null;
                    lastFindTick = 0;
                    lastRectTick = 0;
                    rectTrusted = false;
                    return false;
                }
                rect.L = (int)Math.Round(r.X);
                rect.T = (int)Math.Round(r.Y);
                rect.R = (int)Math.Round(r.X + r.Width);
                rect.B = (int)Math.Round(r.Y + r.Height);
                hasRect = true;
                rectTrusted = true;
                lastRectTick = now;
                return true;
            }
            catch
            {
                // 任务栏重建 / 按钮暂时消失（例如主窗口隐藏到托盘）
                btnEl = null;
                lastFindTick = 0;
                lastRectTick = 0;
                rectTrusted = false;
                return false;
            }
        }

        static bool RefreshRect(bool forceFind)
        {
            long now = Environment.TickCount;
            POINT p;
            GetCursorPos(out p);
            // 只有光标真的落在任务栏窗口 / WinRust 任务栏矩形上时才去刷新，平时几乎零开销
            if (!IsPointOnTaskbar(p))
            {
                nowTick = now;
                return false;
            }
            IntPtr root = FindTaskbarUnderCursor(p);
            return RefreshRectForRoot(root, forceFind);
        }

        // v6.3：后台预热按钮矩形降频——空闲每 4s、光标在任务栏未悬停时每 180ms 刷一次；
        // 悬停期间（allowUia=false）完全不做跨进程 UIA，避免阻塞 WinEvent 钩子消息泵。
        static void PreloadRect(bool onTaskbar, bool allowUia)
        {
            if (!allowUia) return;
            long now = Environment.TickCount;
            nowTick32 = (int)now;
            long age = unchecked(now - lastRectTick);
            long minGap = onTaskbar ? 180 : 4000;
            bool stale = !rectTrusted || btnEl == null || age < 0 || age > minGap;
            if (!stale) return;
            long sinceTry = unchecked(now - lastPreloadTry);
            if (sinceTry >= 0 && sinceTry < minGap) return;
            lastPreloadTry = now;
            IntPtr root = IntPtr.Zero;
            if (onTaskbar)
            {
                POINT p;
                if (GetCursorPos(out p)) root = FindTaskbarUnderCursor(p);
            }
            if (root == IntPtr.Zero) root = FindWindow("Shell_TrayWnd", null);
            if (root != IntPtr.Zero)
            {
                bool force = btnRoot != root || unchecked(now - lastFindTick) > 15000 || btnEl == null;
                RefreshRectForRoot(root, force);
            }
        }

        static bool PointInButton(POINT p)
        {
            return PointInButton(p, 2);
        }

        static bool PointInButton(POINT p, int pad)
        {
            if (!hasRect) return false;
            return p.X >= rect.L - pad && p.X <= rect.R + pad && p.Y >= rect.T - pad && p.Y <= rect.B + pad;
        }

        // v5.90：判断光标是否正悬停在 Fairy Music 任务栏按钮上（含少量边缘余量），供常驻事件钩子快速拦截预览窗 / 系统提示
        static bool CursorNearOurButton()
        {
            POINT p;
            if (!hasRect || !rectTrusted || !GetCursorPos(out p)) return false;
            return PointInButton(p, 12);
        }

        // v5.90：距离任务栏点击太近时（右键菜单 / 托盘浮层刚弹出）不拦截 XAML 浮层，避免误伤系统菜单
        static bool TaskbarClickRecent()
        {
            int d = unchecked(Environment.TickCount - lastTaskbarClickTick);
            return d >= 0 && d < 1200;
        }

        static bool IsXamlFlyoutClass(string c)
        {
            // Win11 新任务栏的悬停缩略图宿主：Xaml_WindowedPopupClass（标题「主机弹出窗口」）；
            // 部分版本为 XamlExplorerHostIslandWindow。二者都属于 explorer 的顶层 XAML 浮出层。
            return c == "Xaml_WindowedPopupClass" || c == "XamlExplorerHostIslandWindow";
        }

        static bool IsExplorerXamlFlyout(IntPtr h, string cls)
        {
            if (!IsXamlFlyoutClass(cls)) return false;
            uint pid;
            if (GetWindowThreadProcessId(h, out pid) == 0) return false;
            if (trayPid != 0) return pid == trayPid;
            // 兜底：拿不到任务栏 pid 时，只隐藏标题为「主机弹出窗口」/“Host popup window”的浮出层
            StringBuilder sb = new StringBuilder(128);
            try { GetWindowText(h, sb, sb.Capacity); } catch { }
            string t = sb.ToString();
            return t == "主机弹出窗口" || t == "Host popup window";
        }

        // 悬停预览浮出层的候选探测点：以按钮中心为起点，沿上下左右四个方向各探几个距离。
// 底部任务栏的预览卡片在按钮正上方（宽卡片横向覆盖按钮两侧），顶部任务栏在正下方，侧边任务栏在左右两侧。
        static POINT[] ProbePoints()
        {
            int cx = (rect.L + rect.R) / 2;
            int cy = (rect.T + rect.B) / 2;
            int[] vds = new int[] { 28, 70, 130, 190 };
            int[] hds = new int[] { 24, 48 };
            POINT[] pts = new POINT[vds.Length * 2 + hds.Length * 2];
            int n = 0;
            for (int i = 0; i < vds.Length; i++)
            {
                int d = vds[i];
                pts[n].X = cx; pts[n].Y = rect.T - d; n++;
                pts[n].X = cx; pts[n].Y = rect.B + d; n++;
            }
            for (int i = 0; i < hds.Length; i++)
            {
                int d = hds[i];
                pts[n].X = rect.L - d; pts[n].Y = cy; n++;
                pts[n].X = rect.R + d; pts[n].Y = cy; n++;
            }
            return pts;
        }

        static bool IsLegacyPreviewClass(string c)
        {
            return c == "TaskListThumbnailWnd" || c == "TaskListThumbnailWndEx" || IsWinRustPreviewClass(c);
        }

        static bool SetCloak(IntPtr h, bool on)
        {
            if (h == IntPtr.Zero) return false;
            try
            {
                int v = on ? 1 : 0;
                return DwmSetWindowAttribute(h, DWMWA_CLOAK, ref v, sizeof(int)) == 0;
            }
            catch { return false; }
        }

        // v6.6.1：隐藏单个系统浮窗 —— 优先 DWM cloak（无闪烁、可逆、系统无感知），失败再回退 ShowWindow(SW_HIDE)
        // v6.9.96：只对确认属于本软件预览的窗口做一次性 ShowWindow(SW_HIDE)，禁止对共用 Shell XAML 宿主做长期 DWM cloak
        static void HideWindowNow(IntPtr h, bool xaml)
        {
            if (h == IntPtr.Zero || !suppressPreview) return;
            try
            {
                if (!IsWindow(h) || !IsWindowVisible(h)) return;
                if (ShowWindow(h, SW_HIDE))
                {
                    hidTotal++;
                    if (xaml) xamlHidTotal++;
                }
            }
            catch { }
        }

        static void UncloakAll()
        {
            if (cloaked.Count == 0) return;
            foreach (IntPtr h in cloaked)
            {
                try { if (IsWindow(h)) SetCloak(h, false); } catch { }
            }
            cloaked.Clear();
        }

        // 周期维护 cloak 集合：窗口销毁 / 被系统自行隐藏后立即解除隐身并移出；
        // 离开按钮 350ms 后、或刚刚在任务栏点过鼠标（右键菜单等可能复用同一个 XAML 宿主窗口）时全部解除，避免误伤其它浮层
        static void MaintainCloak()
        {
            if (cloaked.Count == 0) return;
            long now = Environment.TickCount;
            long since = unchecked(now - lastCloakCleanup);
            if (since >= 0 && since < 90) return;
            lastCloakCleanup = now;
            if (TaskbarClickRecent())
            {
                UncloakAll();
                return;
            }
            if (!wasOver && leftOverAt != 0)
            {
                long left = unchecked(now - leftOverAt);
                if (left < 0 || left >= 350)
                {
                    UncloakAll();
                    leftOverAt = 0;
                    return;
                }
            }
            List<IntPtr> drop = null;
            foreach (IntPtr h in cloaked)
            {
                bool dead = h == IntPtr.Zero || !IsWindow(h);
                bool hidden = !dead && !IsWindowVisible(h);
                if (!dead && !hidden) continue;
                if (!dead) SetCloak(h, false);
                if (drop == null) drop = new List<IntPtr>();
                drop.Add(h);
            }
            if (drop != null) foreach (IntPtr h in drop) cloaked.Remove(h);
        }

        // 悬停开始时记录已经存在的 explorer XAML 浮出层（例如用户先打开的右键菜单），只隐藏之后冒出来的预览层
        static void SnapshotXamlFlyouts()
        {
            xamlPreexisting.Clear();
            try
            {
                EnumWindows(delegate(IntPtr h, IntPtr l)
                {
                    if (!IsWindowVisible(h)) return true;
                    string c = ClassOf(h);
                    if (IsXamlFlyoutClass(c) && IsExplorerXamlFlyout(h, c)) xamlPreexisting.Add(h);
                    return true;
                }, IntPtr.Zero);
            }
            catch { }
        }

        // Win11 的 XAML 预览浮出层（Xaml_WindowedPopupClass「主机弹出窗口」，GetWindowRect 为 0x0，WindowFromPoint 也穿不透），
        // 只能通过 EnumWindows 枚举顶层窗口并隐藏悬停期间新冒出来的那一个。
        // v6.9.96：严格归属门控——仅当光标仍在本软件按钮矩形附近、无刚发生的任务栏点击、预览/浮层与按钮横向走廊重合时才算归属本软件
        static bool InOurPreviewCorridor(IntPtr h, bool isXaml)
        {
            if (!suppressPreview || !hasRect || !rectTrusted || TaskbarClickRecent()) return false;
            POINT p;
            if (!GetCursorPos(out p)) return false;
            if (!PointInButton(p, 6)) return false;
            if (!isXaml)
            {
                RECT r;
                if (GetWindowRect(h, out r) && (r.R - r.L) > 20)
                {
                    int btnCx = (rect.L + rect.R) / 2;
                    int rCx = (r.L + r.R) / 2;
                    int tol = Math.Max((rect.R - rect.L) * 2, 240);
                    if (Math.Abs(rCx - btnCx) > tol) return false;
                }
            }
            return true;
        }

        // v6.9.96：每轮最多处理离本软件按钮中心最近的一个新冒出的 XAML 浮层，绝不遍历隐藏全部浮层（保护右键菜单等）
        static void HideXamlFlyoutWindows()
        {
            if (!suppressPreview) return;
            try
            {
                IntPtr best = IntPtr.Zero;
                double bestDist = double.MaxValue;
                EnumWindows(delegate(IntPtr h, IntPtr l)
                {
                    if (!IsWindowVisible(h)) return true;
                    string c = ClassOf(h);
                    if (!IsXamlFlyoutClass(c)) return true;
                    if (!IsExplorerXamlFlyout(h, c)) return true;
                    if (xamlPreexisting.Contains(h)) return true;
                    if (!InOurPreviewCorridor(h, true)) return true;
                    RECT r;
                    double d = 0;
                    if (GetWindowRect(h, out r) && r.R > r.L)
                    {
                        double rcx = (r.L + r.R) / 2.0;
                        d = Math.Abs(rcx - (rect.L + rect.R) / 2.0);
                    }
                    if (d < bestDist) { bestDist = d; best = h; }
                    return true;
                }, IntPtr.Zero);
                if (best != IntPtr.Zero) HideWindowNow(best, true);
            }
            catch { }
        }

        // v5.82.1：实测当前 Win11 的预览窗口 TaskListThumbnailWnd 位于任务栏按钮上方的探测点上（WindowFromPoint 命中，
        // 它的 GetWindowRect 在枚举时并不可靠）。因此直接用 WindowFromPoint 探测预览区域并隐藏命中的缩略图窗口。
        static void HidePreviewAtProbes()
        {
            if (winRustFallback) return; // WinRust 的 topbar_preview 由 EnumWindows 按窗口类处理，无需探测命中
            try
            {
                POINT[] pts = ProbePoints();
                HashSet<IntPtr> seen = new HashSet<IntPtr>();
                for (int i = 0; i < pts.Length; i++)
                {
                    IntPtr h = WindowFromPoint(pts[i]);
                    if (h == IntPtr.Zero || !seen.Add(h)) continue;
                    if (!IsWindowVisible(h)) continue;
                    string c = ClassOf(h);
                    if (IsLegacyPreviewClass(c) && InOurPreviewCorridor(h, false))
                    {
                        HideWindowNow(h, false);
                    }
                }
            }
            catch { }
        }

        static void HideThumbnailPreviews()
        {
            // v6.10.19：WinRust 外壳下不存在 explorer 的 TaskListThumbnailWnd / XAML 预览层，跳过对应全量扫描降低悬停 CPU
            if (!winRustFallback)
            {
                // 1) Win10 / 旧版任务栏：传统 TaskListThumbnailWnd 缩略图窗口（顶层 EnumWindows 兜底）
                try
                {
                    EnumWindows(delegate(IntPtr h, IntPtr l)
                    {
                        if (!IsWindowVisible(h)) return true;
                        string c = ClassOf(h);
                        if (IsLegacyPreviewClass(c) && InOurPreviewCorridor(h, false))
                        {
                            RECT r;
                            if (GetWindowRect(h, out r)) HideWindowNow(h, false);
                        }
                        return true;
                    }, IntPtr.Zero);
                }
                catch { }
                // 2) 当前 Win11 任务栏的缩略图预览窗口（按钮上方探测区域命中即隐藏）
                HidePreviewAtProbes();
                // 3) Win11 的 XAML 预览浮出层（「主机弹出窗口」）
                HideXamlFlyoutWindows();
            }
            // 3.5) v6.10.13：WinRust 任务栏预览窗 topbar_preview 与提示浮层 topbar_tip（按 topbar 进程归属 + 光标在我们的按钮上隐藏）
            if (CursorNearOurButton() && !TaskbarClickRecent() && suppressPreview)
            {
                try
                {
                    EnumWindows(delegate(IntPtr h, IntPtr l)
                    {
                        if (!IsWindowVisible(h)) return true;
                        string c = ClassOf(h);
                        if (!IsWinRustPreviewClass(c) && c != "topbar_tip") return true;
                        uint pid;
                        if (GetWindowThreadProcessId(h, out pid) == 0 || pid != trayPid) return true;
                        if (!cloaked.Contains(h)) HideWindowNow(h, false);
                        return true;
                    }, IntPtr.Zero);
                }
                catch { }
            }
            // 4) v5.90：隐藏 explorer 在悬停约 1 秒后弹出的任务栏提示条（tooltips_class32，会叠在迷你面板上）
            if (!winRustFallback && CursorNearOurButton() && !TaskbarClickRecent() && suppressPreview)
            {
                try
                {
                    EnumWindows(delegate(IntPtr h, IntPtr l)
                    {
                        if (!IsWindowVisible(h)) return true;
                        if (ClassOf(h) != "tooltips_class32") return true;
                        uint pid;
                        if (GetWindowThreadProcessId(h, out pid) == 0 || pid != trayPid) return true;
                        if (!cloaked.Contains(h)) HideWindowNow(h, false);
                        return true;
                    }, IntPtr.Zero);
                }
                catch { }
            }
        }

        static string JsonEsc(string s)
        {
            if (s == null) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        }

        // v5.86：系统预览窗（Win10 缩略图窗 / Win11 XAML 主机浮出层）的创建与显示事件都在这里拦截。
        // 注意：绝不能用 WM_CLOSE 销毁 XAML 浮出层（实测会让 Win11 任务栏 XAML 的 UIA 树失效，找不到应用按钮，
        // 必须重启 explorer 才能恢复）。这里只在 CREATE / SHOW 时 ShowWindow(SW_HIDE)，让它在第一帧绘制前就隐藏。
        static void SuppressPreviewWindow(IntPtr hwnd, string c)
        {
            if (!suppressPreview) return;
            if (IsLegacyPreviewClass(c) && !InOurPreviewCorridor(hwnd, false)) return;
            if (IsXamlFlyoutClass(c) && !InOurPreviewCorridor(hwnd, true)) return;
            if (IsLegacyPreviewClass(c))
            {
                if (!cloaked.Contains(hwnd)) HideWindowNow(hwnd, false);
                return;
            }
            if (IsXamlFlyoutClass(c) && IsExplorerXamlFlyout(hwnd, c) && !xamlPreexisting.Contains(hwnd) && !TaskbarClickRecent())
            {
                if (!cloaked.Contains(hwnd)) HideWindowNow(hwnd, true);
                return;
            }
            // v5.90：任务栏悬停约 1 秒后出现的系统提示条也会盖在迷你面板上，一并拦截
            if (c == "tooltips_class32")
            {
                uint pid;
                if (trayPid != 0 && GetWindowThreadProcessId(hwnd, out pid) != 0 && pid == trayPid)
                {
                    if (!cloaked.Contains(hwnd)) HideWindowNow(hwnd, false);
                }
            }
        }

        static void WinEventProc(IntPtr hook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
        {
            if (hwnd == IntPtr.Zero) return;
            if (eventType != EVENT_OBJECT_CREATE && eventType != EVENT_OBJECT_SHOW) return;
            // v5.90：钩子启动后就常驻，只在光标真正位于 Fairy Music 按钮附近时才处理事件（其它应用/其它图标完全不受影响）
            if (idObject != 0 || idChild != 0) return;
            POINT p;
            if (!GetCursorPos(out p)) return;
            if (!hasRect || !rectTrusted)
            {
                // 启动后 / 任务栏重建后矩形还没预热：光标在任务栏上时同步补找一次（节流 500ms）
                long now = Environment.TickCount;
                long sinceTry = unchecked(now - lastHookRectTry);
                if (sinceTry < 0 || sinceTry >= 500)
                {
                    if (!IsPointOnTaskbar(p)) return;
                    lastHookRectTry = now;
                    IntPtr root = FindTaskbarUnderCursor(p);
                    if (root != IntPtr.Zero) RefreshRectForRoot(root, true);
                }
            }
            else
            {
                long age = unchecked((long)Environment.TickCount - lastRectTick);
                if (age < 0 || age > 500)
                {
                    long now = Environment.TickCount;
                    long sinceTry = unchecked(now - lastHookRectTry);
                    if ((sinceTry < 0 || sinceTry >= 500) && IsPointOnTaskbar(p))
                    {
                        lastHookRectTry = now;
                        IntPtr root = FindTaskbarUnderCursor(p);
                        if (root != IntPtr.Zero) RefreshRectForRoot(root, false);
                    }
                }
            }
            if (!CursorNearOurButton()) return;
            try
            {
                string c = ClassOf(hwnd);
                SuppressPreviewWindow(hwnd, c);
            }
            catch { }
        }

        static void StartHideHook()
        {
            if (winEventHook != IntPtr.Zero) return;
            try { winEventHook = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, IntPtr.Zero, winEventDelegate, 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS); }
            catch { winEventHook = IntPtr.Zero; }
        }

        static void StopHideHook()
        {
            if (winEventHook == IntPtr.Zero) return;
            try { UnhookWinEvent(winEventHook); } catch { }
            winEventHook = IntPtr.Zero;
        }

        static void PumpMessages()
        {
            try
            {
                MSG msg;
                while (PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_REMOVE))
                {
                    TranslateMessage(ref msg);
                    DispatchMessage(ref msg);
                }
            }
            catch { }
        }

        // 等待期间系统一有窗口显示事件就立刻唤醒线程执行钩子回调；超时作为轮询兜底
        static void WaitAndPump(int ms)
        {
            try { MsgWaitForMultipleObjects(0, IntPtr.Zero, false, (uint)ms, QS_ALLINPUT); } catch { try { Thread.Sleep(ms); } catch { } }
            PumpMessages();
        }

        static void EmitState(bool over)
        {
            // 这里手动拼 JSON，避免依赖 System.Web 等额外程序集
            string rectPart = "";
            if (hasRect)
            {
                rectPart = ",\"rect\":[" + rect.L.ToString(CultureInfo.InvariantCulture) + "," + rect.T.ToString(CultureInfo.InvariantCulture) + "," +
                    (rect.R - rect.L).ToString(CultureInfo.InvariantCulture) + "," + (rect.B - rect.T).ToString(CultureInfo.InvariantCulture) + "]";
            }
            string line = "{\"ev\":\"state\",\"over\":" + (over ? "true" : "false") + ",\"hasRect\":" + (hasRect ? "true" : "false") + rectPart +
                ",\"gen\":" + msgGen.ToString(CultureInfo.InvariantCulture) +
                ",\"shellGen\":" + shellGen.ToString(CultureInfo.InvariantCulture) +
                ",\"sup\":" + (suppressPreview ? 1 : 0).ToString(CultureInfo.InvariantCulture) +
                ",\"hidden\":" + hidTotal.ToString(CultureInfo.InvariantCulture) +
                ",\"xh\":" + xamlHidTotal.ToString(CultureInfo.InvariantCulture) +
                ",\"wr\":" + (winRustFallback ? 1 : 0).ToString(CultureInfo.InvariantCulture) +
                ",\"ck\":" + cloaked.Count.ToString(CultureInfo.InvariantCulture) + "}";
            try { Console.Out.WriteLine(line); Console.Out.Flush(); } catch { }
        }

        static int RunProbe()
        {
            IntPtr tray = FindWindow("Shell_TrayWnd", null);
            AutomationElement el = tray != IntPtr.Zero ? FindButton(tray) : null;
            if (el == null)
            {
                Console.WriteLine("{\"found\":false}");
                return 1;
            }
            try
            {
                System.Windows.Rect r = el.Current.BoundingRectangle;
                string line = "{\"found\":true,\"name\":\"" + JsonEsc(el.Current.Name) + "\",\"aid\":\"" + JsonEsc(el.Current.AutomationId) +
                    "\",\"rect\":[" + ((int)r.X).ToString(CultureInfo.InvariantCulture) + "," + ((int)r.Y).ToString(CultureInfo.InvariantCulture) + "," +
                    ((int)r.Width).ToString(CultureInfo.InvariantCulture) + "," + ((int)r.Height).ToString(CultureInfo.InvariantCulture) + "]}";
                Console.WriteLine(line);
                return 0;
            }
            catch (Exception ex)
            {
                Console.WriteLine("{\"found\":false,\"error\":\"" + JsonEsc(ex.Message) + "\"}");
                return 1;
            }
        }

        [STAThread]
        static int Main(string[] args)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--aumid" && i + 1 < args.Length) aumid = args[++i];
                else if (args[i] == "--name" && i + 1 < args.Length) appName = args[++i];
                else if (args[i] == "--main-hwnd" && i + 1 < args.Length) { long hv; if (long.TryParse(args[++i], out hv)) mainHwnd = new IntPtr(hv); }
                else if (args[i] == "--suppress" && i + 1 < args.Length) suppressPreview = args[++i] != "0";
                else if (args[i] == "--probe") probe = true;
            }
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
            // v6.9.96：PerMonitorV2 优先（多屏不同缩放精确物理像素），不支持时回退系统 DPI 感知
            try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch { } }
            if (probe) return RunProbe();
            // v5.90：窗口事件钩子启动即常驻；v5.91：启动时先把任务栏按钮矩形预热好，首次悬停也能立即拦截预览
            StartHideHook();
            try
            {
                IntPtr bootTray = FindWindow("Shell_TrayWnd", null);
                if (bootTray != IntPtr.Zero) { GetWindowThreadProcessId(bootTray, out trayPid); RefreshRectForRoot(bootTray, true); }
            }
            catch { }

            lastStdinTick = Environment.TickCount;
            Thread stdinThread = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.ReadLine()) != null)
                    {
                        string t = line.Trim();
                        lastStdinTick = Environment.TickCount;
                        if (t == "quit") break;
                        if (t.IndexOf("\"suppress\":false", StringComparison.Ordinal) >= 0 || t.IndexOf("\"suppress\":0", StringComparison.Ordinal) >= 0) suppressPreview = false;
                        else if (t.IndexOf("\"suppress\":true", StringComparison.Ordinal) >= 0 || t.IndexOf("\"suppress\":1", StringComparison.Ordinal) >= 0) suppressPreview = true;
                    }
                }
                catch { }
                try { StopHideHook(); UncloakAll(); } catch { }
                Environment.Exit(0);
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();

            try { Console.Out.WriteLine("{\"ev\":\"ready\"}"); Console.Out.Flush(); } catch { }

            lastShellHwnd = FindWindow("Shell_TrayWnd", null);
            while (true)
            {
                // 主进程心跳租约：超过 6 秒没有任何 stdin 心跳/指令，判定宿主已退出或崩溃，清理钩子后退出，不留孤儿进程
                if (unchecked((long)Environment.TickCount - lastStdinTick) > 6000)
                {
                    try { StopHideHook(); UncloakAll(); } catch { }
                    return 0;
                }
                bool over = false;
                bool onTaskbarNow = false;
                try
                {
                    PumpMessages();
                    // 检测 explorer.exe 重启：任务栏根 HWND 变化时递增 shellGen，清空旧矩形缓存防止拿旧坐标误判
                    IntPtr curShellHwnd = FindWindow("Shell_TrayWnd", null);
                    if (curShellHwnd != lastShellHwnd)
                    {
                        shellGen++;
                        lastShellHwnd = curShellHwnd;
                        btnEl = null;
                        btnRoot = IntPtr.Zero;
                        hasRect = false;
                        rectTrusted = false;
                        trayPid = 0;
                        wrPidChecked = false;
                        xamlPreexisting.Clear();
                    }
                    if (trayPid == 0)
                    {
                        IntPtr tb = FindWindow("Shell_TrayWnd", null);
                        if (tb != IntPtr.Zero) GetWindowThreadProcessId(tb, out trayPid);
                    }
                    POINT p;
                    if (GetCursorPos(out p))
                    {
                        nowTick32 = Environment.TickCount;
                        bool lDown = (GetAsyncKeyState(0x01) & 0x8000) != 0;
                        bool rDown = (GetAsyncKeyState(0x02) & 0x8000) != 0;
                        if ((lDown && !prevLButtonDown) || (rDown && !prevRButtonDown))
                        {
                            if (IsPointOnTaskbar(p)) lastTaskbarClickTick = nowTick32;
                        }
                        prevLButtonDown = lDown;
                        prevRButtonDown = rDown;
                        // v6.3：光标未移动时 120ms 内复用 WindowFromPoint 结果；移动时即时重算，命中精度不变
                        bool moved = (p.X != lastCursorX || p.Y != lastCursorY);
                        if (moved || lastCursorProbeTick == 0 || unchecked(nowTick32 - lastCursorProbeTick) > 120 || unchecked(nowTick32 - lastCursorProbeTick) < 0)
                        {
                            lastCursorX = p.X;
                            lastCursorY = p.Y;
                            lastCursorProbeTick = nowTick32;
                            cachedOnTaskbar = IsPointOnTaskbar(p);
                        }
                        bool onTaskbar = cachedOnTaskbar;
                        onTaskbarNow = onTaskbar;
                        // v5.86：悬停期间绝不再跨进程调用 UI Automation（读取 BoundingRectangle 可能阻塞数十毫秒，
                        // 会堵住窗口显示事件钩子的消息泵，让系统预览浮出层闪现一帧）。只要光标还在缓存矩形内就直接判定悬停。
                        long sinceFind = unchecked((long)nowTick32 - lastFindTick);
                        bool hasButton = btnEl != null || winRustFallback;
                        if (hasRect && rectTrusted && PointInButton(p) && hasButton && sinceFind >= 0 && sinceFind <= 20000 && onTaskbar)
                        {
                            over = true;
                            nowTick = Environment.TickCount;
                        }
                        else
                        {
                            bool ok = onTaskbar && RefreshRect(false);
                            if (ok)
                            {
                                over = PointInButton(p);
                                if (!over && wasOver)
                                {
                                    // 自动隐藏任务栏滑动时缓存的按钮矩形会滞后：光标仍在任务栏上就强制刷新一次再判断
                                    try
                                    {
                                        if (IsPointOnTaskbar(p))
                                        {
                                            RefreshRect(true);
                                            over = PointInButton(p);
                                        }
                                    }
                                    catch { }
                                }
                            }
                            else
                            {
                                // 光标不在任务栏上：保留上一次的矩形供主程序判断位置，但悬停状态必须是 false
                                over = false;
                            }
                        }
                        // v6.5.2：光标仍停留在按钮矩形（含 6px 容差）内时，不因 WindowFromPoint 被系统预览/浮层遮挡而判离开；
                        // 离开按钮后再给 180ms 消抖，杜绝 over false→true 抖动把已弹出的迷你面板停驻再重弹（被预览“顶开”）
                        if (!over && wasOver)
                        {
                            long nowMs = Environment.TickCount;
                            bool stillInsideBtn = hasRect && rectTrusted && PointInButton(p, 6) && (btnEl != null || winRustFallback) && sinceFind >= 0 && sinceFind <= 20000;
                            if (stillInsideBtn)
                            {
                                over = true;
                                overLeaveSince = 0;
                            }
                            else
                            {
                                if (overLeaveSince == 0) overLeaveSince = nowMs;
                                if (unchecked(nowMs - overLeaveSince) < 180) over = true;
                            }
                        }
                        else if (over)
                        {
                            overLeaveSince = 0;
                        }
                        // 预热放在 over 判定之后：悬停期间 allowUia=false，绝不跨进程读 UIA
                        PreloadRect(onTaskbar && !over, onTaskbar && !over);
                        if (over)
                        {
                            // 悬停刚开始：记下此刻已存在的 XAML 浮出层（例如先打开的右键菜单），只隐藏之后新冒出来的预览层
                            if (!wasOver)
                            {
                                // 只有刚刚在任务栏上点过鼠标（例如先打开了右键菜单或系统托盘浮出层）才豁免已存在的浮出层；
                                // 否则清空豁免表，避免复用的 XAML 宿主窗口把悬停预览也一并放行。
                                bool keepExisting = unchecked(nowTick32 - lastTaskbarClickTick) < 7000 && unchecked(nowTick32 - lastTaskbarClickTick) >= 0;
                                // v6.9.96：无论是否刚点击，都记录悬停开始前已存在的 XAML 浮层（如邻近图标已弹出的预览），绝不隐藏它们
                                SnapshotXamlFlyouts();
                                lastScan = 0;
                                lastProbeScan = 0;
                            }
                            StartHideHook();
                            // 钩子负责 0ms 即时隐藏；轮询兜底收紧：点探测 35ms、全量 EnumWindows 45ms，压缩预览重显的可见缝隙
                            long scanNow = Environment.TickCount;
                            if (lastProbeScan == 0 || scanNow - lastProbeScan >= 35 || scanNow - lastProbeScan < 0)
                            {
                                lastProbeScan = scanNow;
                                HidePreviewAtProbes();
                            }
                            if (lastScan == 0 || scanNow - lastScan >= (winRustFallback ? 160 : 45) || scanNow - lastScan < 0)
                            {
                                lastScan = scanNow;
                                HideThumbnailPreviews();
                            }
                        }
                    }
                    if (!over)
                    {
                        if (wasOver)
                        {
                            xamlPreexisting.Clear();
                            leftOverAt = Environment.TickCount;
                        }
                    }
                    else
                    {
                        leftOverAt = 0;
                    }
                    // v6.6.1：无论是否悬停都维护 cloak 集合（窗口被系统收起后立即解除隐身）
                    MaintainCloak();
                    wasOver = over;
                    long now = Environment.TickCount;
                    if (first || over != lastOver || now - lastEmit > 3000)
                    {
                        first = false;
                        lastOver = over;
                        lastEmit = now;
                        msgGen++;
                        EmitState(over);
                    }
                }
                catch { }
                // v6.3：自适应消息泵超时——光标不在任务栏时 40ms 低频轮询；一旦有任何窗口 CREATE/SHOW 事件，
                // MsgWaitForMultipleObjects(QS_ALLINPUT) 仍会被即时消息唤醒，常驻钩子 0ms 拦截完全不受影响。
                WaitAndPump(over ? 8 : (onTaskbarNow ? 16 : 40));
            }
        }
    }
}