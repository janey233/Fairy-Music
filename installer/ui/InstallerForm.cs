// Fairy Music 独立安装器界面（C# 5 / .NET Framework 4.8 WinForms）
// 外层负责精美的自定义安装界面与静默更新兼容，内嵌 Inno Setup 静默负载完成实际安装。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace FairyMusicSetup
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = false;
            for (int i = 0; i < args.Length; i++)
            {
                string a = (args[i] ?? "").ToLowerInvariant();
                if (a == "/verysilent" || a == "/silent" || a == "-verysilent" || a == "-silent") { silent = true; break; }
            }
            if (silent) return RunSilentForward();

            try
            {
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new InstallerForm());
                return 0;
            }
            catch (Exception ex)
            {
                MessageBox.Show("Fairy Music 安装器无法启动：\n" + ex.Message, "Fairy Music", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        // 静默模式（一键更新等）：解出内嵌负载并原样转发全部参数，等待结束后清理。
        private static int RunSilentForward()
        {
            string payload = null;
            try
            {
                payload = ExtractPayload();
                string rawArgs = RawArguments(Environment.CommandLine);
                ProcessStartInfo psi = new ProcessStartInfo(payload, rawArgs);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WorkingDirectory = Path.GetTempPath();
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit();
                    return p.ExitCode;
                }
            }
            catch (Exception ex)
            {
                try { MessageBox.Show("Fairy Music 静默更新失败：\n" + ex.Message, "Fairy Music", MessageBoxButtons.OK, MessageBoxIcon.Error); } catch { }
                return 1;
            }
            finally
            {
                if (payload != null) TryDelete(payload);
                TryDeleteDir(Path.Combine(Path.GetTempPath(), "FairyMusicSetup"), true);
            }
        }

        private static string RawArguments(string commandLine)
        {
            if (string.IsNullOrEmpty(commandLine)) return "";
            string s = commandLine.TrimStart();
            if (s.StartsWith("\""))
            {
                int end = s.IndexOf('"', 1);
                if (end > 0) return s.Substring(end + 1).TrimStart();
            }
            int sp = s.IndexOf(' ');
            return sp > 0 ? s.Substring(sp + 1).TrimStart() : "";
        }

        internal static string ExtractPayload()
        {
            string dir = Path.Combine(Path.GetTempPath(), "FairyMusicSetup");
            Directory.CreateDirectory(dir);
            string path = Path.Combine(dir, "payload-" + Guid.NewGuid().ToString("N") + ".exe");
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.exe"))
            {
                if (s == null) throw new InvalidOperationException("缺少内嵌安装负载");
                using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    s.CopyTo(fs);
                }
            }
            return path;
        }

        internal static void TryDelete(string path)
        {
            if (string.IsNullOrEmpty(path)) return;
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        internal static void TryDeleteDir(string dir, bool onlyIfEmpty)
        {
            try
            {
                if (!Directory.Exists(dir)) return;
                if (onlyIfEmpty)
                {
                    if (Directory.GetFiles(dir).Length == 0 && Directory.GetDirectories(dir).Length == 0)
                        Directory.Delete(dir);
                }
                else Directory.Delete(dir, true);
            }
            catch { }
        }
    }

    internal sealed class DriveItem
    {
        public string Root;
        public string Letter;
        public long Free;
        public long Total;
        public bool IsSystem;
    }

    internal sealed class InstallerForm : Form
    {
        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HT_CAPTION = 0x2;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_ROUND = 2;

        // 逻辑画布 980 x 620，按屏幕 DPI 缩放
        private const float LW = 980f, LH = 620f, LEFT_W = 320f;
        private float S = 1f;
        private float CX = 366f; // 右侧内容左边界
        private const float CW = 568f;

        private readonly float pt = 0.75f; // 点→逻辑像素
        private float T = 0f;              // 全局动画时间（秒）
        private readonly System.Windows.Forms.Timer animTimer;
        private DateTime lastTick = DateTime.UtcNow;

        private Image art;
        private FontFamily uiFamily;
        private FontFamily symFamily;
        private readonly Dictionary<string, Font> fontCache = new Dictionary<string, Font>();
        private readonly Dictionary<string, RectangleF> hits = new Dictionary<string, RectangleF>();
        private string hoverId = null;

        private int page = 0;          // 0 欢迎 1 选项 2 进度 3 完成
        private float pageAnim = 1f;
        private float doneAnim = 0f;
        private bool doneAnimStarted = false;

        private List<DriveItem> drives = new List<DriveItem>();
        private string installDir = "";
        private string targetInstallDir = "";
        private TextBox dirBox;
        private bool dirBoxFocused = false;
        private bool desktopChecked = true;
        private bool launchChecked = true;
        private string optionError = null;
        private bool wasExisting = false;

        // 安装状态
        private bool installing = false;
        private bool processStarted = false;
        private bool measuring = false;
        private int lastMeasureTick = 0;
        private long dirBytes = 0;
        private float prog = 0.02f;
        private float progTarget = 0.02f;
        private string tempPayload = null;
        private string logPath = null;
        private string installError = null;

        public InstallerForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = true;
            KeyPreview = true;
            Text = "Fairy Music " + BuildInfo.AppVersion + " 安装";
            BackColor = Color.FromArgb(14, 18, 25);
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);

            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream st = asm.GetManifestResourceStream("wizard-large.png"))
                {
                    if (st != null) art = Image.FromStream(st);
                }
                using (Stream ic = asm.GetManifestResourceStream("app.ico"))
                {
                    if (ic != null) Icon = new Icon(ic);
                }
            }
            catch { }

            uiFamily = SafeFamily("Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI");
            symFamily = SafeFamily("Segoe UI Symbol", "Segoe UI", "Microsoft YaHei UI");

            using (Graphics g = CreateGraphics()) S = Math.Max(1f, g.DpiX / 96f);
            ClientSize = new Size((int)Math.Round(LW * S), (int)Math.Round(LH * S));

            dirBox = new TextBox();
            dirBox.BorderStyle = BorderStyle.None;
            dirBox.BackColor = Color.FromArgb(15, 19, 27);
            dirBox.ForeColor = Color.FromArgb(242, 246, 252);
            dirBox.Font = new Font(uiFamily, 13.5f * S, FontStyle.Regular, GraphicsUnit.Pixel);
            dirBox.Visible = false;
            dirBox.TextChanged += delegate { installDir = (dirBox.Text ?? "").Trim(); optionError = null; Invalidate(); };
            dirBox.Enter += delegate { dirBoxFocused = true; Invalidate(); };
            dirBox.Leave += delegate { dirBoxFocused = false; Invalidate(); };
            dirBox.KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    string msg;
                    if (ValidateDir(out msg)) StartInstall();
                }
            };
            Controls.Add(dirBox);

            LoadDrives();
            PrefillInstallDir();

            animTimer = new System.Windows.Forms.Timer();
            animTimer.Interval = 33;
            animTimer.Tick += delegate { OnAnimTick(); };
            animTimer.Start();
            UpdateHover(null);
        }

        private static FontFamily SafeFamily(params string[] names)
        {
            for (int i = 0; i < names.Length; i++)
            {
                try { return new FontFamily(names[i]); } catch { }
            }
            return FontFamily.GenericSansSerif;
        }

        private Font F(float px, bool bold, bool symbol)
        {
            string key = (symbol ? "s" : "u") + px.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + (bold ? "b" : "r");
            Font f;
            if (fontCache.TryGetValue(key, out f)) return f;
            f = new Font(symbol ? symFamily : uiFamily, px, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
            fontCache[key] = f;
            return f;
        }

        private void LoadDrives()
        {
            drives.Clear();
            string sysRoot = "";
            try { sysRoot = Path.GetPathRoot(Environment.SystemDirectory) ?? ""; } catch { }
            try
            {
                foreach (DriveInfo d in DriveInfo.GetDrives())
                {
                    try
                    {
                        if (!d.IsReady) continue;
                        if (d.DriveType != DriveType.Fixed) continue;
                        DriveItem it = new DriveItem();
                        it.Root = d.RootDirectory.FullName;
                        it.Letter = it.Root.Substring(0, 1).ToUpperInvariant();
                        it.Free = d.AvailableFreeSpace;
                        it.Total = d.TotalSize;
                        it.IsSystem = string.Equals(it.Root, sysRoot, StringComparison.OrdinalIgnoreCase);
                        drives.Add(it);
                    }
                    catch { }
                }
            }
            catch { }
        }

        private void PrefillInstallDir()
        {
            string existing = null;
            try
            {
                using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C1F3B5E-8D2A-4E77-9B41-2F0D7C9A4E13}_is1"))
                {
                    if (k != null)
                    {
                        object v = k.GetValue("InstallLocation");
                        if (v != null) existing = v.ToString();
                    }
                }
            }
            catch { }
            if (!string.IsNullOrEmpty(existing) && existing.IndexOf(':') > 0)
            {
                installDir = existing.TrimEnd('\\');
            }
            else
            {
                DriveItem pick = null;
                for (int i = 0; i < drives.Count; i++) if (drives[i].Letter == "D") pick = drives[i];
                if (pick == null)
                {
                    for (int i = 0; i < drives.Count; i++)
                    {
                        if (!drives[i].IsSystem && (pick == null || drives[i].Free > pick.Free)) pick = drives[i];
                    }
                }
                if (pick != null)
                {
                    installDir = pick.Root.TrimEnd('\\') + "\\Fairy Music";
                }
                else
                {
                    installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Fairy Music");
                }
            }
            dirBox.Text = installDir;
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            try
            {
                Rectangle wa = Screen.FromHandle(Handle).WorkingArea;
                int px = wa.X + Math.Max(0, (wa.Width - Width) / 2);
                int py = wa.Y + Math.Max(0, (wa.Height - Height) / 2);
                Location = new Point(px, py);
            }
            catch { }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            UpdateRegion();
            try
            {
                int pref = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
            }
            catch { }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            UpdateRegion();
        }

        private void UpdateRegion()
        {
            if (Width <= 0 || Height <= 0) return;
            using (GraphicsPath gp = RRect(new RectangleF(0, 0, Width, Height), 22f * S))
            {
                Region old = Region;
                Region = new Region(gp);
                if (old != null) old.Dispose();
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            try { if (animTimer != null) animTimer.Stop(); } catch { }
            base.OnFormClosed(e);
        }

        private void OnAnimTick()
        {
            DateTime now = DateTime.UtcNow;
            float dt = (float)Math.Min(0.08, (now - lastTick).TotalSeconds);
            lastTick = now;
            T += dt;
            bool needPaint = false;

            if (pageAnim < 1f)
            {
                pageAnim = Math.Min(1f, pageAnim + dt / 0.26f);
                needPaint = true;
            }
            if (page == 3 && doneAnim < 1f)
            {
                doneAnim = Math.Min(1f, doneAnim + dt / 0.95f);
                needPaint = true;
            }
            if (page == 2)
            {
                needPaint = true;
                if (installing)
                {
                    if (processStarted)
                    {
                        if (!measuring && Environment.TickCount - lastMeasureTick > 360)
                        {
                            measuring = true;
                            lastMeasureTick = Environment.TickCount;
                            string dir = targetInstallDir;
                            ThreadPool.QueueUserWorkItem(delegate
                            {
                                long b = MeasureDir(dir);
                                Interlocked.Exchange(ref dirBytes, b);
                                measuring = false;
                            });
                        }
                        long db = Interlocked.Read(ref dirBytes);
                        double ratio = db / (double)Math.Max(1L, BuildInfo.InstalledBytes);
                        float next = 0.045f + 0.885f * (float)Math.Min(1.0, ratio);
                        next = Math.Min(0.93f, Math.Max(progTarget, next));
                        progTarget = next;
                    }
                    float delta = (progTarget - prog) * Math.Min(1f, dt * 9f);
                    if (delta < 0.0005f && progTarget > prog) delta = 0.0005f;
                    prog = Math.Min(progTarget, prog + delta);
                }
            }
            if (needPaint) Invalidate();
        }

        private static long MeasureDir(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return 0;
            long sum = 0;
            try
            {
                if (!Directory.Exists(dir)) return 0;
                foreach (string f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try
                    {
                        FileInfo fi = new FileInfo(f);
                        sum += fi.Length;
                    }
                    catch { }
                }
            }
            catch { }
            return sum;
        }

        // ------------------------------------------------------------------ 输入与交互
        private PointF Logical(MouseEventArgs e)
        {
            return new PointF(e.X / S, e.Y / S);
        }

        private string HitTest(PointF p)
        {
            string found = null;
            foreach (KeyValuePair<string, RectangleF> kv in hits)
            {
                if (kv.Value.Contains(p)) found = kv.Key;
            }
            return found;
        }

        private void UpdateHover(PointF? p)
        {
            string h = null;
            if (p.HasValue) h = HitTest(p.Value);
            if (h != hoverId)
            {
                hoverId = h;
                Cursor = h != null ? Cursors.Hand : Cursors.Default;
                Invalidate();
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            UpdateHover(Logical(e));
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            UpdateHover(null);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            PointF p = Logical(e);
            if (HitTest(p) != null) return;
            if (dirBox.Bounds.Contains(e.Location)) return;
            if (installing) return;
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, HT_CAPTION, 0);
        }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button != MouseButtons.Left) return;
            PointF p = Logical(e);
            string id = HitTest(p);
            if (id != null) DoAction(id);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (installing) return;
            if (e.KeyCode == Keys.Escape)
            {
                if (page == 1) GoPage(0);
                else Close();
            }
            else if (e.KeyCode == Keys.Enter)
            {
                if (page == 0) StartInstall();
                else if (page == 1) { string msg; if (ValidateDir(out msg)) StartInstall(); }
                else if (page == 3) DoAction("done");
                else if (page == 2 && installError != null) DoAction("retry");
            }
        }

        private void GoPage(int p)
        {
            page = p;
            pageAnim = 0f;
            optionError = null;
            dirBox.Visible = (page == 1);
            if (page == 1)
            {
                dirBox.Text = installDir;
                LayoutDirBox();
            }
            Invalidate();
        }

        private void LayoutDirBox()
        {
            int shift = DriveShift();
            float pathY = 324f + shift;
            float x = CX + 14f, y = pathY + 11f, w = CW - 14f - 96f, h = 24f;
            dirBox.SetBounds((int)Math.Round(x * S), (int)Math.Round(y * S), (int)Math.Round(w * S), (int)Math.Round(h * S));
        }

        private void DoAction(string id)
        {
            if (installing) return;
            if (id == "close") { Close(); return; }
            if (id == "installNow") { string msg; if (ValidateDir(out msg)) StartInstall(); else { GoPage(1); optionError = msg; Invalidate(); } return; }
            if (id == "customize") { GoPage(1); return; }
            if (id == "back") { GoPage(0); return; }
            if (id == "install") { string msg; if (ValidateDir(out msg)) StartInstall(); else { optionError = msg; Invalidate(); } return; }
            if (id == "focusDir") { dirBox.Focus(); return; }
            if (id == "browse") { DoBrowse(); return; }
            if (id == "chkDesktop") { desktopChecked = !desktopChecked; Invalidate(); return; }
            if (id == "chkLaunch") { launchChecked = !launchChecked; Invalidate(); return; }
            if (id == "openDir") { OpenInstallDir(); return; }
            if (id == "done") { LaunchIfNeeded(); Close(); return; }
            if (id == "retry") { installError = null; prog = 0.02f; progTarget = 0.02f; GoPage(1); return; }
            if (id.StartsWith("drive:"))
            {
                string root = id.Substring(6);
                installDir = root.TrimEnd('\\') + "\\Fairy Music";
                dirBox.Text = installDir;
                optionError = null;
                Invalidate();
                return;
            }
        }

        private void DoBrowse()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择 Fairy Music 的安装文件夹";
                dlg.ShowNewFolderButton = true;
                string cur = installDir;
                try { if (Directory.Exists(cur)) dlg.SelectedPath = cur; else { string p = Path.GetDirectoryName(cur); if (!string.IsNullOrEmpty(p) && Directory.Exists(p)) dlg.SelectedPath = p; } } catch { }
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dlg.SelectedPath))
                {
                    installDir = dlg.SelectedPath;
                    dirBox.Text = installDir;
                    optionError = null;
                    Invalidate();
                }
            }
        }

        private int DriveShift()
        {
            int n = drives.Count;
            if (n <= 0) return 0;
            int rows = (n + 2) / 3;
            return rows > 1 ? 60 : 0;
        }

        private bool ValidateDir(out string message)
        {
            message = null;
            string raw = (installDir ?? "").Trim().Trim('"');
            if (raw.Length == 0) { message = "请输入安装文件夹。"; return false; }
            string norm;
            try { norm = Path.GetFullPath(raw); }
            catch { message = "安装文件夹路径格式不正确。"; return false; }
            string root = null;
            try { root = Path.GetPathRoot(norm); } catch { }
            if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) { message = "目标磁盘不存在，请重新选择硬盘。"; return false; }
            if (norm.TrimEnd('\\').Length <= root.TrimEnd('\\').Length) { message = "请指定一个安装文件夹，不能直接使用磁盘根目录。"; return false; }
            string low = norm.ToLowerInvariant();
            if (low.StartsWith("c:\\windows") || low.StartsWith("c:\\program files") || low.StartsWith("c:\\program files (x86)"))
            {
                message = "请不要安装到系统目录，推荐使用 D:\\Fairy Music 或用户目录。";
                return false;
            }
            try { if (File.Exists(norm)) { message = "目标位置是一个文件，请更换文件夹。"; return false; } } catch { }
            try
            {
                DriveInfo di = new DriveInfo(root);
                if (di.AvailableFreeSpace < 629145600L) { message = "所选磁盘剩余空间不足 600 MB，请清理空间或更换硬盘。"; return false; }
            }
            catch { }
            string probe = root;
            while (!string.IsNullOrEmpty(probe) && !Directory.Exists(probe))
            {
                string parent = Path.GetDirectoryName(probe.TrimEnd('\\'));
                if (string.IsNullOrEmpty(parent) || parent == probe) break;
                probe = parent;
            }
            if (!string.IsNullOrEmpty(probe) && probe != root)
            {
                try
                {
                    DriveInfo di = new DriveInfo(probe);
                    if (di.AvailableFreeSpace < 629145600L) { message = "所选位置所在磁盘剩余空间不足 600 MB。"; return false; }
                }
                catch { }
            }
            installDir = norm;
            return true;
        }

        private void StartInstall()
        {
            string msg;
            if (!ValidateDir(out msg))
            {
                optionError = msg;
                GoPage(1);
                optionError = msg;
                Invalidate();
                return;
            }
            targetInstallDir = Path.GetFullPath(installDir.Trim().Trim('"'));
            try
            {
                Directory.CreateDirectory(targetInstallDir);
                string probe = Path.Combine(targetInstallDir, ".fairy-write-test-" + Process.GetCurrentProcess().Id);
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
            }
            catch (Exception ex)
            {
                optionError = "无法写入该文件夹：" + ex.Message;
                GoPage(1);
                optionError = "无法写入该文件夹，请更换位置或检查写入权限。";
                Invalidate();
                return;
            }
            wasExisting = File.Exists(Path.Combine(targetInstallDir, "unins000.exe")) || Directory.Exists(Path.Combine(targetInstallDir, "runtime"));

            installing = true;
            processStarted = false;
            measuring = false;
            Interlocked.Exchange(ref dirBytes, 0);
            prog = 0.02f;
            progTarget = 0.02f;
            installError = null;
            dirBox.Visible = false;
            GoPage(2);

            string logDir = Path.Combine(Path.GetTempPath(), "FairyMusicSetup");
            try { Directory.CreateDirectory(logDir); } catch { }
            logPath = Path.Combine(logDir, "install-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
            string dirArg = targetInstallDir.TrimEnd('\\');
            string extra = desktopChecked ? " /TASKS=\"desktopicon\"" : "";
            string args = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /FORCECLOSEAPPLICATIONS /SP- /DIR=\"" + dirArg + "\"" + extra + " /LOG=\"" + logPath + "\"";

            Thread t = new Thread(delegate()
            {
                string payload = null;
                try
                {
                    payload = Program.ExtractPayload();
                    tempPayload = payload;
                    ProcessStartInfo psi = new ProcessStartInfo(payload, args);
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WorkingDirectory = Path.GetTempPath();
                    using (Process p = Process.Start(psi))
                    {
                        processStarted = true;
                        p.WaitForExit();
                        int code = p.ExitCode;
                        BeginInvokeSafe(delegate { OnInstallExited(code, null); });
                    }
                }
                catch (Exception ex)
                {
                    BeginInvokeSafe(delegate { OnInstallExited(-1, ex.Message); });
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void BeginInvokeSafe(Action a)
        {
            try
            {
                if (IsDisposed || !IsHandleCreated) return;
                BeginInvoke(a);
            }
            catch { }
        }

        private void OnInstallExited(int code, string exMessage)
        {
            installing = false;
            processStarted = false;
            measuring = false;
            if (code == 0)
            {
                Program.TryDelete(tempPayload);
                Program.TryDelete(logPath);
                tempPayload = null; logPath = null;
                doneAnim = 0f;
                GoPage(3);
            }
            else
            {
                string detail = exMessage;
                if (string.IsNullOrEmpty(detail)) detail = "安装程序返回错误代码 " + code + "。";
                string tail = ReadLogTail(logPath);
                if (!string.IsNullOrEmpty(tail)) detail += "\n" + tail;
                installError = detail;
                Program.TryDelete(tempPayload);
                tempPayload = null;
                Invalidate();
            }
        }

        private static string ReadLogTail(string path)
        {
            try
            {
                if (string.IsNullOrEmpty(path) || !File.Exists(path)) return "";
                string[] lines = File.ReadAllLines(path, Encoding.Default);
                List<string> keep = new List<string>();
                for (int i = lines.Length - 1; i >= 0 && keep.Count < 4; i--)
                {
                    string l = (lines[i] ?? "").Trim();
                    if (l.Length > 0) keep.Insert(0, l);
                }
                return string.Join("\n", keep.ToArray());
            }
            catch { return ""; }
        }

        private void OpenInstallDir()
        {
            try
            {
                string dir = targetInstallDir;
                if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                    Process.Start("explorer.exe", "\"" + dir + "\"");
            }
            catch { }
        }

        private void LaunchIfNeeded()
        {
            if (!launchChecked) return;
            try
            {
                string exe = Path.Combine(targetInstallDir, "runtime", "Fairy Music.exe");
                if (File.Exists(exe))
                {
                    ProcessStartInfo psi = new ProcessStartInfo(exe);
                    psi.WorkingDirectory = Path.GetDirectoryName(exe);
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                }
            }
            catch { }
        }

        // ------------------------------------------------------------------ 绘制工具
        private static GraphicsPath RRect(RectangleF r, float rad)
        {
            GraphicsPath p = new GraphicsPath();
            if (r.Width <= 0 || r.Height <= 0) { p.AddRectangle(r); return p; }
            float d = Math.Min(rad * 2f, Math.Min(r.Width, r.Height));
            if (d <= 0.5f) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        private void FillRound(Graphics g, Color c, RectangleF r, float rad)
        {
            using (GraphicsPath p = RRect(r, rad))
            using (SolidBrush b = new SolidBrush(c)) g.FillPath(b, p);
        }

        private void StrokeRound(Graphics g, Color c, RectangleF r, float rad, float width)
        {
            using (GraphicsPath p = RRect(r, rad))
            using (Pen pen = new Pen(c, width)) g.DrawPath(pen, p);
        }

        private void FillRoundGrad(Graphics g, RectangleF r, float rad, Color c1, Color c2, float angle)
        {
            using (GraphicsPath p = RRect(r, rad))
            using (LinearGradientBrush b = new LinearGradientBrush(r, c1, c2, angle)) g.FillPath(b, p);
        }

        private static Color A(int rgb, int alpha) { return Color.FromArgb(alpha, (rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255); }
        private static Color Mix(Color a, Color b, float t)
        {
            return Color.FromArgb((int)(a.A + (b.A - a.A) * t), (int)(a.R + (b.R - a.R) * t), (int)(a.G + (b.G - a.G) * t), (int)(a.B + (b.B - a.B) * t));
        }

        private static readonly Color C_TEXT = Color.FromArgb(245, 247, 251);
        private static readonly Color C_TEXT2 = Color.FromArgb(154, 165, 184);
        private static readonly Color C_TEXT3 = Color.FromArgb(111, 124, 146);
        private static readonly Color C_CARD = Color.FromArgb(24, 30, 40);
        private static readonly Color C_CARD2 = Color.FromArgb(20, 25, 34);
        private static readonly Color C_BORDER = Color.FromArgb(42, 51, 66);
        private static readonly Color C_ACCENT = Color.FromArgb(255, 77, 109);
        private static readonly Color C_ACCENT2 = Color.FromArgb(255, 138, 91);
        private static readonly Color C_TEAL = Color.FromArgb(53, 208, 186);
        private static readonly Color C_BLUE = Color.FromArgb(91, 140, 255);
        private static readonly Color C_AMBER = Color.FromArgb(255, 180, 84);
        private static readonly Color C_GREEN = Color.FromArgb(66, 211, 146);

        private void DrawText(Graphics g, string text, Font f, Color color, float x, float y, float w, float h, StringAlignment ha, StringAlignment va)
        {
            using (SolidBrush b = new SolidBrush(color))
            using (StringFormat sf = new StringFormat())
            {
                sf.Alignment = ha;
                sf.LineAlignment = va;
                sf.Trimming = StringTrimming.EllipsisCharacter;
                sf.FormatFlags = StringFormatFlags.NoWrap;
                sf.FormatFlags |= StringFormatFlags.NoClip;
                g.DrawString(text ?? "", f, b, new RectangleF(x, y, w, h), sf);
            }
        }

        private void DrawWrap(Graphics g, string text, Font f, Color color, float x, float y, float w, float h)
        {
            using (SolidBrush b = new SolidBrush(color))
            using (StringFormat sf = new StringFormat())
            {
                sf.Trimming = StringTrimming.EllipsisWord;
                sf.FormatFlags = StringFormatFlags.LineLimit;
                g.DrawString(text ?? "", f, b, new RectangleF(x, y, w, h), sf);
            }
        }

        private void DrawChip(Graphics g, string text, float x, float y)
        {
            Font f = F(11.5f, true, false);
            SizeF sz = g.MeasureString(text, f, 1000, StringFormat.GenericTypographic);
            float w = (float)Math.Ceiling(sz.Width) + 28f, h = 26f;
            FillRound(g, A(0xFF4D6D, 34), new RectangleF(x, y, w, h), 13f);
            StrokeRound(g, A(0xFF4D6D, 92), new RectangleF(x, y, w, h), 13f, 1f);
            DrawText(g, text, f, Color.FromArgb(255, 150, 170), x, y, w, h, StringAlignment.Center, StringAlignment.Center);
        }

        private void DrawButton(Graphics g, string id, RectangleF r, string label, bool primary, bool disabled)
        {
            bool hov = !disabled && hoverId == id;
            if (!disabled) hits[id] = r;
            Color textColor;
            if (disabled)
            {
                FillRound(g, Color.FromArgb(32, 39, 52), r, 12f);
                StrokeRound(g, Color.FromArgb(44, 53, 68), r, 12f, 1f);
                textColor = Color.FromArgb(105, 118, 138);
            }
            else if (primary)
            {
                Color c1 = hov ? Color.FromArgb(255, 98, 126) : Color.FromArgb(255, 77, 109);
                Color c2 = hov ? Color.FromArgb(255, 154, 108) : Color.FromArgb(255, 138, 91);
                FillRound(g, Color.FromArgb(40, 255, 77, 109), new RectangleF(r.X, r.Y + 4f, r.Width, r.Height), 12f);
                FillRoundGrad(g, new RectangleF(r.X, r.Y - (hov ? 1f : 0f), r.Width, r.Height), 12f, c1, c2, 20f);
                StrokeRound(g, Color.FromArgb(60, 255, 220, 225), new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1f, r.Height - 1f), 12f, 1f);
                textColor = Color.White;
            }
            else
            {
                FillRound(g, Color.FromArgb(hov ? 30 : 16, 255, 255, 255), r, 12f);
                StrokeRound(g, Color.FromArgb(hov ? 46 : 28, 255, 255, 255), r, 12f, 1f);
                textColor = hov ? Color.White : Color.FromArgb(232, 237, 246);
            }
            DrawText(g, label, F(14f, true, false), textColor, r.X, r.Y, r.Width, r.Height, StringAlignment.Center, StringAlignment.Center);
        }

        private void DrawCheck(Graphics g, string id, float x, float y, bool value, string label, string desc)
        {
            RectangleF zone = new RectangleF(x - 6f, y - 5f, 400f, 42f);
            hits[id] = zone;
            bool hov = hoverId == id;
            RectangleF box = new RectangleF(x, y, 20f, 20f);
            if (value)
            {
                FillRoundGrad(g, box, 6f, C_ACCENT, Color.FromArgb(242, 104, 84), 25f);
                using (Pen pen = new Pen(Color.White, 2.2f))
                {
                    pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round; pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new PointF[] { new PointF(x + 4.6f, y + 10.4f), new PointF(x + 8.4f, y + 14.2f), new PointF(x + 15.6f, y + 6.2f) });
                }
            }
            else
            {
                FillRound(g, Color.FromArgb(hov ? 22 : 14, 255, 255, 255), box, 6f);
                StrokeRound(g, Color.FromArgb(hov ? 96 : 68, 255, 255, 255), box, 6f, 1.3f);
            }
            DrawText(g, label, F(13.5f, hov, false), hov ? Color.White : Color.FromArgb(232, 237, 246), x + 32f, y - 2f, 420f, 18f, StringAlignment.Near, StringAlignment.Center);
            DrawText(g, desc, F(11f, false, false), C_TEXT3, x + 32f, y + 15f, 430f, 16f, StringAlignment.Near, StringAlignment.Center);
        }

        // ------------------------------------------------------------------ 主绘制
        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            hits.Clear();
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.Clear(Color.FromArgb(14, 18, 25));
            g.ScaleTransform(S, S);
            g.SetClip(new RectangleF(-2f, -2f, LW + 4f, LH + 4f));

            DrawLeft(g);
            DrawRightBackdrop(g);
            DrawWindowButtons(g);

            float ease = EaseOut(pageAnim);
            GraphicsState state = g.Save();
            g.TranslateTransform(0f, (1f - ease) * 14f);
            if (page == 0) DrawWelcome(g);
            else if (page == 1) DrawOptions(g);
            else if (page == 2) DrawProgress(g);
            else DrawDone(g);
            g.Restore(state);
        }

        private static float EaseOut(float t)
        {
            float u = 1f - Math.Max(0f, Math.Min(1f, t));
            return 1f - u * u * u;
        }

        private void DrawLeft(Graphics g)
        {
            RectangleF full = new RectangleF(0f, 0f, LEFT_W, LH);
            using (SolidBrush b = new SolidBrush(Color.FromArgb(11, 16, 22))) g.FillRectangle(b, full);
            if (art != null)
            {
                float targetAspect = LEFT_W / LH;
                float sw = art.Width, sh = art.Height;
                float srcW = sw, srcH = sw / targetAspect;
                if (srcH > sh) { srcH = sh; srcW = sh * targetAspect; }
                RectangleF src = new RectangleF((sw - srcW) / 2f, (sh - srcH) / 2f, srcW, srcH);
                using (ImageAttributes ia = new ImageAttributes())
                {
                    ia.SetWrapMode(WrapMode.TileFlipXY);
                    g.DrawImage(art, new PointF[] { new PointF(0, 0), new PointF(LEFT_W, 0), new PointF(0, LH) }, src, GraphicsUnit.Pixel, ia);
                    // 仅覆盖实际绘制到的区域之外的空隙不会出现；轻微压暗底部保证文字清晰
                    using (LinearGradientBrush lb = new LinearGradientBrush(new RectangleF(0f, 400f, LEFT_W, 220f), Color.FromArgb(0, 6, 10, 14), Color.FromArgb(115, 6, 10, 14), 90f))
                        g.FillRectangle(lb, 0f, 400f, LEFT_W, 220f);
                }
            }
            // 顶部版本胶囊
            string ver = "v" + BuildInfo.AppVersion + " · 独立安装器";
            Font vf = F(10.5f, true, false);
            SizeF vs = g.MeasureString(ver, vf, 1000, StringFormat.GenericTypographic);
            float vw = (float)Math.Ceiling(vs.Width) + 22f;
            FillRound(g, Color.FromArgb(140, 8, 12, 18), new RectangleF(18f, 18f, vw, 26f), 13f);
            StrokeRound(g, Color.FromArgb(50, 255, 255, 255), new RectangleF(18f, 18f, vw, 26f), 13f, 1f);
            DrawText(g, ver, vf, Color.FromArgb(236, 242, 248), 18f, 18f, vw, 26f, StringAlignment.Center, StringAlignment.Center);
            // 右缘分隔
            using (Pen p = new Pen(Color.FromArgb(18, 255, 255, 255), 1f)) g.DrawLine(p, LEFT_W - 0.5f, 0f, LEFT_W - 0.5f, LH);
        }

        private void DrawRightBackdrop(Graphics g)
        {
            RectangleF area = new RectangleF(LEFT_W, 0f, LW - LEFT_W, LH);
            using (SolidBrush b = new SolidBrush(Color.FromArgb(14, 18, 25))) g.FillRectangle(b, area);
            using (LinearGradientBrush lb = new LinearGradientBrush(new RectangleF(LEFT_W, 0f, LW - LEFT_W, LH), Color.FromArgb(30, 255, 77, 109), Color.FromArgb(0, 255, 77, 109), 38f))
                g.FillRectangle(lb, area);
            using (LinearGradientBrush lb = new LinearGradientBrush(new RectangleF(LEFT_W, 0f, LW - LEFT_W, LH), Color.FromArgb(0, 53, 208, 186), Color.FromArgb(22, 53, 208, 186), 60f))
                g.FillRectangle(lb, area);
            // 细点阵
            using (SolidBrush db = new SolidBrush(Color.FromArgb(12, 255, 255, 255)))
            {
                for (int yy = 20; yy < (int)LH; yy += 26)
                    for (int xx = (int)LEFT_W + 22; xx < (int)LW; xx += 26)
                        g.FillEllipse(db, xx, yy, 1.3f, 1.3f);
            }
        }

        private void DrawWindowButtons(Graphics g)
        {
            RectangleF r = new RectangleF(LW - 48f, 20f, 34f, 30f);
            hits["close"] = r;
            bool hov = hoverId == "close";
            if (hov) FillRound(g, Color.FromArgb(28, 255, 255, 255), r, 9f);
            using (Pen p = new Pen(hov ? Color.White : C_TEXT2, 1.8f))
            {
                p.StartCap = LineCap.Round; p.EndCap = LineCap.Round;
                float cx = r.X + r.Width / 2f, cy = r.Y + r.Height / 2f;
                g.DrawLine(p, cx - 5f, cy - 5f, cx + 5f, cy + 5f);
                g.DrawLine(p, cx + 5f, cy - 5f, cx - 5f, cy + 5f);
            }
        }

        // ------------------------------------------------------------------ 欢迎页
        private void DrawWelcome(Graphics g)
        {
            DrawChip(g, "WELCOME · 欢迎安装", CX, 42f);
            DrawText(g, "安装 Fairy Music", F(30f, true, false), C_TEXT, CX, 78f, CW, 40f, StringAlignment.Near, StringAlignment.Center);
            DrawWrap(g, "多平台歌单、本地音乐、沉浸歌词与一起听，都装进同一个安静的空间。无需管理员权限，升级安装会保留你的歌单、主题与本地资料。", F(13f, false, false), C_TEXT2, CX, 124f, CW, 46f);

            float cardW = (CW - 18f) / 2f, cardH = 108f, gap = 18f;
            DrawFeature(g, CX, 186f, cardW, cardH, "♫", C_ACCENT, "聚合多平台曲库", "平台歌单、专辑搜索与「我的歌」统一管理，一处切换。");
            DrawFeature(g, CX + cardW + gap, 186f, cardW, cardH, "✦", C_TEAL, "双主题与自定配色", "玻璃风格、扁平风皮肤与主题 / 歌词配色保存。");
            DrawFeature(g, CX, 186f + cardH + gap, cardW, cardH, "◎", C_BLUE, "沉浸歌词与动态 MV", "底部频谱、多种封面形态，以及播放页动态 MV 封面。");
            DrawFeature(g, CX + cardW + gap, 186f + cardH + gap, cardW, cardH, "♥", C_AMBER, "一起听与桌面组件", "房间码跨网络同步听歌，悬浮小组件随时控制播放。");

            // 默认安装位置摘要
            RectangleF sum = new RectangleF(CX, 444f, CW, 52f);
            FillRound(g, Color.FromArgb(21, 27, 37), sum, 14f);
            StrokeRound(g, C_BORDER, sum, 14f, 1f);
            DrawText(g, "默认安装到", F(11f, false, false), C_TEXT3, sum.X + 16f, sum.Y + 7f, 200f, 15f, StringAlignment.Near, StringAlignment.Center);
            DrawText(g, installDir, F(13.5f, true, false), C_TEXT, sum.X + 16f, sum.Y + 24f, 400f, 20f, StringAlignment.Near, StringAlignment.Center);
            string freeStr = "空间充足";
            Color freeCol = C_TEAL;
            try
            {
                string rt = Path.GetPathRoot(installDir);
                if (!string.IsNullOrEmpty(rt) && Directory.Exists(rt))
                {
                    DriveInfo di = new DriveInfo(rt);
                    freeStr = "可用 " + FmtGB(di.AvailableFreeSpace);
                    if (di.AvailableFreeSpace < 629145600L) { freeStr = "空间不足 600 MB"; freeCol = C_ACCENT; }
                }
            }
            catch { }
            DrawText(g, freeStr, F(12f, true, false), freeCol, sum.X + CW - 176f, sum.Y, 160f, 52f, StringAlignment.Far, StringAlignment.Center);

            DrawButton(g, "customize", new RectangleF(CX + CW - 150f - 14f - 132f, 520f, 132f, 44f), "自定义安装", false, false);
            DrawButton(g, "installNow", new RectangleF(CX + CW - 150f, 520f, 150f, 44f), "立即安装", true, false);
            DrawText(g, "v" + BuildInfo.AppVersion + " · Windows 10 / 11 x64 · 约 410 MB", F(11f, false, false), C_TEXT3, CX, 528f, 330f, 28f, StringAlignment.Near, StringAlignment.Center);
        }

        private void DrawFeature(Graphics g, float x, float y, float w, float h, string sym, Color tint, string title, string desc)
        {
            RectangleF r = new RectangleF(x, y, w, h);
            FillRound(g, Color.FromArgb(24, 30, 41), r, 16f);
            StrokeRound(g, Color.FromArgb(39, 48, 63), r, 16f, 1f);
            RectangleF tile = new RectangleF(x + 16f, y + 17f, 42f, 42f);
            FillRound(g, A(ToRgb(tint), 44), tile, 12f);
            StrokeRound(g, A(ToRgb(tint), 84), tile, 12f, 1f);
            DrawText(g, sym, F(19f, true, true), Mix(tint, Color.White, 0.28f), tile.X, tile.Y, tile.Width, tile.Height, StringAlignment.Center, StringAlignment.Center);
            DrawText(g, title, F(14.5f, true, false), C_TEXT, x + 70f, y + 15f, w - 84f, 22f, StringAlignment.Near, StringAlignment.Center);
            DrawWrap(g, desc, F(11.5f, false, false), C_TEXT2, x + 70f, y + 40f, w - 84f, 54f);
        }

        private static int ToRgb(Color c) { return (c.R << 16) | (c.G << 8) | c.B; }

        // ------------------------------------------------------------------ 安装选项页
        private void DrawOptions(Graphics g)
        {
            DrawChip(g, "OPTIONS · 安装选项", CX, 42f);
            DrawText(g, "选择安装位置", F(27f, true, false), C_TEXT, CX, 76f, CW, 36f, StringAlignment.Near, StringAlignment.Center);
            DrawText(g, "可安装到任意本地硬盘或自定义文件夹，至少需要 600 MB 可用空间。", F(12.5f, false, false), C_TEXT2, CX, 114f, CW, 20f, StringAlignment.Near, StringAlignment.Center);

            int shift = DrawDrives(g);

            float labelY = 300f + shift;
            DrawText(g, "安装文件夹", F(11.5f, true, false), C_TEXT3, CX, labelY, 200f, 18f, StringAlignment.Near, StringAlignment.Center);
            float pathY = 324f + shift;
            RectangleF box = new RectangleF(CX, pathY, CW, 46f);
            FillRound(g, Color.FromArgb(15, 19, 27), box, 12f);
            hits["focusDir"] = box;
            StrokeRound(g, dirBoxFocused ? A(0xFF4D6D, 200) : (hoverId == "browse" ? Color.FromArgb(62, 74, 94) : C_BORDER), box, 12f, dirBoxFocused ? 1.5f : 1f);
            // 浏览按钮
            if (dirBox.Visible) LayoutDirBox();
            RectangleF br = new RectangleF(CX + CW - 84f, pathY + 7f, 72f, 32f);
            hits["browse"] = br;
            bool bh = hoverId == "browse";
            FillRound(g, bh ? Color.FromArgb(46, 57, 74) : Color.FromArgb(35, 44, 58), br, 9f);
            StrokeRound(g, Color.FromArgb(58, 70, 89), br, 9f, 1f);
            DrawText(g, "浏览…", F(12.5f, true, false), Color.FromArgb(226, 233, 244), br.X, br.Y, br.Width, br.Height, StringAlignment.Center, StringAlignment.Center);

            // 校验提示
            string hint; Color hintCol;
            string normCheck;
            if (!string.IsNullOrEmpty(optionError))
            {
                hint = optionError; hintCol = Color.FromArgb(255, 130, 146);
            }
            else if (ValidateForHint(out normCheck, out hint, out hintCol))
            {
                // ValidateForHint 已填充
            }
            bool exists = false;
            try
            {
                string n2 = Path.GetFullPath((installDir ?? "").Trim().Trim('"'));
                exists = File.Exists(Path.Combine(n2, "unins000.exe")) || Directory.Exists(Path.Combine(n2, "runtime"));
            }
            catch { }
            if (string.IsNullOrEmpty(optionError) && hintCol == C_TEAL && exists)
            {
                hint = "检测到现有版本，将覆盖升级并完整保留用户数据。";
            }
            DrawText(g, hint, F(11.5f, false, false), hintCol, CX + 2f, pathY + 54f, CW - 4f, 18f, StringAlignment.Near, StringAlignment.Center);

            DrawCheck(g, "chkDesktop", CX + 4f, 422f + shift, desktopChecked, "创建桌面快捷方式", "在桌面放置 Fairy Music 启动图标");
            DrawCheck(g, "chkLaunch", CX + 4f, 470f + shift, launchChecked, "安装完成后启动 Fairy Music", "完成后自动打开软件，首次启动将进入系统引导");

            DrawButton(g, "back", new RectangleF(CX, 522f, 108f, 44f), "上一步", false, false);
            bool ok = string.IsNullOrEmpty(optionError) && ValidateDoor();
            DrawButton(g, "install", new RectangleF(CX + CW - 150f, 522f, 150f, 44f), "开始安装", true, !ok);
            string spaceText = "安装大小约 410 MB";
            try
            {
                string rt = Path.GetPathRoot(installDir);
                if (!string.IsNullOrEmpty(rt) && Directory.Exists(rt)) spaceText = "可用 " + FmtGB(new DriveInfo(rt).AvailableFreeSpace) + " · 安装约需 410 MB";
            }
            catch { }
            DrawText(g, spaceText, F(11f, false, false), C_TEXT3, CX + 128f, 522f, 300f, 44f, StringAlignment.Near, StringAlignment.Center);
        }

        private bool ValidateDoor()
        {
            string msg;
            return ValidateDir(out msg);
        }

        private bool ValidateForHint(out string norm, out string hint, out Color color)
        {
            norm = null; hint = ""; color = C_TEXT3;
            string msg;
            if (!ValidateDir(out msg)) { hint = msg; color = Color.FromArgb(255, 130, 146); return true; }
            try
            {
                norm = Path.GetFullPath(installDir.Trim().Trim('"'));
                DriveInfo di = new DriveInfo(Path.GetPathRoot(norm));
                hint = "空间充足 · 所在磁盘可用 " + FmtGB(di.AvailableFreeSpace);
                color = C_TEAL;
            }
            catch { }
            return true;
        }

        private int DrawDrives(Graphics g)
        {
            DrawText(g, "安装硬盘", F(11.5f, true, false), C_TEXT3, CX, 160f, 200f, 18f, StringAlignment.Near, StringAlignment.Center);
            int n = drives.Count;
            if (n == 0) return 0;
            int rows = (n + 2) / 3;
            bool compact = rows > 1;
            int cols = Math.Min(n, 3);
            float gap = 14f;
            float w = (CW - gap * (cols - 1)) / cols;
            float h = compact ? 68f : 92f;
            float top = 184f;
            string curRoot = "";
            try { curRoot = Path.GetPathRoot((installDir ?? "").Trim().Trim('"')) ?? ""; } catch { }
            for (int i = 0; i < n; i++)
            {
                DriveItem d = drives[i];
                int row = i / 3, col = i % 3;
                float x = CX + col * (w + gap), y = top + row * (h + 12f);
                RectangleF r = new RectangleF(x, y, w, h);
                string id = "drive:" + d.Root;
                hits[id] = r;
                bool sel = string.Equals(curRoot, d.Root, StringComparison.OrdinalIgnoreCase);
                bool hov = hoverId == id;
                if (sel)
                {
                    FillRound(g, Color.FromArgb(238, 52, 34, 44), r, 14f);
                    using (GraphicsPath p = RRect(r, 14f))
                    using (LinearGradientBrush lb = new LinearGradientBrush(r, Color.FromArgb(44, 255, 77, 109), Color.FromArgb(12, 255, 77, 109), 0f)) g.FillPath(lb, p);
                    StrokeRound(g, A(0xFF4D6D, 190), r, 14f, 1.5f);
                }
                else
                {
                    FillRound(g, hov ? Color.FromArgb(26, 34, 46) : Color.FromArgb(22, 28, 38), r, 14f);
                    StrokeRound(g, hov ? Color.FromArgb(62, 76, 96) : Color.FromArgb(40, 49, 64), r, 14f, 1f);
                }
                bool small = w < 220f;
                float titleY = compact ? y + h / 2f - 15f : y + 11f;
                DrawText(g, d.Letter + " 盘", F(small ? 14f : 15f, true, false), C_TEXT, x + 15f, titleY, 42f, 22f, StringAlignment.Near, StringAlignment.Center);
                if (d.IsSystem)
                {
                    float tx = x + 15f + (small ? 42f : 50f);
                    RectangleF tag = new RectangleF(tx, titleY + 2f, 44f, 18f);
                    FillRound(g, A(0x35D0BA, 34), tag, 9f);
                    DrawText(g, "系统盘", F(9.5f, true, false), Color.FromArgb(125, 232, 215), tag.X, tag.Y, tag.Width, tag.Height, StringAlignment.Center, StringAlignment.Center);
                }
                double used = d.Total > 0 ? 1.0 - (double)d.Free / d.Total : 0;
                if (compact)
                {
                    float rightLimit = sel ? w - 110f : w - 84f;
                    DrawText(g, "可用 " + FmtGB(d.Free), F(11.5f, true, false), sel ? Color.FromArgb(255, 170, 184) : C_TEAL, x + 70f, titleY, rightLimit, 22f, StringAlignment.Far, StringAlignment.Center);
                    if (sel) DrawTick(g, x + w - 18f, titleY + 11f);
                    RectangleF barC = new RectangleF(x + 13f, y + h - 13f, w - 26f, 4f);
                    FillRound(g, Color.FromArgb(38, 48, 64), barC, 2f);
                    FillRoundGrad(g, new RectangleF(barC.X, barC.Y, (float)(barC.Width * Math.Max(0.02, Math.Min(1.0, used))), barC.Height), 2f, C_TEAL, C_BLUE, 0f);
                }
                else
                {
                    if (sel) DrawTick(g, x + w - 27f, y + 21f);
                    else DrawText(g, "已用 " + Math.Round(used * 100) + "%", F(11f, false, false), C_TEXT3, x + w - 95f, y + 12f, 80f, 20f, StringAlignment.Far, StringAlignment.Center);
                    DrawText(g, "可用 " + FmtGB(d.Free), F(small ? 12f : 13f, true, false), sel ? Color.FromArgb(255, 170, 184) : C_TEAL, x + 15f, y + 37f, w - 30f, 20f, StringAlignment.Near, StringAlignment.Center);
                    DrawText(g, "共 " + FmtGB(d.Total), F(11f, false, false), C_TEXT3, x + w - 130f, y + 37f, 115f, 20f, StringAlignment.Far, StringAlignment.Center);
                    RectangleF bar = new RectangleF(x + 15f, y + 68f, w - 30f, 5f);
                    FillRound(g, Color.FromArgb(38, 48, 64), bar, 2.5f);
                    double u = Math.Max(0.02, Math.Min(1.0, used));
                    FillRoundGrad(g, new RectangleF(bar.X, bar.Y, (float)(bar.Width * u), bar.Height), 2.5f, C_TEAL, C_BLUE, 0f);
                }
            }
            return rows > 1 ? 60 : 0;
        }

        private void DrawTick(Graphics g, float cx, float cy)
        {
            using (SolidBrush b = new SolidBrush(C_ACCENT)) g.FillEllipse(b, cx - 7f, cy - 7f, 14f, 14f);
            using (Pen p = new Pen(Color.White, 1.8f))
            {
                p.StartCap = LineCap.Round; p.EndCap = LineCap.Round; p.LineJoin = LineJoin.Round;
                g.DrawLines(p, new PointF[] { new PointF(cx - 3.2f, cy + 0.2f), new PointF(cx - 0.6f, cy + 2.8f), new PointF(cx + 3.4f, cy - 2.4f) });
            }
        }

        private static string FmtGB(long bytes)
        {
            double gb = bytes / 1073741824.0;
            if (gb >= 1000.0) return (gb / 1024.0).ToString("0.0") + " TB";
            if (gb >= 100.0) return gb.ToString("0") + " GB";
            return gb.ToString("0.#") + " GB";
        }

        // ------------------------------------------------------------------ 安装进度页
        private void DrawProgress(Graphics g)
        {
            DrawChip(g, "INSTALLING · 正在安装", CX, 42f);
            DrawText(g, "正在安装 Fairy Music", F(27f, true, false), C_TEXT, CX, 76f, CW, 36f, StringAlignment.Near, StringAlignment.Center);

            if (installError != null)
            {
                DrawText(g, "安装未完成", F(26f, true, false), Color.FromArgb(255, 130, 146), CX, 130f, CW, 38f, StringAlignment.Near, StringAlignment.Center);
                DrawText(g, "安装程序遇到问题，已安装文件不会生效。你可以返回重试或关闭后检查磁盘空间与安全软件。", F(12.5f, false, false), C_TEXT2, CX, 172f, CW, 20f, StringAlignment.Near, StringAlignment.Center);
                RectangleF box = new RectangleF(CX, 206f, CW, 186f);
                FillRound(g, Color.FromArgb(24, 18, 24), box, 14f);
                StrokeRound(g, Color.FromArgb(86, 42, 52), box, 14f, 1f);
                DrawWrap(g, installError, F(11.5f, false, false), Color.FromArgb(240, 176, 186), box.X + 18f, box.Y + 16f, box.Width - 36f, box.Height - 32f);
                DrawButton(g, "retry", new RectangleF(CX + CW - 150f, 430f, 150f, 44f), "返回重试", true, false);
                DrawButton(g, "close", new RectangleF(CX, 430f, 108f, 44f), "关闭", false, false);
                DrawText(g, "安装日志：" + (logPath ?? "临时目录"), F(10.5f, false, false), C_TEXT3, CX, 500f, CW, 18f, StringAlignment.Near, StringAlignment.Center);
                return;
            }

            string status;
            if (!processStarted || prog < 0.055f) status = "正在准备安装环境…";
            else if (prog < 0.76f) status = "正在写入程序文件…";
            else if (prog < 0.93f) status = "正在注册快捷方式与卸载信息…";
            else status = "正在完成安装…";
            DrawText(g, status, F(14f, false, false), C_TEXT2, CX, 118f, CW, 22f, StringAlignment.Near, StringAlignment.Center);

            float show = Math.Min(0.99f, Math.Max(0f, prog));
            int pct = (int)Math.Floor(show * 100f);
            string pctStr = pct.ToString();
            Font bigF = F(78f, true, false);
            SizeF sz;
            using (StringFormat sf = new StringFormat(StringFormat.GenericTypographic)) { sf.FormatFlags = StringFormatFlags.MeasureTrailingSpaces | StringFormatFlags.NoWrap; sz = g.MeasureString(pctStr, bigF, 1000, sf); }
            using (LinearGradientBrush lb = new LinearGradientBrush(new RectangleF(CX, 160f, 240f, 100f), Color.White, Color.FromArgb(255, 196, 206), 90f))
            using (StringFormat sf = new StringFormat(StringFormat.GenericTypographic)) g.DrawString(pctStr, bigF, lb, CX - 2f, 160f, sf);
            DrawText(g, "%", F(24f, true, false), C_ACCENT, CX + (float)Math.Ceiling(sz.Width) + 2f, 208f, 40f, 34f, StringAlignment.Near, StringAlignment.Center);
            DrawText(g, "已完成", F(12f, false, false), C_TEXT3, CX + 2f, 266f, 200f, 18f, StringAlignment.Near, StringAlignment.Center);

            DrawVinyl(g, 812f, 232f, 56f);

            // 进度轨道
            RectangleF track = new RectangleF(CX, 344f, CW, 10f);
            FillRound(g, Color.FromArgb(27, 35, 48), track, 5f);
            StrokeRound(g, Color.FromArgb(40, 50, 66), track, 5f, 1f);
            float fillW = (CW - 4f) * show;
            if (fillW > 2f)
            {
                RectangleF fill = new RectangleF(CX + 2f, 344f + 2f, fillW, 6f);
                using (GraphicsPath p = RRect(fill, 3f))
                using (LinearGradientBrush lb = new LinearGradientBrush(new RectangleF(CX, 0f, CW, 10f), C_ACCENT, C_ACCENT2, 0f)) g.FillPath(lb, p);
                // 流光
                float sx = CX + 2f + ((T * 190f) % (CW + 160f)) - 80f;
                Region oldClip = g.Clip;
                g.SetClip(RRect(fill, 3f));
                using (LinearGradientBrush sh = new LinearGradientBrush(new RectangleF(sx - 50f, 340f, 100f, 18f), Color.FromArgb(0, 255, 255, 255), Color.FromArgb(80, 255, 255, 255), 0f))
                {
                    // 对称高光：中间亮两边透明
                    ColorBlend cb = new ColorBlend(3);
                    cb.Colors = new Color[] { Color.FromArgb(0, 255, 255, 255), Color.FromArgb(95, 255, 255, 255), Color.FromArgb(0, 255, 255, 255) };
                    cb.Positions = new float[] { 0f, 0.5f, 1f };
                    sh.InterpolationColors = cb;
                    g.FillRectangle(sh, sx - 50f, 340f, 100f, 18f);
                }
                g.Clip = oldClip;
            }
            // 滑块圆点
            float kx = CX + 2f + fillW;
            using (SolidBrush glow = new SolidBrush(Color.FromArgb(70, 255, 77, 109))) g.FillEllipse(glow, kx - 13f, 349f - 13f, 26f, 26f);
            using (SolidBrush kb = new SolidBrush(Color.White)) g.FillEllipse(kb, kx - 7f, 349f - 7f, 14f, 14f);
            using (Pen kp = new Pen(C_ACCENT, 2f)) g.DrawEllipse(kp, kx - 7f, 349f - 7f, 14f, 14f);

            // 三步阶段
            string[] names = new string[] { "准备文件", "写入程序", "完成配置" };
            int stage = show < 0.09f ? 0 : (show < 0.80f ? 1 : 2);
            for (int i = 0; i < 3; i++)
            {
                float sx2 = CX + 8f + i * 190f;
                bool act = i <= stage, cur = i == stage;
                Color col = cur ? C_TEXT : (act ? Color.FromArgb(150, 200, 195) : C_TEXT3);
                if (cur) { using (SolidBrush gb = new SolidBrush(Color.FromArgb(70, 255, 77, 109))) g.FillEllipse(gb, sx2 - 5f, 404f - 5f, 22f, 22f); }
                using (SolidBrush db = new SolidBrush(cur ? C_ACCENT : (act ? C_TEAL : Color.FromArgb(60, 72, 91)))) g.FillEllipse(db, sx2 + 1f, 405f, 10f, 10f);
                DrawText(g, (i + 1) + "  " + names[i], F(12f, cur, false), col, sx2 + 20f, 396f, 150f, 24f, StringAlignment.Near, StringAlignment.Center);
            }

            DrawText(g, wasExisting ? "请勿关闭窗口 · 正在覆盖升级，歌单、主题与本地资料将完整保留" : "请勿关闭窗口 · 安装完成后可立即启动 Fairy Music", F(11.5f, false, false), C_TEXT3, CX, 548f, CW, 24f, StringAlignment.Near, StringAlignment.Center);
        }

        private void DrawVinyl(Graphics g, float cx, float cy, float r)
        {
            // 外发光与唱片
            using (SolidBrush halo = new SolidBrush(Color.FromArgb(18, 255, 77, 109))) g.FillEllipse(halo, cx - r - 16f, cy - r - 16f, (r + 16f) * 2f, (r + 16f) * 2f);
            using (SolidBrush disc = new SolidBrush(Color.FromArgb(24, 31, 43))) g.FillEllipse(disc, cx - r, cy - r, r * 2f, r * 2f);
            using (Pen rim = new Pen(Color.FromArgb(54, 66, 86), 1.5f)) g.DrawEllipse(rim, cx - r, cy - r, r * 2f, r * 2f);
            // 旋转的声波弧
            float rot = T * 110f;
            Color[] cols = new Color[] { C_ACCENT, C_TEAL, C_BLUE };
            for (int i = 0; i < 3; i++)
            {
                using (Pen p = new Pen(Color.FromArgb(215, cols[i]), 5f))
                {
                    p.StartCap = LineCap.Round; p.EndCap = LineCap.Round;
                    RectangleF arc = new RectangleF(cx - r + 10f, cy - r + 10f, (r - 10f) * 2f, (r - 10f) * 2f);
                    g.DrawArc(p, arc, rot + i * 120f, 62f);
                }
            }
            float r2 = r * 0.62f;
            using (SolidBrush inner = new SolidBrush(Color.FromArgb(17, 22, 31))) g.FillEllipse(inner, cx - r2, cy - r2, r2 * 2f, r2 * 2f);
            using (Pen rp = new Pen(Color.FromArgb(46, 58, 78), 1f)) g.DrawEllipse(rp, cx - r2, cy - r2, r2 * 2f, r2 * 2f);
            float r3 = r * 0.44f;
            using (LinearGradientBrush gr = new LinearGradientBrush(new RectangleF(cx - r3, cy - r3, r3 * 2f, r3 * 2f), C_ACCENT, Color.FromArgb(255, 145, 105), 135f))
                g.FillEllipse(gr, cx - r3, cy - r3, r3 * 2f, r3 * 2f);
            DrawText(g, "♫", F(20f, true, true), Color.White, cx - r3, cy - r3, r3 * 2f, r3 * 2f, StringAlignment.Center, StringAlignment.Center);
            using (SolidBrush hole = new SolidBrush(Color.FromArgb(16, 21, 30))) g.FillEllipse(hole, cx - 4f, cy - 4f, 8f, 8f);
        }

        // ------------------------------------------------------------------ 完成页
        private void DrawDone(Graphics g)
        {
            float cx = LEFT_W + (LW - LEFT_W) / 2f; // 650
            float de = EaseOut(doneAnim);
            // 完成圆环
            float cy = 168f;
            using (SolidBrush halo = new SolidBrush(Color.FromArgb((int)(20 * de), 66, 211, 146))) g.FillEllipse(halo, cx - 74f, cy - 74f, 148f, 148f);
            using (SolidBrush mid = new SolidBrush(Color.FromArgb((int)(30 * de), 66, 211, 146))) g.FillEllipse(mid, cx - 58f, cy - 58f, 116f, 116f);
            using (SolidBrush inner = new SolidBrush(Color.FromArgb(22, 30, 40))) g.FillEllipse(inner, cx - 46f, cy - 46f, 92f, 92f);
            int span = (int)Math.Round(360 * de);
            if (span > 2)
            {
                using (Pen ring = new Pen(C_GREEN, 4f))
                {
                    ring.StartCap = LineCap.Round; ring.EndCap = LineCap.Round;
                    g.DrawArc(ring, cx - 46f, cy - 46f, 92f, 92f, -90f, span);
                }
            }
            if (de > 0.35f)
            {
                float ck = (de - 0.35f) / 0.65f;
                using (Pen pen = new Pen(Color.White, 4.6f))
                {
                    pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round; pen.LineJoin = LineJoin.Round;
                    PointF a = new PointF(cx - 16f, cy + 1f);
                    PointF b = new PointF(cx - 4f, cy + 13f);
                    PointF c = new PointF(cx + 18f, cy - 11f);
                    if (ck < 0.4f)
                    {
                        float t = ck / 0.4f;
                        g.DrawLine(pen, a, new PointF(a.X + (b.X - a.X) * t, a.Y + (b.Y - a.Y) * t));
                    }
                    else
                    {
                        float t = Math.Min(1f, (ck - 0.4f) / 0.6f);
                        g.DrawLine(pen, a, b);
                        g.DrawLine(pen, b, new PointF(b.X + (c.X - b.X) * t, b.Y + (c.Y - b.Y) * t));
                    }
                }
            }

            DrawText(g, "安装完成", F(28f, true, false), C_TEXT, cx - 220f, 242f, 440f, 38f, StringAlignment.Center, StringAlignment.Center);
            DrawText(g, "Fairy Music v" + BuildInfo.AppVersion + " 已安装到", F(13f, false, false), C_TEXT2, cx - 260f, 284f, 520f, 22f, StringAlignment.Center, StringAlignment.Center);

            RectangleF pill = new RectangleF(cx - 226f, 318f, 452f, 46f);
            FillRound(g, Color.FromArgb(21, 27, 37), pill, 14f);
            StrokeRound(g, C_BORDER, pill, 14f, 1f);
            DrawText(g, targetInstallDir, F(12.5f, true, false), C_TEXT, pill.X + 16f, pill.Y, pill.Width - 32f, pill.Height, StringAlignment.Center, StringAlignment.Center);

            DrawButton(g, "openDir", new RectangleF(cx - 160f, 412f, 150f, 44f), "打开安装目录", false, false);
            DrawButton(g, "done", new RectangleF(cx + 10f, 412f, 160f, 44f), launchChecked ? "启动 Fairy Music" : "完成", true, false);

            string line1 = (desktopChecked ? "桌面快捷方式已创建 · " : "") + "可在「开始菜单」找到 Fairy Music";
            DrawText(g, line1, F(11.5f, false, false), C_TEXT3, cx - 280f, 484f, 560f, 20f, StringAlignment.Center, StringAlignment.Center);
            DrawText(g, "设置页中可随时重看系统引导 · 卸载程序位于安装目录", F(11.5f, false, false), C_TEXT3, cx - 280f, 508f, 560f, 20f, StringAlignment.Center, StringAlignment.Center);
            DrawText(g, "感谢选择 Fairy Music，祝你聆听愉快。", F(12f, true, false), Color.FromArgb(200, 210, 226), cx - 280f, 548f, 560f, 22f, StringAlignment.Center, StringAlignment.Center);
        }
    }
}
