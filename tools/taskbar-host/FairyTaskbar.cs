// Fairy Music v5.82：任务栏按钮悬停辅助程序
// 作用：
//   1. 通过 UI Automation 找到 Fairy Music 在任务栏上的按钮位置（支持 Win10 传统任务栏与 Win11 XAML 任务栏）；
//   2. 轮询鼠标是否悬停在该按钮上（用 WindowFromPoint 校验，全屏游戏/窗口遮挡任务栏时不会误判）；
//   3. 悬停期间隐藏 Windows 自带的 TaskListThumbnailWnd 缩略图预览窗口，让主程序弹出的迷你控制组件取而代之。
// 进程只通过 stdout 输出单行 JSON 事件，stdin 收到 quit 或关闭时退出。
using System;
using System.Globalization;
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

        delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")]
        static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")]
        static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")]
        static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")]
        static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")]
        static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string cls, string title);

        const int SW_HIDE = 0;
        static string aumid = "com.sona.music";
        static string appName = "Fairy Music";
        static bool probe = false;

        static AutomationElement btnEl = null;
        static IntPtr btnRoot = IntPtr.Zero;
        static long lastFindTick = 0;
        static long nowTick = 0;
        static bool hasRect = false;
        static RECT rect;
        static bool lastOver = false;
        static bool first = true;
        static long lastEmit = 0;
        static int hidTotal = 0;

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
            IntPtr found = IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (ClassOf(h) == "Shell_SecondaryTrayWnd" && RectHasPoint(h, p)) { found = h; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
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

        static bool RefreshRect(bool forceFind)
        {
            long now = Environment.TickCount;
            POINT p;
            GetCursorPos(out p);
            // 只有光标真的落在任务栏窗口上时才去问 UI Automation，平时几乎零开销
            IntPtr at = WindowFromPoint(p);
            if (!IsTaskbarAt(at))
            {
                nowTick = now;
                return false;
            }
            IntPtr root = FindTaskbarUnderCursor(p);
            if (root == IntPtr.Zero) { nowTick = now; return false; }
            if (forceFind || btnEl == null || btnRoot != root || lastFindTick == 0 || now - lastFindTick > 4000)
            {
                btnRoot = root;
                btnEl = FindButton(root);
                lastFindTick = now;
            }
            nowTick = now;
            if (btnEl == null) return false;
            try
            {
                System.Windows.Rect r = btnEl.Current.BoundingRectangle;
                if (r.IsEmpty || r.Width < 2 || r.Height < 2)
                {
                    btnEl = null;
                    lastFindTick = 0;
                    return false;
                }
                rect.L = (int)Math.Round(r.X);
                rect.T = (int)Math.Round(r.Y);
                rect.R = (int)Math.Round(r.X + r.Width);
                rect.B = (int)Math.Round(r.Y + r.Height);
                hasRect = true;
                return true;
            }
            catch
            {
                // 任务栏重建 / 按钮暂时消失（例如主窗口隐藏到托盘）
                btnEl = null;
                lastFindTick = 0;
                return false;
            }
        }

        static bool PointInButton(POINT p)
        {
            if (!hasRect) return false;
            return p.X >= rect.L - 1 && p.X <= rect.R + 1 && p.Y >= rect.T - 2 && p.Y <= rect.B + 2;
        }

        static void HideThumbnailPreviews()
        {
            try
            {
                EnumWindows(delegate(IntPtr h, IntPtr l)
                {
                    if (!IsWindowVisible(h)) return true;
                    string c = ClassOf(h);
                    if (c == "TaskListThumbnailWnd" || c == "TaskListThumbnailWndEx")
                    {
                        RECT r;
                        if (GetWindowRect(h, out r))
                        {
                            ShowWindow(h, SW_HIDE);
                            hidTotal++;
                        }
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch { }
        }

        static string JsonEsc(string s)
        {
            if (s == null) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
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
                ",\"hidden\":" + hidTotal.ToString(CultureInfo.InvariantCulture) + "}";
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
                else if (args[i] == "--probe") probe = true;
            }
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
            if (probe) return RunProbe();

            Thread stdinThread = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.ReadLine()) != null)
                    {
                        if (line.Trim() == "quit") break;
                    }
                }
                catch { }
                Environment.Exit(0);
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();

            try { Console.Out.WriteLine("{\"ev\":\"ready\"}"); Console.Out.Flush(); } catch { }

            while (true)
            {
                try
                {
                    POINT p;
                    bool over = false;
                    if (GetCursorPos(out p))
                    {
                        bool ok = RefreshRect(false);
                        if (ok)
                        {
                            over = PointInButton(p);
                            if (over) HideThumbnailPreviews();
                        }
                        else
                        {
                            // 光标不在任务栏上：保留上一次的矩形供主程序判断位置，但悬停状态必须是 false
                            over = false;
                        }
                    }
                    long now = Environment.TickCount;
                    if (first || over != lastOver || now - lastEmit > 1100)
                    {
                        first = false;
                        lastOver = over;
                        lastEmit = now;
                        EmitState(over);
                    }
                }
                catch { }
                Thread.Sleep(55);
            }
        }
    }
}