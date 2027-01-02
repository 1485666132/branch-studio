// Branch Studio 安装程序（自研，不依赖 Inno Setup / NSIS）
// 编译：build-setup.ps1 —— 用 .NET Framework 的 csc.exe，C# 5 语法。
// 两个版本靠 /define:WEB 区分：
//   独立版  = 装 BranchStudio.exe（单文件 exe，自带 WebView2 界面）
//   浏览器版 = 装 index.html/style.css/app.js，快捷方式指向 index.html

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("剧情分支编辑器 Branch Studio 安装程序")]
[assembly: AssemblyProduct("Branch Studio")]
[assembly: AssemblyCompany("XDL")]
[assembly: AssemblyCopyright("Copyright © XDL 2026")]
[assembly: AssemblyDescription("剧情分支编辑器安装程序")]
[assembly: AssemblyVersion("1.2.67.0")]
[assembly: AssemblyFileVersion("1.2.67.0")]

namespace BranchStudio.Setup
{
    internal static class Program
    {
        internal const string AppName = "Branch Studio";
        internal const string AppCn = "剧情分支编辑器";
        internal const string AppTitle = AppCn + " · " + AppName;
        internal const string Version = "1.2.67";
        internal const string RegKey = @"Software\Branch Studio";
        internal const string UninstKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\BranchStudio";

#if WEB
        internal const bool WebEdition = true;
        internal const string EditionName = "浏览器版";
        internal const string ExeName = "";
#else
        internal const bool WebEdition = false;
        internal const string EditionName = "独立版";
        internal const string ExeName = "BranchStudio.exe";
#endif

        /// <summary>安装包自己的主图标（运行时从 exe 里取）。</summary>
        internal static Icon AppIcon
        {
            get
            {
                try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
                catch (Exception) { return SystemIcons.Application; }
            }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
#if SAFE && !WEB
            if (args.Length == 2 && args[0] == "--update")
            {
                // Replace only the desktop binary. Do not change data, shortcuts or preferences.
                try
                {
                    using (Process owner = Process.GetProcessById(int.Parse(args[1])))
                    {
                        string target = owner.MainModule.FileName;
                    if (!string.Equals(Path.GetFileName(target), ExeName, StringComparison.OrdinalIgnoreCase)
                        || FileVersionInfo.GetVersionInfo(target).ProductName != AppName)
                        throw new InvalidOperationException("更新目标无效");
                    if (AssemblyName.GetAssemblyName(target).Version >= new System.Version(Version + ".0"))
                        throw new InvalidOperationException("磁盘上已安装相同或更高版本，请保存项目并重新打开编辑器。");
                        var oldCert = System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(target);
                        var newCert = System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(Application.ExecutablePath);
                        if (oldCert.GetPublicKeyString() != newCert.GetPublicKeyString()) throw new InvalidDataException("发布者不匹配");
                        Installer.ReplaceDesktop(target, Installer.ReadPayload(ExeName));
                        if (string.Equals(Installer.RegistryValue("InstallDir"), Path.GetDirectoryName(target), StringComparison.OrdinalIgnoreCase))
                        {
                            try {
                                Registry.SetValue(@"HKEY_CURRENT_USER\" + RegKey, "Version", Version);
                                Registry.SetValue(@"HKEY_CURRENT_USER\" + UninstKey, "DisplayVersion", Version);
                            } catch (Exception) { }
                        }
                    }
                    Environment.ExitCode = 0;
                }
                catch (Exception ex) { Installer.LogError(ex); Environment.ExitCode = 1; }
                return;
            }
#endif

            bool uninstall = false;
            bool silent = false;
            bool removeData = false;
            bool quietInstall = false;
            string finishDir = null;

            // 复制成 Uninstall.exe 之后，双击它也应该进卸载流程（而不是又蹦出安装向导）
            string selfName = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
            if (selfName.StartsWith("Uninstall", StringComparison.OrdinalIgnoreCase) ||
                selfName.StartsWith("卸载", StringComparison.OrdinalIgnoreCase))
            {
                uninstall = true;
            }
            Options opt = new Options();
            opt.DesktopIcon = true;
            opt.StartMenuIcon = true;
            opt.LaunchAfter = true;

            bool dirGiven = false;
            bool dataGiven = false;
            foreach (string raw in args)
            {
                string a = raw.Trim();
                if (a.Length == 0) continue;
                if (a == "--uninstall" || a == "/uninstall" || a == "-u") { uninstall = true; continue; }
                if (a == "--silent" || a == "/S" || a == "-s") { silent = true; continue; }
                if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) { opt.InstallDir = a.Substring(6).Trim('"'); dirGiven = true; continue; }
                if (a.StartsWith("--data=", StringComparison.OrdinalIgnoreCase)) { opt.DataDir = a.Substring(7).Trim('"'); dataGiven = true; continue; }
                if (a.StartsWith("--desktop=", StringComparison.OrdinalIgnoreCase)) { opt.DesktopIcon = a.Substring(10) != "0"; continue; }
                if (a.StartsWith("--startmenu=", StringComparison.OrdinalIgnoreCase)) { opt.StartMenuIcon = a.Substring(12) != "0"; continue; }
                if (a.StartsWith("--launch=", StringComparison.OrdinalIgnoreCase)) { opt.LaunchAfter = a.Substring(9) != "0"; continue; }
                if (a.StartsWith("--finish=", StringComparison.OrdinalIgnoreCase)) { finishDir = a.Substring(9).Trim('"'); continue; }
                if (a.StartsWith("--rmdata=", StringComparison.OrdinalIgnoreCase)) { removeData = a.Substring(9) == "1"; continue; }
                if (a == "--quiet-install" || a == "/quiet") { quietInstall = true; continue; }
            }

            // 已经装过？自动认出原来的位置，直接覆盖安装，不用每次都自己选
            // （/define:NODETECT 编译出的「经典版」不做这一步，行为和最早的包一样）
#if !NODETECT
            if (!uninstall)
            {
                string prevDir = Installer.RegistryValue("InstallDir");
                string prevData = Installer.RegistryValue("DataDir");
                string prevVer = Installer.RegistryValue("Version");
                bool looksInstalled = false;
                try
                {
                    if (!string.IsNullOrEmpty(prevDir) && Directory.Exists(prevDir))
                    {
                        looksInstalled = Program.WebEdition
                            ? File.Exists(Path.Combine(prevDir, "index.html"))
                            : File.Exists(Path.Combine(prevDir, Program.ExeName));
                    }
                }
                catch (Exception) { }
                if (looksInstalled && !dirGiven)
                {
                    // 明确用 --dir / 手动选了位置时，就不要走「覆盖已有安装」那套
                    opt.InstallDir = prevDir;
                    if (!dataGiven && !string.IsNullOrEmpty(prevData)) opt.DataDir = prevData;
                    opt.Detected = true;
                    opt.DetectedVersion = prevVer;
                }
            }
#endif

            if (uninstall)
            {
                // 卸载要从「安装目录外面」跑，不然自己的 exe 会把目录锁住删不掉：
                // 第一次进来只负责把自己复制到 %TEMP%，再用 --finish= 指回真正的安装目录。
                string dir = finishDir;
                if (string.IsNullOrEmpty(dir)) dir = Installer.RegistryValue("InstallDir");
                if (string.IsNullOrEmpty(dir)) dir = Path.GetDirectoryName(Application.ExecutablePath);
                string data = opt.DataDir;
                if (string.IsNullOrEmpty(data)) data = Installer.RegistryValue("DataDir");
                if (string.IsNullOrEmpty(data)) data = Installer.DefaultDataDir();

                if (silent)
                {
                    try { Installer.Uninstall(dir, data, removeData, null); Environment.ExitCode = 0; }
                    catch (Exception) { Environment.ExitCode = 1; }
                    return;
                }

                UninstallForm f = new UninstallForm();
                f.TargetDir = dir;
                f.TargetData = data;
                f.UseTempCopy = false;
                Application.Run(f);
                return;
            }

            if (silent)
            {
                string log = null;
                try { log = Path.Combine(opt.InstallDir, "install.log"); } catch (Exception) { }
                try
                {
                    Installer.Install(opt, null);
                    Environment.ExitCode = 0;
                    try
                    {
                        if (log != null)
                        {
                            string txt = "ok " + DateTime.Now.ToString("s");
                            if (Installer.Warnings.Count > 0) txt += "\r\n" + string.Join("\r\n", Installer.Warnings.ToArray());
                            File.WriteAllText(log, txt, Encoding.UTF8);
                        }
                    }
                    catch (Exception) { }
                }
                catch (Exception ex)
                {
                    try { if (log != null) File.WriteAllText(log, ex.ToString(), Encoding.UTF8); }
                    catch (Exception) { }
                    try
                    {
                        string fallback = Path.Combine(Path.GetTempPath(), "branchstudio-setup-error.txt");
                        File.WriteAllText(fallback, ex.ToString(), Encoding.UTF8);
                    }
                    catch (Exception) { }
                    Environment.ExitCode = 1;
                }
                return;
            }

            if (quietInstall)
            {
                // 提权重跑时用：不摆向导，直接装，装完给个回执
                try
                {
                    Installer.Install(opt, null);
                    MessageBox.Show("已经装好了：\r\n" + opt.InstallDir
                        + (opt.LaunchAfter ? "\r\n\r\n这就给你打开。" : ""),
                        Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                catch (Exception ex)
                {
                    Installer.LogError(ex);
#if !SAFE
                    // 装不成时别留下一个空文件夹让人误会「装过了」
                    try
                    {
                        string d = (opt.InstallDir ?? "").TrimEnd('\\');
                        if (d.Length > 3 && Directory.Exists(d) &&
                            Directory.GetFileSystemEntries(d).Length == 0)
                            Directory.Delete(d, true);
                    }
                    catch (Exception) { }
#endif
                    MessageBox.Show("安装失败：\r\n" + ex.Message, Program.AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    Environment.ExitCode = 1;
                }
                return;
            }

            Application.Run(new SetupForm(opt));
        }
    }

    internal sealed class Options
    {
        public string InstallDir;
        public string DataDir;
        public bool DesktopIcon;
        public bool StartMenuIcon;
        public bool LaunchAfter;
        public bool Detected;          // 这台机器上已经装过（位置从注册表继承）
        public string DetectedVersion = "";

        public Options()
        {
            InstallDir = Installer.DefaultDir();
            DataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                "Branch Studio");
        }
    }

    /// <summary>真正干活的：写文件、建快捷方式、写注册表。</summary>
    internal static class Installer
    {
        internal static readonly List<string> Warnings = new List<string>();

        internal static void Warn(string msg)
        {
            try { Warnings.Add(msg); } catch (Exception) { }
        }

        internal static string DefaultDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"Programs\Branch Studio");
        }

        internal static string DefaultDataDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Branch Studio");
        }

        internal static string RegistryValue(string name)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKey))
                {
                    if (k == null) return "";
                    return Convert.ToString(k.GetValue(name, ""));
                }
            }
            catch (Exception) { return ""; }
        }

        /// <summary>把卸载程序复制到 %TEMP% 再启动，让安装目录不被自己占用。</summary>
        internal static string SpawnUninstaller(string dir, string data, bool removeData)
        {
            string tmp = Path.Combine(Path.GetTempPath(),
                "bs-uninstall-" + DateTime.Now.Ticks.ToString() + ".exe");
            File.Copy(Application.ExecutablePath, tmp, true);
            string args = "--uninstall --silent --finish=\"" + dir + "\" --data=\"" + data
                + "\" --rmdata=" + (removeData ? "1" : "0");
            Process.Start(new ProcessStartInfo(tmp, args)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
            return tmp;
        }

        internal static string PayloadName(string file)
        {
            return "payload." + file;
        }

        internal static byte[] ReadPayload(string file)
        {
            Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadName(file));
            if (s == null) throw new InvalidOperationException("安装包缺少文件：" + file);
            using (MemoryStream ms = new MemoryStream())
            {
                byte[] buf = new byte[81920];
                int n;
                while ((n = s.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
                return ms.ToArray();
            }
        }

        internal static void Step(Options opt, string message, int percent, Action<string, int> report)
        {
            if (report != null) report(message, percent);
            if (percent > 0) System.Threading.Thread.Sleep(60);
        }

        // 写一个 exe 形态的小文件：桌面 / 文档这类位置常被「受控文件夹访问」
        // 或 OneDrive 保护，写文本放行、写程序文件被拒，必须按 exe 来探。
        internal static bool CanPlaceProgram(string dir)
        {
            string probe = null;
            try
            {
                Directory.CreateDirectory(dir);
                probe = Path.Combine(dir, "." + Guid.NewGuid().ToString("N").Substring(0, 8) + ".probe.exe");
                byte[] head = new byte[72];
                head[0] = (byte)'M'; head[1] = (byte)'Z';
                File.WriteAllBytes(probe, head);
                File.Delete(probe);
                return true;
            }
            catch (Exception)
            {
                if (probe != null) { try { if (File.Exists(probe)) File.Delete(probe); } catch (Exception) { } }
                return false;
            }
        }

        internal static bool Writable(string dir)
        {
            try
            {
                Directory.CreateDirectory(dir);
                string probe = Path.Combine(dir, ".write-test-" + Guid.NewGuid().ToString("N").Substring(0, 6));
                File.WriteAllText(probe, "x");
                File.Delete(probe);
                return true;
            }
            catch (Exception) { return false; }
        }

        /// <summary>这个位置写不进去就自动换一个用户目录，别让「要管理员」变成门槛。</summary>
        internal static bool IsUpgrade(string dir,bool web)
        {
            try {
                if(!web) {
                    string exe=Path.Combine(dir,"BranchStudio.exe");
                    return File.Exists(exe) && FileVersionInfo.GetVersionInfo(exe).ProductName==Program.AppName && AssemblyName.GetAssemblyName(exe).Version < new Version(Program.Version+".0");
                }
                string js=Path.Combine(dir,"app.js");
                if(!File.Exists(js)) return false;
                string version=System.Text.RegularExpressions.Regex.Match(File.ReadAllText(js),@"const APP_VERSION\s*=\s*'([0-9.]+)'").Groups[1].Value;
                return version.Length>0 && new Version(version)<new Version(Program.Version);
            } catch(Exception) { return false; }
        }

        internal static string ResolveInstallDir(string wanted)
        {
            if (Writable(wanted)) return wanted;
            string la = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] alts = new string[] {
                Path.Combine(la, @"Programs\Branch Studio"),
                Path.Combine(la, "Branch Studio"),
                Path.Combine(Path.GetTempPath(), "Branch Studio")
            };
            foreach (string a in alts)
            {
                if (string.Equals(a.TrimEnd('\\'), wanted.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                if (Writable(a))
                {
                    Warn("安装位置「" + wanted + "」写不进去，已改到：" + a);
                    return a;
                }
            }
            return wanted;
        }

        /// <summary>原位置连 exe 都写不进去时的备用目录（用户自己的目录，不需要管理员）。</summary>
        internal static string AltDir(string dir)
        {
            string la = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] alts = new string[] {
                Path.Combine(la, @"Branch Studio\app"),
                Path.Combine(Path.GetTempPath(), "Branch Studio App")
            };
            foreach (string a in alts)
            {
                if (string.Equals(a.TrimEnd('\\'), dir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                if (Writable(a)) return a;
            }
            return dir;
        }

        internal static string ResolveDataDir(string wanted)
        {
            if (Writable(wanted)) return wanted;
            string la = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] alts = new string[] {
                Path.Combine(la, @"Branch Studio\data"),
                Path.Combine(Path.GetTempPath(), "Branch Studio Data")
            };
            foreach (string a in alts)
            {
                if (string.Equals(a.TrimEnd('\\'), wanted.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                if (Writable(a))
                {
                    Warn("数据位置「" + wanted + "」写不进去，已改到：" + a);
                    return a;
                }
            }
            return wanted;
        }

        /// <summary>覆盖写文件：先关掉正在跑的旧程序，再对付只读/占用/权限。</summary>
        internal static void ReplaceDesktop(string target, byte[] bytes)
        {
            string stage = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
            string backup = target + ".previous";
            try {
                using (FileStream f = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    f.Write(bytes, 0, bytes.Length); f.Flush(true);
                }
                if (AssemblyName.GetAssemblyName(stage).Version.ToString() != Program.Version + ".0")
                    throw new InvalidDataException("安装包版本不匹配");
                // A running Windows image can be renamed but cannot be overwritten in place.
                if (File.Exists(backup)) {
                    if (FileVersionInfo.GetVersionInfo(backup).ProductName != Program.AppName ||
                        System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(backup).GetPublicKeyString() !=
                        System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(target).GetPublicKeyString())
                        throw new IOException("备份路径已被占用");
                    File.Delete(backup);
                }
                File.Move(target, backup);
                try { File.Move(stage, target); }
                catch { File.Move(backup, target); throw; }
            } finally { try { File.Delete(stage); } catch (Exception) {} }
        }

        internal static void WriteFileSafe(string target, byte[] bytes)
        {
            string dir = Path.GetDirectoryName(target);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            if (File.Exists(target))
            {
                try
                {
                    FileAttributes a = File.GetAttributes(target);
                    if ((a & FileAttributes.ReadOnly) != 0)
                        File.SetAttributes(target, a & ~FileAttributes.ReadOnly);
                }
                catch (Exception) { }
            }

            try { File.WriteAllBytes(target, bytes); return; }
            catch (UnauthorizedAccessException) { }
            catch (IOException) { }

            // 还在被占用 / 现有文件权限比较死：先把旧的挪开，再写新的
            string aside = target + ".old-" + DateTime.Now.ToString("HHmmss");
            bool moved = false;
            try { File.Move(target, aside); moved = true; }
            catch (Exception) { }

            if (moved)
            {
                try { File.WriteAllBytes(target, bytes); }
                catch (Exception ex)
                {
                    throw new UnauthorizedAccessException(
                        "对路径\"" + target + "\"的访问被拒绝。\r\n（旧文件已改名为 " + Path.GetFileName(aside) + "）", ex);
                }
                try { File.Delete(aside); } catch (Exception) { }
                return;
            }

            throw new UnauthorizedAccessException("对路径\"" + target + "\"的访问被拒绝。");
        }

        /// <summary>装之前先把这个目录里正在跑的程序关掉，不然 exe 被锁着写不进去。</summary>
        internal static void LogError(Exception ex)
        {
            string body = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\r\n" + ex;
            try
            {
                File.WriteAllText(Path.Combine(
                    Path.GetDirectoryName(Application.ExecutablePath), "setup-error.log"), body, Encoding.UTF8);
                return;
            }
            catch (Exception) { }
            try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "branchstudio-setup-error.txt"), body, Encoding.UTF8); }
            catch (Exception) { }
        }

        internal sealed class SetupPaused : Exception {
            internal SetupPaused(string reason) : base(reason) { }
        }
        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
        private static extern int RegisterWindowMessage(string name);
        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
        private static extern IntPtr SendMessageTimeout(IntPtr hwnd, int message, IntPtr command, IntPtr token, uint flags, uint timeout, out IntPtr result);
        private static int Request(IntPtr hwnd, int message, int command, int token) {
            IntPtr result;
            return SendMessageTimeout(hwnd, message, (IntPtr)command, (IntPtr)token, 2, 2000, out result) == IntPtr.Zero ? -1 : (int)result;
        }
        internal static void CloseRunningInstance(string dir)
        {
            string target = Path.GetFullPath(Path.Combine(dir, Program.ExeName));
            int message = RegisterWindowMessage("BranchStudio.SaveBeforeSetup.v1");
            foreach (Process p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Program.ExeName)))
            using (p) {
                if (p.HasExited) continue;
                string path;
                try { path = p.MainModule.FileName; }
                catch (Exception) {
                    if (p.HasExited) continue;
                    throw new SetupPaused("无法确认运行中编辑器的位置。请保存项目并关闭编辑器后重试。");
                }
                if (!string.Equals(Path.GetFullPath(path), target, StringComparison.OrdinalIgnoreCase)) continue;
                IntPtr window = p.MainWindowHandle;
                if (message == 0 || window == IntPtr.Zero) throw new SetupPaused("编辑器正在启动或没有可用窗口，请稍后重试。");
                int token = new Random().Next(1, Int32.MaxValue);
                bool confirmed = false;
                try {
                    if (Request(window,message,1,token) != 1)
                        throw new SetupPaused("当前编辑器正忙或旧版不支持自动保存交接。请先保存项目并关闭编辑器，再点重试。");
                    Stopwatch timer = Stopwatch.StartNew();
                    while (timer.ElapsedMilliseconds < 24000) {
                        System.Threading.Thread.Sleep(100);
                        Application.DoEvents();
                        int state = Request(window,message,2,token);
                        if (state == 3) { confirmed = true; break; }
                        if (state != 1) break;
                    }
                    if (!confirmed) throw new SetupPaused("未收到项目保存成功的确认。请关闭编辑器内的弹窗、检查保存状态后重试。程序文件未覆盖。");
                    if (!p.WaitForExit(10000)) throw new SetupPaused("项目已保存，但编辑器尚未完全退出。请稍后重试。");
                } finally { if (!confirmed && !p.HasExited) Request(window,message,3,token); }
            }
        }

        // Probe without writing even a single byte to the existing executable.
        internal static bool WaitWritable(string path, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                try
                {
                    if (File.Exists(path))
                    {
                        using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                        { }
                    }
                    return true;
                }
                catch (Exception) { System.Threading.Thread.Sleep(250); }
            }
            return false;
        }

        internal static bool RelaunchElevated(Options opt)
        {
            try
            {
                string args = "--quiet-install"
                    + " --dir=\"" + opt.InstallDir + "\""
                    + " --data=\"" + opt.DataDir + "\""
                    + " --desktop=" + (opt.DesktopIcon ? "1" : "0")
                    + " --startmenu=" + (opt.StartMenuIcon ? "1" : "0")
                    + " --launch=" + (opt.LaunchAfter ? "1" : "0");
                ProcessStartInfo psi = new ProcessStartInfo(Application.ExecutablePath, args);
                psi.UseShellExecute = true;
                psi.Verb = "runas";
                psi.WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath);
                Process.Start(psi);
                return true;
            }
            catch (Exception) { return false; }
        }

        internal static void Install(Options opt, Action<string, int> report)
        {
            Step(opt, "准备安装目录…", 5, report);
#if !SAFE
            opt.InstallDir = ResolveInstallDir(opt.InstallDir).TrimEnd('\\');
            opt.DataDir = ResolveDataDir(opt.DataDir).TrimEnd('\\');
#endif
            string dir = opt.InstallDir;
            Directory.CreateDirectory(dir);
            bool upgrade=IsUpgrade(dir,Program.WebEdition);
            if (Program.WebEdition) {
                InstallFiles(opt, report, upgrade);
            } else {
                Step(opt, "正在确认项目保存并等待编辑器退出…", 12, report);
                CloseRunningInstance(dir);
                // 手动覆盖安装才需要独占。应用内 --update 的旧进程正在等待安装器返回。
                // 另一目录的副本也共用这把锁；不能替用户关掉它，也不能让旧版在复制期间重新启动。
                bool created;
                using (var gate = new System.Threading.Mutex(true, "BranchStudio-SingleInstance-9f3a", out created)) {
                    if (!created) throw new SetupPaused("仍有编辑器在运行，可能来自其他安装目录。请保存项目并关闭该窗口，再点重试。程序文件未覆盖。");
                    try {
                        if (!WaitWritable(Path.Combine(dir, Program.ExeName), 5000))
                            throw new SetupPaused("程序仍被占用或没有写入权限。请确认编辑器已退出，再重试。");
                        InstallFiles(opt, report, upgrade);
                    } finally { gate.ReleaseMutex(); }
                }
            }
            if (opt.LaunchAfter) LaunchInstalled(opt.InstallDir);
            Step(opt, "安装完成", 100, report);
        }

        internal static void LaunchInstalled(string dir)
        {
            string target = Path.Combine(dir, Program.WebEdition ? "index.html" : Program.ExeName);
            try {
                using (var launched = Process.Start(new ProcessStartInfo(target) { WorkingDirectory = dir, UseShellExecute = true })) {
                    if (!Program.WebEdition && launched == null) Warn("安装已完成，请手动打开编辑器。");
                }
            } catch (Exception ex) { Warn("请手动打开程序：" + ex.Message); }
        }

        private static void InstallFiles(Options opt, Action<string, int> report, bool upgrade)
        {
            string dir = opt.InstallDir;

            if (Program.WebEdition)
            {
                Step(opt, "复制界面文件（index.html / style.css / app.js）…", 25, report);
                byte[] html=ReadPayload("index.html");
                if(upgrade) html=Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(html).Replace("</head>","<meta name=\"bs-upgrade\" content=\""+Program.Version+"\"></head>"));
                WriteFileSafe(Path.Combine(dir, "index.html"), html);
                WriteFileSafe(Path.Combine(dir, "style.css"), ReadPayload("style.css"));
                WriteFileSafe(Path.Combine(dir, "app.js"), ReadPayload("app.js"));
                Step(opt, "写入说明文件…", 45, report);
                WriteWebReadme(dir);
            }
            else
            {
                Step(opt, "复制 BranchStudio.exe…", 25, report);
                byte[] exeBytes = ReadPayload(Program.ExeName);
#if SAFE
                string destination = Path.Combine(dir, Program.ExeName);
                string stage = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try {
                    using (var output = new FileStream(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        output.Write(exeBytes,0,exeBytes.Length); output.Flush(true);
                    }
                    if (File.Exists(destination)) File.Replace(stage,destination,null);
                    else File.Move(stage,destination);
                } finally { try { File.Delete(stage); } catch (Exception) { } }
#else
                try
                {
                    WriteFileSafe(Path.Combine(dir, Program.ExeName), exeBytes);
                }
                catch (UnauthorizedAccessException)
                {
                    string alt = AltDir(dir);
                    if (string.Equals(alt, dir, StringComparison.OrdinalIgnoreCase)) throw;
                    Installer.Warn("安装位置「" + dir + "」写不进去（可能需要管理员权限），已自动改到：" + alt);
                    dir = alt;
                    opt.InstallDir = alt;
                    Directory.CreateDirectory(dir);
                    WriteFileSafe(Path.Combine(dir, Program.ExeName), exeBytes);
                }
#endif
                Step(opt, "记录数据目录…", 45, report);
                WriteFileSafe(Path.Combine(dir, "datadir.txt"), new UTF8Encoding(false).GetBytes(opt.DataDir));
                try { Directory.CreateDirectory(opt.DataDir); } catch (Exception) { }
                try { Directory.CreateDirectory(Path.Combine(opt.DataDir, "projects")); } catch (Exception) { }
                try { Directory.CreateDirectory(Path.Combine(opt.DataDir, "exports")); } catch (Exception) { }
            }

            Step(opt, "生成卸载程序…", 60, report);
            string self = Application.ExecutablePath;
            string uninst = Path.Combine(dir, "Uninstall.exe");
            try
            {
                if (File.Exists(uninst) && string.Equals(Path.GetFullPath(self), Path.GetFullPath(uninst),
                        StringComparison.OrdinalIgnoreCase)) { /* 已经是它自己了 */ }
                else WriteFileSafe(uninst, File.ReadAllBytes(self));
            }
            catch (Exception) { uninst = self; }

            Step(opt, "创建快捷方式…", 75, report);
            string target = Program.WebEdition
                ? Path.Combine(dir, "index.html")
                : Path.Combine(dir, Program.ExeName);
            string desc = Program.AppTitle + "（" + Program.EditionName + "）";
            string icon = Program.WebEdition ? null : target;

            if (opt.DesktopIcon)
            {
                // 快捷方式属于「锦上添花」，任何一步失败都不该让整个安装失败
                try
                {
                    string desk = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    if (!Shortcut.Create(Path.Combine(desk, "Branch Studio.lnk"), target, dir, desc, icon))
                        Installer.Warn("桌面快捷方式没建成（桌面不可写）");
                }
                catch (Exception ex) { Installer.Warn("桌面快捷方式没建成：" + ex.Message); }
            }
            if (opt.StartMenuIcon)
            {
                try
                {
                    string menu = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Branch Studio");
                    Directory.CreateDirectory(menu);
                    if (!Shortcut.Create(Path.Combine(menu, "Branch Studio.lnk"), target, dir, desc, icon))
                        Installer.Warn("开始菜单快捷方式没建成");
                    Shortcut.Create(Path.Combine(menu, "卸载 Branch Studio.lnk"), uninst, dir,
                        "卸载 " + Program.AppTitle, uninst);
                }
                catch (Exception ex) { Installer.Warn("开始菜单快捷方式没建成：" + ex.Message); }
            }

            Step(opt, "写入注册表…", 88, report);
            // 注册表只是为了「设置 → 应用」里能卸载，写不进去也不该让安装失败
            try
            {
                using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Program.RegKey))
                {
                    if (k != null)
                    {
                        k.SetValue("InstallDir", dir);
                        k.SetValue("DataDir", opt.DataDir);
                        k.SetValue("Edition", Program.EditionName);
                        k.SetValue("Version", Program.Version);
                    }
                }
                using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Program.UninstKey))
                {
                    if (k != null)
                    {
                        k.SetValue("DisplayName", Program.AppTitle + "（" + Program.EditionName + "）");
                        k.SetValue("DisplayVersion", Program.Version);
                        k.SetValue("Publisher", "XDL");
                        k.SetValue("InstallLocation", dir);
                        k.SetValue("UninstallString", "\"" + uninst + "\" --uninstall");
                        k.SetValue("DisplayIcon", icon != null ? icon : uninst);
                        k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                }
            }
            catch (Exception) { }

            Step(opt, "收尾…", 96, report);
            if(upgrade && !Program.WebEdition) WriteFileSafe(Path.Combine(dir,"branch-upgrade.txt"),Encoding.UTF8.GetBytes(Program.Version));
        }

        private static void WriteWebReadme(string dir)
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("Branch Studio（浏览器版）");
            sb.AppendLine();
            sb.AppendLine("双击 index.html 就能在浏览器里用（也可以点桌面/开始菜单里的快捷方式）。");
            sb.AppendLine("这个版本不安装任何程序，只是几个网页文件；数据存在浏览器自己的本地存储里。");
            sb.AppendLine();
            sb.AppendLine("想换台电脑接着用：在程序里用「导出 JSON」备份，「导入」还原。");
            File.WriteAllText(Path.Combine(dir, "使用说明.txt"), sb.ToString(), Encoding.UTF8);
        }

        internal static void Uninstall(string dir, string data, bool removeData, Action<string, int> report)
        {
            if (string.IsNullOrEmpty(dir)) dir = Path.GetDirectoryName(Application.ExecutablePath);

            if (report != null) report("删除快捷方式…", 10);
            Shortcut.Delete(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Branch Studio.lnk"));
            string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Branch Studio");
            Shortcut.Delete(Path.Combine(menu, "Branch Studio.lnk"));
            Shortcut.Delete(Path.Combine(menu, "卸载 Branch Studio.lnk"));
            try { if (Directory.Exists(menu) && Directory.GetFileSystemEntries(menu).Length == 0) Directory.Delete(menu); }
            catch (Exception) { }

            if (report != null) report("清理注册表…", 35);
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.RegKey, false); } catch (Exception) { }
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.UninstKey, false); } catch (Exception) { }

            if (removeData && !string.IsNullOrEmpty(data) && Directory.Exists(data))
            {
                if (report != null) report("删除数据目录…", 55);
                try { Directory.Delete(data, true); } catch (Exception) { }
            }

            if (report != null) report("删除程序文件…", 80);
            string self = Application.ExecutablePath;
            foreach (string f in Directory.GetFiles(dir))
            {
                if (string.Equals(f, self, StringComparison.OrdinalIgnoreCase)) continue;
                try { File.Delete(f); } catch (Exception) { }
            }
            foreach (string sub in Directory.GetDirectories(dir))
            {
                try { Directory.Delete(sub, true); } catch (Exception) { }
            }

            // 已经从临时副本里跑的话，自己不在这个目录里，整目录直接删掉最干净
            if (report != null) report("删除安装目录…", 92);
            try
            {
                if (!string.Equals(
                        Path.GetFullPath(dir).TrimEnd('\\'),
                        Path.GetFullPath(Path.GetDirectoryName(Application.ExecutablePath)).TrimEnd('\\'),
                        StringComparison.OrdinalIgnoreCase))
                {
                    Directory.Delete(dir, true);
                }
            }
            catch (Exception) { }

            if (report != null) report("完成", 100);

            // 还剩下自己的话（比如直接从安装目录里点的卸载），写个清理脚本，退出后由 cmd 收尾
            try
            {
                string bat = Path.Combine(Path.GetTempPath(), "branchstudio-uninstall.bat");
                StringBuilder sb = new StringBuilder();
                sb.AppendLine("@echo off");
                sb.AppendLine("ping -n 5 127.0.0.1 >nul");
                sb.AppendLine("set /a n=0");
                sb.AppendLine(":again");
                sb.AppendLine("set /a n+=1");
                sb.AppendLine("del /f /q \"" + self + "\" >nul 2>nul");
                sb.AppendLine("rmdir /s /q \"" + dir + "\" >nul 2>nul");
                sb.AppendLine("if not exist \"" + self + "\" goto gone");
                sb.AppendLine("if %n% geq 12 goto gone");
                sb.AppendLine("ping -n 2 127.0.0.1 >nul");
                sb.AppendLine("goto again");
                sb.AppendLine(":gone");
                sb.AppendLine("del /f /q \"%~f0\" >nul 2>nul");
                File.WriteAllText(bat, sb.ToString(), Encoding.Default);
                Process.Start(new ProcessStartInfo("cmd.exe", "/c \"" + bat + "\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch (Exception) { }
        }
    }

    /// <summary>.lnk 用 WScript.Shell 建，C# 5 只能走反射。</summary>
    internal static class Shortcut
    {
        internal static bool Create(string lnkPath, string target, string workDir, string desc, string icon)
        {
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                if (t == null) return false;
                object shell = Activator.CreateInstance(t);
                object link = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type lt = link.GetType();
                lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { target });
                lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, link, new object[] { workDir });
                lt.InvokeMember("Description", BindingFlags.SetProperty, null, link, new object[] { desc });
                lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, link, new object[] { (icon ?? target) + ",0" });
                lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);
                return File.Exists(lnkPath);
            }
            catch (Exception) { return false; }
        }

        internal static void Delete(string lnkPath)
        {
            try { if (File.Exists(lnkPath)) File.Delete(lnkPath); } catch (Exception) { }
        }
    }

    /// <summary>五个页面的安装向导。</summary>
    internal sealed class SetupForm : Form
    {
        private readonly Options opt;
        private int page;

        private Panel pnlBody;
        private Label lblStep;
        private Button btnNext;
        private Button btnBack;
        private Button btnCancel;

        private TextBox txtInstall;
        private TextBox txtData;
        private CheckBox chkDesktop;
        private CheckBox chkStartMenu;
        private CheckBox chkLaunch;
        private ProgressBar bar;
        private Label lblDoing;

        public SetupForm(Options options)
        {
            opt = options ?? new Options();
            Text = Program.AppTitle + " 安装程序（" + Program.EditionName + "）";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ClientSize = new Size(620, 430);
            BackColor = Color.FromArgb(246, 247, 249);
            Font = new Font("Microsoft YaHei UI", 9f);
            Icon = Program.AppIcon;
            ShowIcon = true;
            DoubleBuffered = true;

            Panel head = new Panel();
            head.Dock = DockStyle.Top;
            head.Height = 86;
            head.BackColor = Color.FromArgb(23, 29, 39);
            Controls.Add(head);

            PictureBox logo = new PictureBox();
            logo.Image = Program.AppIcon != null ? Program.AppIcon.ToBitmap() : null;
            logo.SizeMode = PictureBoxSizeMode.Zoom;
            logo.SetBounds(24, 21, 44, 44);
            head.Controls.Add(logo);

            Label t1 = new Label();
            t1.Text = Program.AppCn;
            t1.ForeColor = Color.White;
            t1.Font = new Font("Microsoft YaHei UI", 15f, FontStyle.Bold);
            t1.AutoSize = true;
            t1.Location = new Point(82, 18);
            head.Controls.Add(t1);

            Label t2 = new Label();
            t2.Text = "BRANCH STUDIO · " + Program.EditionName;
            t2.ForeColor = Color.FromArgb(140, 152, 170);
            t2.Font = new Font("Microsoft YaHei UI", 8.5f);
            t2.AutoSize = true;
            t2.Location = new Point(84, 52);
            head.Controls.Add(t2);

            pnlBody = new Panel();
            pnlBody.SetBounds(0, 86, 620, 280);
            pnlBody.BackColor = Color.White;
            Controls.Add(pnlBody);

            lblStep = new Label();
            lblStep.SetBounds(24, 372, 240, 22);
            lblStep.ForeColor = Color.FromArgb(120, 128, 140);
            lblStep.BackColor = Color.Transparent;
            lblStep.BringToFront();
            Controls.Add(lblStep);
            lblStep.SendToBack();

            btnNext = MakeButton("下一步 >", 500);
            btnNext.Click += delegate { Next(); };
            Controls.Add(btnNext);

            btnBack = MakeButton("< 上一步", 392);
            btnBack.Enabled = false;
            btnBack.Click += delegate { Back(); };
            Controls.Add(btnBack);

            btnCancel = MakeButton("取消", 284);
            btnCancel.Click += delegate { Close(); };
            Controls.Add(btnCancel);

            AcceptButton = btnNext;
            CancelButton = btnCancel;
            ShowPage(0);
        }

        private Button MakeButton(string text, int x)
        {
            Button b = new Button();
            b.Text = text;
            b.SetBounds(x, 366, 100, 32);
            b.FlatStyle = FlatStyle.System;
            b.UseVisualStyleBackColor = true;
            b.Font = new Font("Microsoft YaHei UI", 9f);
            return b;
        }

        private string StepText(int index)
        {
            if (opt.Detected)
            {
                if (index == 1) return "位置 · 可改";
                if (index == 3) return "第 3 步，共 3 步";
                if (index >= 4) return "完成";
                return "第 " + (index == 0 ? 1 : 2) + " 步，共 3 步";
            }
            if (index >= 4) return "完成";
            return "第 " + (index + 1) + " 步，共 4 步";
        }

        private void ShowPage(int index)
        {
            page = index;
            pnlBody.Controls.Clear();
            btnBack.Enabled = index > 0 && index < 3;

            if (index == 0) PageWelcome();
            else if (index == 1) PageLocation();
            else if (index == 2) PageOptions();
            else if (index == 3) PageInstalling();
            else PageDone();
        }

        private Label Line(string text, int x, int y, int w, bool bold)
        {
            Label l = new Label();
            l.Text = text;
            l.SetBounds(x, y, w, 24);
            l.Font = new Font("Microsoft YaHei UI", bold ? 10.5f : 9f, bold ? FontStyle.Bold : FontStyle.Regular);
            l.ForeColor = Color.FromArgb(38, 44, 54);
            return l;
        }

        private Label Wrap(string text, int x, int y, int w, int h)
        {
            Label l = new Label();
            l.Text = text;
            l.SetBounds(x, y, w, h);
            l.ForeColor = Color.FromArgb(90, 98, 110);
            return l;
        }

        private void PageWelcome()
        {
            if (opt.Detected)
            {
                pnlBody.Controls.Add(Line("已经装过了，直接覆盖安装", 24, 22, 560, true));
                string ver = string.IsNullOrEmpty(opt.DetectedVersion) ? "旧版本" : "版本 " + opt.DetectedVersion;
                pnlBody.Controls.Add(Wrap(
                    "检测到这台机器上已装 Branch Studio（" + ver + "，" + Program.EditionName + "）。\r\n\r\n"
                    + "安装位置：" + opt.InstallDir + "\r\n"
                    + "剧本数据：" + opt.DataDir + "\r\n\r\n"
                    + "点「覆盖安装」就把新文件装回原来的位置，剧本、设置和导出的图都留着。",
                    24, 56, 566, 150));
                LinkLabel another = new LinkLabel();
                another.Text = "换个位置装…";
                another.SetBounds(24, 212, 140, 22);
                another.LinkColor = Color.FromArgb(58, 108, 196);
                another.LinkBehavior = LinkBehavior.HoverUnderline;
                another.Click += delegate { ShowPage(1); };
                pnlBody.Controls.Add(another);
                pnlBody.Controls.Add(Wrap("版本 " + Program.Version + " · 点「覆盖安装」继续。", 24, 240, 560, 24));
                lblStep.Text = StepText(0);
                btnNext.Text = "覆盖安装 >";
                return;
            }
            pnlBody.Controls.Add(Line("欢迎安装 " + Program.AppCn, 24, 22, 560, true));
            string intro = Program.WebEdition
                ? "这是「浏览器版」：只安装几个网页文件，双击用你自己的浏览器打开，\r\n"
                  + "不占系统资源，也不用装运行时。\r\n\r\n"
                  + "数据存在浏览器的本地存储里；想备份或搬走，用程序里的「导出 JSON」。"
                : "这是「独立版」：一个自带的窗口程序，双击就开，不用开浏览器。\r\n\r\n"
                  + "每个剧本存成一个 JSON 文件，放在你选的数据文件夹里；\r\n"
                  + "导出的图片也进那个文件夹的 exports 子目录。\r\n\r\n"
                  + "（需要系统里有 Microsoft Edge WebView2 运行时，Win10/11 一般自带。）";
            pnlBody.Controls.Add(Wrap(intro, 24, 56, 566, 160));
            pnlBody.Controls.Add(Wrap("版本 " + Program.Version + " · 点「下一步」继续。", 24, 230, 560, 24));
            lblStep.Text = StepText(0);
            btnNext.Text = "下一步 >";
        }

        private void PageLocation()
        {
            pnlBody.Controls.Add(Line(Program.WebEdition ? "选择安装位置" : "选择安装位置和数据位置", 24, 18, 560, true));

            pnlBody.Controls.Add(Wrap("程序安装到：", 24, 52, 560, 20));
            txtInstall = new TextBox();
            txtInstall.SetBounds(24, 74, 470, 26);
            txtInstall.Text = opt.InstallDir;
            pnlBody.Controls.Add(txtInstall);
            Button b1 = new Button();
            b1.Text = "浏览…";
            b1.SetBounds(504, 73, 80, 28);
            b1.FlatStyle = FlatStyle.System;
            b1.Click += delegate { PickFolder(txtInstall); };
            pnlBody.Controls.Add(b1);

            if (!Program.WebEdition)
            {
                pnlBody.Controls.Add(Wrap("剧本数据放在：", 24, 118, 560, 20));
                txtData = new TextBox();
                txtData.SetBounds(24, 140, 470, 26);
                txtData.Text = opt.DataDir;
                pnlBody.Controls.Add(txtData);
                Button b2 = new Button();
                b2.Text = "浏览…";
                b2.SetBounds(504, 139, 80, 28);
                b2.FlatStyle = FlatStyle.System;
                b2.Click += delegate { PickFolder(txtData); };
                pnlBody.Controls.Add(b2);

                pnlBody.Controls.Add(Wrap("默认放在「文档」里的 Branch Studio 文件夹。\r\n"
                    + "每个剧本一个 json 文件，想备份就整个文件夹拷走。", 24, 178, 560, 60));
            }
            else
            {
                pnlBody.Controls.Add(Wrap("浏览器版没有额外数据目录：剧本存在浏览器的本地存储里，\r\n"
                    + "导出文件走浏览器默认的下载文件夹。", 24, 118, 560, 60));
                pnlBody.Controls.Add(Wrap("如果系统不让写这个位置，安装时会自动退到用户目录，\r\n"
                    + "装完后窗口里也会显示实际位置。", 24, 190, 560, 50));
            }

            lblStep.Text = StepText(1);
        }

        private void PageOptions()
        {
            btnNext.Text = "安装";
            pnlBody.Controls.Add(Line("安装选项", 24, 18, 560, true));
            chkDesktop = new CheckBox();
            chkDesktop.Text = "创建桌面快捷方式";
            chkDesktop.SetBounds(28, 56, 400, 24);
            chkDesktop.Checked = true;
            pnlBody.Controls.Add(chkDesktop);

            chkStartMenu = new CheckBox();
            chkStartMenu.Text = "在开始菜单里放一个快捷方式";
            chkStartMenu.SetBounds(28, 86, 400, 24);
            chkStartMenu.Checked = true;
            pnlBody.Controls.Add(chkStartMenu);

            chkLaunch = new CheckBox();
            chkLaunch.Text = "安装完成后直接打开";
            chkLaunch.SetBounds(28, 116, 400, 24);
            chkLaunch.Checked = true;
            pnlBody.Controls.Add(chkLaunch);

            pnlBody.Controls.Add(Wrap(Program.WebEdition ? "另外会在「设置 → 应用」里登记一条，以后可以从那里卸载。" : "点击「安装」后，若此位置的编辑器正在运行，将先保存项目并正常退出。旧版本可能需要手动保存并关闭。", 28, 156, 540, 60));
            lblStep.Text = StepText(2);
        }

        private void PageInstalling()
        {
            pnlBody.Controls.Add(Line("正在安装…", 24, 22, 560, true));
            bar = new ProgressBar();
            bar.SetBounds(24, 60, 560, 22);
            bar.Minimum = 0;
            bar.Maximum = 100;
            pnlBody.Controls.Add(bar);

            lblDoing = new Label();
            lblDoing.Text = "准备…";
            lblDoing.SetBounds(24, 92, 560, 24);
            lblDoing.ForeColor = Color.FromArgb(90, 98, 110);
            pnlBody.Controls.Add(lblDoing);

            lblStep.Text = StepText(3);
            btnNext.Text = "安装中…";
            btnNext.Enabled = false;
            btnBack.Enabled = false;
            btnCancel.Enabled = false;

            Application.DoEvents();
            System.Threading.Thread.Sleep(120);

            try
            {
                for (;;) {
                try { Installer.Install(opt, delegate(string msg, int pct)
                {
                    if (IsDisposed) return;
                    lblDoing.Text = msg;
                    if (pct >= 0 && pct <= 100) bar.Value = pct;
                    Application.DoEvents();
                }); break; }
                catch (Installer.SetupPaused pause) {
                    if (MessageBox.Show(this,pause.Message,"安装已暂停",MessageBoxButtons.RetryCancel,MessageBoxIcon.Warning) == DialogResult.Retry) continue;
                    page = 4; Close(); return;
                }
                }
                if (!Program.WebEdition && opt.LaunchAfter && Installer.Warnings.Count == 0) { page = 4; Close(); return; }
                ShowPage(4);
            }
            catch (Exception ex)
            {
                try
                {
                    File.WriteAllText(Path.Combine(Path.GetTempPath(), "branchstudio-setup-error.txt"),
                        ex.ToString(), Encoding.UTF8);
                }
                catch (Exception) { }
                string extra = "";
                bool denied = ex is UnauthorizedAccessException;
                if (denied)
                {
                    extra = "\r\n\r\n可能是这个位置要管理员权限，或者程序还开着。"
                        + "\r\n要不要用管理员权限再装一次？";
                }
                DialogResult r = MessageBox.Show(this, "安装失败：\r\n" + ex.Message + extra, Program.AppTitle,
                    denied ? MessageBoxButtons.YesNo : MessageBoxButtons.OK,
                    denied ? MessageBoxIcon.Warning : MessageBoxIcon.Error);
                if (denied && r == DialogResult.Yes)
                {
                    if (Installer.RelaunchElevated(opt))
                    {
                        Close();
                        return;
                    }
                    MessageBox.Show(this, "提权没成功（可能是你点了「否」）。", Program.AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                Close();
            }
        }

        private void PageDone()
        {
            pnlBody.Controls.Add(Line("装好了", 24, 22, 560, true));
            string msg = Program.WebEdition
                ? "Branch Studio（浏览器版）已经装到：\r\n"
                  + opt.InstallDir + "\r\n\r\n"
                  + "以后点桌面上的「Branch Studio」就能打开。"
                : "Branch Studio 已经装到：\r\n"
                  + opt.InstallDir + "\r\n\r\n"
                  + "剧本会保存在：" + opt.DataDir;
            pnlBody.Controls.Add(Wrap(msg, 24, 58, 566, 110));
            pnlBody.Controls.Add(Wrap("要卸载：开始菜单里的「卸载 Branch Studio」，"
                + "或者「设置 → 应用」里找 Branch Studio。", 24, 176, 566, 40));

            if (Installer.Warnings.Count > 0)
            {
                pnlBody.Controls.Add(Wrap("注意：" + string.Join("；", Installer.Warnings.ToArray()),
                    24, 218, 566, 40));
            }

            lblStep.Text = "完成";
            btnNext.Text = "完成";
            btnNext.Enabled = true;
            btnBack.Enabled = false;
            btnCancel.Enabled = false;
        }

        private void Next()
        {
            if (page == 0 && opt.Detected)
            {
                ShowPage(2);
                return;
            }
            if (page == 1)
            {
                string dir = txtInstall.Text.Trim();
                if (dir.Length < 4) { MessageBox.Show(this, "安装位置太短了。"); return; }
#if !SAFE
                string fixedDir = Installer.DefaultDir();
                if (!Installer.CanPlaceProgram(dir))
                {
                    string tip = "这个位置放不了程序文件：\r\n" + dir +
                        "\r\n\r\n桌面、文档这些文件夹常被 Windows 的「受控文件夹访问」或 OneDrive 保护，" +
                        "普通程序往里写 .exe 会被拒绝（用管理员运行就能过，但没必要）。" +
                        "\r\n\r\n要不要改到默认位置？\r\n" + fixedDir;
                    if (MessageBox.Show(this, tip, Program.AppTitle,
                            MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                    {
                        dir = fixedDir;
                        txtInstall.Text = dir;
                    }
                }
#endif
                opt.InstallDir = dir;
                if (txtData != null)
                {
                    string data = txtData.Text.Trim();
                    if (data.Length < 4) { MessageBox.Show(this, "数据位置太短了。"); return; }
                    opt.DataDir = data;
                }
            }
            if (page == 2)
            {
                opt.DesktopIcon = chkDesktop.Checked;
                opt.StartMenuIcon = chkStartMenu.Checked;
                opt.LaunchAfter = chkLaunch.Checked;
            }
            if (page >= 4) { Close(); return; }
            ShowPage(page + 1);
        }

        private void Back()
        {
            if (page > 0) ShowPage(page - 1);
        }

        private void PickFolder(TextBox box)
        {
            using (FolderBrowserDialog d = new FolderBrowserDialog())
            {
                d.Description = "选一个文件夹";
                d.SelectedPath = box.Text;
                if (d.ShowDialog(this) == DialogResult.OK) box.Text = d.SelectedPath;
            }
        }
    }

    internal sealed class UninstallForm : Form
    {
        private readonly CheckBox chkData;
        private readonly Label lblDoing;
        private readonly ProgressBar bar;

        public UninstallForm()
        {
            Text = "卸载 " + Program.AppTitle;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ClientSize = new Size(520, 260);
            Font = new Font("Microsoft YaHei UI", 9f);
            Icon = Program.AppIcon;
            BackColor = Color.White;

            Label t = new Label();
            t.Text = "确定要卸载 " + Program.AppTitle + "（" + Program.EditionName + "）吗？";
            t.SetBounds(22, 20, 470, 26);
            t.Font = new Font("Microsoft YaHei UI", 10.5f, FontStyle.Bold);
            Controls.Add(t);

            chkData = new CheckBox();
            chkData.Text = "顺便删掉剧本数据（不可恢复！）";
            chkData.SetBounds(24, 60, 460, 24);
            Controls.Add(chkData);

            lblDoing = new Label();
            lblDoing.Text = "程序文件和快捷方式会被删除。";
            lblDoing.SetBounds(24, 92, 460, 24);
            lblDoing.ForeColor = Color.FromArgb(110, 118, 130);
            Controls.Add(lblDoing);

            bar = new ProgressBar();
            bar.SetBounds(24, 124, 470, 20);
            bar.Visible = false;
            Controls.Add(bar);

            Button ok = new Button();
            ok.Text = "卸载";
            ok.SetBounds(300, 200, 92, 32);
            ok.FlatStyle = FlatStyle.System;
            ok.Click += delegate { DoUninstall(); };
            Controls.Add(ok);

            Button no = new Button();
            no.Text = "取消";
            no.SetBounds(400, 200, 92, 32);
            no.FlatStyle = FlatStyle.System;
            no.DialogResult = DialogResult.Cancel;
            Controls.Add(no);

            AcceptButton = ok;
            CancelButton = no;
        }

        internal string TargetDir;
        internal string TargetData;
        internal bool UseTempCopy;

        private void DoUninstall()
        {
            if (UseTempCopy)
            {
                try
                {
                    Installer.SpawnUninstaller(TargetDir, TargetData, chkData.Checked);
                    MessageBox.Show(this, "已经卸载了。", Program.AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                catch (Exception ex)
                {
                    MessageBox.Show(this, "卸载时出错：\r\n" + ex.Message, Program.AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                Close();
                return;
            }
            bar.Visible = true;
            lblDoing.Text = "正在卸载…";
            Application.DoEvents();
            try
            {
                Installer.Uninstall(TargetDir, TargetData, chkData.Checked, delegate(string msg, int pct)
                {
                    if (IsDisposed) return;
                    lblDoing.Text = msg;
                    if (pct >= 0 && pct <= 100) bar.Value = pct;
                    Application.DoEvents();
                });
                MessageBox.Show(this, "已经卸载了。", Program.AppTitle,
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "卸载时出错：\r\n" + ex.Message, Program.AppTitle,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            Close();
        }
    }
}
