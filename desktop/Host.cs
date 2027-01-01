// 剧情分支编辑器 · 独立程序外壳（WinForms + WebView2）
// 页面资源全部内嵌在 exe 里，通过虚拟 https 源供给，双击即用，不依赖外部浏览器。
// 编译：见同目录 build.ps1（使用 .NET Framework 自带 csc，需 C# 5 语法）。

using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Diagnostics;
using System.Text;
using System.Web.Script.Serialization;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("剧情分支编辑器 · Branch Studio")]
[assembly: AssemblyProduct("Branch Studio")]
[assembly: AssemblyCompany("XDL")]
[assembly: AssemblyVersion("1.2.65.0")]
[assembly: AssemblyFileVersion("1.2.65.0")]

namespace BranchStudio
{
    internal static class Program
    {
        internal const string AppName = "剧情分支编辑器";
        internal const string AppTitle = "剧情分支编辑器 · Branch Studio";
        internal const string BaseUrl = "https://branchstudio.app/";

        [STAThread]
        private static void Main(string[] args)
        {
            bool created;
            using (Mutex mutex = new Mutex(true, "BranchStudio-SingleInstance-9f3a", out created))
            {
                if (!created && Array.IndexOf(args, "--after-update") >= 0)
                {
                    try { created = mutex.WaitOne(30000); }
                    catch (AbandonedMutexException) { created = true; }
                }
                if (!created)
                {
                    MessageBox.Show(
                        "剧情分支编辑器已经在运行了。\r\n如果找不到窗口，看一眼任务栏。",
                        AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }

#if DAV_PREVIEW
                try { Native.PreparePreview(); }
                catch { MessageBox.Show("无法创建隔离测试目录，请将试用程序放在可写文件夹中。未打开正式数据。", AppTitle); return; }
#endif
                Native.Prepare();
                try { Environment.CurrentDirectory = Native.CacheDir(); } catch (Exception) { }
                AppDomain.CurrentDomain.AssemblyResolve += ResolveManaged;

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += OnThreadException;
                AppDomain.CurrentDomain.UnhandledException += OnUnhandledException;
                try
                {
                    Application.Run(new MainForm(args));
                }
                catch (Exception ex)
                {
                    MessageBox.Show("程序启动失败：\r\n" + ex.Message, AppTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                GC.KeepAlive(mutex);
                mutex.ReleaseMutex();
            }
        }

        private static void OnThreadException(object sender, ThreadExceptionEventArgs e)
        {
            ShowFatal(e.Exception);
        }

        private static void OnUnhandledException(object sender, UnhandledExceptionEventArgs e)
        {
            ShowFatal(e.ExceptionObject as Exception);
        }

        private static void ShowFatal(Exception ex)
        {
            string text = ex == null ? "未知错误" : (ex.Message + "\r\n\r\n" + ex.GetType().Name);
            MessageBox.Show("出了点问题：\r\n" + text + "\r\n\r\n如果反复出现，重启程序试试。",
                AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        // 把内嵌的 WebView2 托管库在需要时加载进来
        private static Assembly ResolveManaged(object sender, ResolveEventArgs e)
        {
            string simple = new AssemblyName(e.Name).Name;
            string res = null;
            if (simple == "Microsoft.Web.WebView2.Core") res = "lib.Core.dll";
            else if (simple == "Microsoft.Web.WebView2.WinForms") res = "lib.WinForms.dll";
            if (res == null) return null;
            byte[] bytes = Native.ReadResource(res);
            return bytes == null ? null : Assembly.Load(bytes);
        }
    }

    // 文件读写：项目存「文档\Branch Studio\projects」，导出存 exports（可在程序里改）
    internal static class DataStore
    {
        internal static string CurrentDownloadFolder = "general";
        // 容纳 8 MiB 图片的 Base64 消息；更大的文件由 WebView2 直接下载。
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };

        internal static string DataDir { get { return Native.DocsDir(); } }
        internal static string ProjectsDir { get { return Path.Combine(DataDir, "projects"); } }
        internal static string SettingFile { get { return Path.Combine(DataDir, "settings.txt"); } }

        internal static string ExportsDir
        {
            get
            {
                string custom = ReadSetting("exportsDir");
                if (!string.IsNullOrEmpty(custom))
                {
                    try { Directory.CreateDirectory(custom); return custom; }
                    catch (Exception) { }
                }
                return Path.Combine(DataDir, "exports");
            }
        }

        // settings.txt 就是几行 key=value，够用
        internal static string ReadSetting(string key)
        {
            try
            {
                if (!File.Exists(SettingFile)) return null;
                string[] lines = File.ReadAllLines(SettingFile, Encoding.UTF8);
                foreach (string line in lines)
                {
                    int at = line.IndexOf('=');
                    if (at <= 0) continue;
                    if (string.Equals(line.Substring(0, at).Trim(), key, StringComparison.OrdinalIgnoreCase))
                    {
                        return line.Substring(at + 1).Trim();
                    }
                }
            }
            catch (Exception) { }
            return null;
        }

        internal static void WriteSetting(string key, string value)
        {
            try
            {
                Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                if (File.Exists(SettingFile))
                {
                    string[] lines = File.ReadAllLines(SettingFile, Encoding.UTF8);
                    foreach (string line in lines)
                    {
                        int at = line.IndexOf('=');
                        if (at <= 0) continue;
                        map[line.Substring(0, at).Trim()] = line.Substring(at + 1).Trim();
                    }
                }
                map[key] = value ?? "";
                List<string> output = new List<string>();
                foreach (KeyValuePair<string, string> kv in map)
                {
                    if (!string.IsNullOrEmpty(kv.Key)) output.Add(kv.Key + "=" + kv.Value);
                }
                Directory.CreateDirectory(DataDir);
                File.WriteAllLines(SettingFile, output.ToArray(), new UTF8Encoding(false));
            }
            catch (Exception) { }
        }

        internal static Dictionary<string, object> Parse(string text)
        {
            if (string.IsNullOrEmpty(text)) return new Dictionary<string, object>();
            object raw = Json.DeserializeObject(text);
            Dictionary<string, object> dict = raw as Dictionary<string, object>;
            return dict ?? new Dictionary<string, object>();
        }

        internal static string Str(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return "";
            return Convert.ToString(dict[key]);
        }

        internal static long Num(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return 0;
            try { return Convert.ToInt64(dict[key]); }
            catch (Exception) { return 0; }
        }

        internal static Dictionary<string, object> Dict(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key)) return new Dictionary<string, object>();
            return dict[key] as Dictionary<string, object> ?? new Dictionary<string, object>();
        }

        internal static string Reply(string id, bool ok, object data, string error)
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["id"] = id ?? "";
            r["ok"] = ok;
            r["data"] = data;
            if (!ok) r["error"] = error ?? "未知错误";
            return Json.Serialize(r);
        }

        internal static string SafeId(string id)
        {
            StringBuilder sb = new StringBuilder();
            foreach (char c in (id ?? ""))
            {
                if (char.IsLetterOrDigit(c) || c == '-' || c == '_' || c == '.') sb.Append(c);
            }
            string s = sb.ToString();
            return s.Length == 0 ? "project" : s;
        }

        internal static string SafeName(string name)
        {
            string bad = "\\/:*?\"<>|";
            StringBuilder sb = new StringBuilder();
            foreach (char c in (name ?? ""))
            {
                sb.Append(bad.IndexOf(c) >= 0 ? '_' : c);
            }
            string s = sb.ToString().Trim();
            if (s.Length == 0) s = "branch-studio-export";
            if (s.Length > 90) s = s.Substring(0, 90);
            return s;
        }

        internal static string Available(string dir, string name)
        {
            string baseName = Path.GetFileNameWithoutExtension(name);
            string ext = Path.GetExtension(name);
            string path = Path.Combine(dir, name);
            int i = 2;
            while (File.Exists(path) && i < 999)
            {
                path = Path.Combine(dir, baseName + " (" + i + ")" + ext);
                i++;
            }
            return path;
        }

        internal static object Handle(string cmd, Dictionary<string, object> args)
        {
            if (cmd == "info")
            {
                Dictionary<string, object> info = new Dictionary<string, object>();
                info["app"] = "Branch Studio";
#if DAV_PREVIEW
                info["davPreview"] = true;
#endif
                info["dataDir"] = DataDir;
                info["projectsDir"] = ProjectsDir;
                info["exportsDir"] = ExportsDir;
                string upgrade=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"branch-upgrade.txt");
                if(File.Exists(upgrade)) info["upgrade"]=File.ReadAllText(upgrade).Trim();
                return info;
            }
            if(cmd=="ackUpgrade") {
                string upgrade=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"branch-upgrade.txt");
                if(File.Exists(upgrade) && File.ReadAllText(upgrade).Trim()==Str(args,"version")) File.Delete(upgrade);
                return null;
            }
            if (cmd == "list") return ListProjects();
            if (cmd == "read") return ReadProject(Str(args, "id"));
            if (cmd == "write") { WriteProject(Str(args, "id"), Str(args, "text")); return null; }
            if (cmd == "trash" || cmd == "remove") return TrashProject(Str(args, "id"),Num(args,"days"));
            if (cmd == "erase") {
                string id=Str(args,"id"), path=ProjectPath(id);
                if(!Plain(ProjectsDir) || FindTrash(id)!=null || !MatchesProject(path,id)) throw new IOException("项目状态已变化");
                RememberTrash(); File.Delete(path); return null;
            }
            if (cmd == "restore") { RestoreProject(Str(args, "id")); return null; }
            if (cmd == "purge") return PurgeProjects();
            if (cmd == "hasHistory") return File.Exists(HistoryFile) || System.Linq.Enumerable.Any(TrashFiles());
            if (cmd == "setDownloadFolder") { CurrentDownloadFolder=ExportLeaf(Str(args,"id"),Str(args,"folder"),null); return null; }
            if (cmd == "save") return SaveExport(Str(args, "name"), Str(args, "text"), Str(args, "base64"), ExportLeaf(Str(args,"projectId"),Str(args,"projectFolder"),null));
            if (cmd == "chooseExportDir")
            {
                Dictionary<string, object> r = new Dictionary<string, object>();
                r["exportsDir"] = ChooseExportDir();
                return r;
            }
            if (cmd == "openDir") { OpenDir(Str(args, "which")); return null; }
            throw new Exception("不认识的命令：" + cmd);
        }

        // Same UI thread as write/trash. Reject stale plans and protect the preceding file before replacement.
        internal static object DavLocal(string cmd,Dictionary<string,object> args)
        {
            string id=Str(args,"id");
            if(!DavBridge.ValidId(id)) throw new IOException("项目编号不合法。");
            Directory.CreateDirectory(ProjectsDir);
            if(!Plain(ProjectsDir) || FindTrash(id)!=null) throw new IOException("项目已移入回收站或目录不可用。");
            string path=ProjectPath(id);
            if(File.Exists(path) && (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) throw new IOException("项目路径不可用。");
            string raw=File.Exists(path)?File.ReadAllText(path,Encoding.UTF8):null;
            string revision=raw==null?"":DavBridge.Hash(raw);
            if(cmd=="davLocal") return new { text=raw,revision=revision };
            if(!args.ContainsKey("expected") || revision!=Str(args,"expected")) throw new IOException("本地内容已变化，稍后重新同步。");
            // Same compare-and-move guard as a cloud replacement; never permanently erase a local project.
            if(cmd=="davRecycle" && raw!=null) return TrashProject(id,Num(args,"days"));
            if(cmd!="davApply") throw new IOException("项目已不存在。");
            string text=Str(args,"text"); var doc=Parse(text);
            if(Str(doc,"id")!=id || Num(doc,"version")!=2 || !doc.ContainsKey("nodes") || !(doc["nodes"] is object[]) || !doc.ContainsKey("edges") || !(doc["edges"] is object[])) throw new IOException("项目格式不正确。");
            if(raw!=null) {
                string backup=Path.Combine(DataDir,".dav-backups",id);
                Directory.CreateDirectory(backup);
                if(!Plain(backup) || !Plain(Path.GetDirectoryName(backup))) throw new IOException("备份目录不可用。");
                string file=Path.Combine(backup,DateTime.UtcNow.ToString("yyyyMMdd-HHmmssfff")+"-"+Guid.NewGuid().ToString("N")+".json");
                File.Copy(path,file,false);
                if(DavBridge.Hash(File.ReadAllText(file,Encoding.UTF8))!=revision) throw new IOException("备份校验失败，未写入项目。");
            }
            WriteProject(id,text); return true;
        }

        private static string ProjectPath(string id)
        {
            string safe=SafeId(id);
            if(String.IsNullOrEmpty(id) || safe!=id) throw new Exception("项目 id 无效");
            string direct=Path.Combine(ProjectsDir,safe+".json");
            if(File.Exists(direct)) return direct;
            foreach(string d in Directory.GetDirectories(ProjectsDir)) {
                if(!Plain(d) || File.Exists(Path.Combine(d,".branch-export-owner"))) continue;
                string candidate=Path.Combine(d,safe+".json");
                if(File.Exists(candidate)) return candidate;
            }
            return direct;
        }
        private static List<Dictionary<string, object>> ListProjects()
        {
            List<Dictionary<string, object>> list=new List<Dictionary<string, object>>();
            Directory.CreateDirectory(ProjectsDir);
            foreach(var entry in TrashFiles()) AddProject(list,entry.Path,entry.DeletedAt,entry.Days);
            foreach(string d in ProjectDirs())
                foreach(string f in Directory.GetFiles(d,"*.json")) AddProject(list,f,0);
            list.Sort(delegate(Dictionary<string, object> a,Dictionary<string, object> b){return Convert.ToInt64(b["updatedAt"]).CompareTo(Convert.ToInt64(a["updatedAt"]));});
            return list;
        }
        private static void AddProject(List<Dictionary<string, object>> list,string f,long deletedAt,long days=30)
        {
            try {
                if((File.GetAttributes(f)&FileAttributes.ReparsePoint)!=0) return;
                Dictionary<string, object> raw=Parse(File.ReadAllText(f,Encoding.UTF8));
                string id=Str(raw,"id");
                string stem=Path.GetFileNameWithoutExtension(f);
                if(deletedAt!=0) stem=Path.GetFileNameWithoutExtension(stem);
                if(String.IsNullOrEmpty(id) && raw.ContainsKey("nodes")) id=stem;
                if(String.IsNullOrEmpty(id) || id!=stem || SafeId(id)!=id) return;
                if(list.Exists(delegate(Dictionary<string, object> x){return Str(x,"id")==id;})) return;
                Dictionary<string, object> m=new Dictionary<string, object>();
                if(deletedAt!=0) { m["deletedAt"]=deletedAt; m["days"]=days; }
                m["id"]=id; m["title"]=String.IsNullOrEmpty(Str(raw,"title"))?"未命名剧本":Str(raw,"title");
                m["updatedAt"]=Num(raw,"updatedAt"); m["folder"]=Path.GetFileName(Path.GetDirectoryName(f));
                object nodes=raw.ContainsKey("nodes")?raw["nodes"]:null, edges=raw.ContainsKey("edges")?raw["edges"]:null;
                m["nodes"]=(nodes is object[])?((object[])nodes).Length:0; m["edges"]=(edges is object[])?((object[])edges).Length:0; list.Add(m);
            } catch(Exception) { }
        }
        private static Dictionary<string, object> ReadProject(string id)
        {
            string path=ProjectPath(id); if(!File.Exists(path)) throw new Exception("找不到项目文件："+SafeId(id)+".json");
            return Parse(File.ReadAllText(path,Encoding.UTF8));
        }
        private static void MoveFolder(string from,string to)
        {
            if(from==to) return;
            if(!String.Equals(from,to,StringComparison.OrdinalIgnoreCase)) { Directory.Move(from,to); return; }
            string tmp=from+"."+Guid.NewGuid().ToString("N");
            Directory.Move(from,tmp);
            try { Directory.Move(tmp,to); } catch { Directory.Move(tmp,from); throw; }
        }
        private static bool Plain(string dir) { return Directory.Exists(dir) && (File.GetAttributes(dir)&FileAttributes.ReparsePoint)==0; }
        private static bool LegacyExport(string dir,string title,string id)
        {
            if(!Plain(dir)||File.Exists(Path.Combine(dir,".branch-export-owner"))||File.Exists(Path.Combine(dir,".branch-owner"))) return false;
            string pattern="^"+System.Text.RegularExpressions.Regex.Escape(title)+@"(?: \(\d+\))?\.(png|svg|json)$";
            bool found=false;
            foreach(string f in Directory.GetFiles(dir)) {
                if(!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(f),pattern,System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;
                if(Path.GetExtension(f).ToLowerInvariant()==".json" && Str(Parse(File.ReadAllText(f)),"id")!=id) return false;
                found=true;
            }
            return found;
        }
        private static string ExportLeaf(string id,string title,string previous)
        {
            string root=ExportsDir, leaf=SafeName(title).TrimEnd(' ','.'), src=null;
            if(String.IsNullOrEmpty(id)||SafeId(id)!=id||leaf.Length==0) throw new IOException("无效项目");
            if(!Directory.Exists(root)) { if(previous!=null) return null; Directory.CreateDirectory(root); }
            const string marker=".branch-export-owner";
            foreach(string d in Directory.GetDirectories(root)) {
                string m=Path.Combine(d,marker);
                if(Plain(d) && File.Exists(m) && File.ReadAllText(m)==id) { src=d; break; }
            }
            if(src==null) {
                string legacy=previous??leaf, candidate=Path.Combine(root,legacy);
                if(LegacyExport(candidate,legacy,id) && !ListProjects().Exists(p=>Str(p,"id")!=id && String.Equals(Str(p,"folder"),legacy,StringComparison.OrdinalIgnoreCase))) src=candidate;
            }
            if(src==null && previous!=null) return null;
            string dest=Path.Combine(root,leaf);
            for(int n=2; !String.Equals(src,dest,StringComparison.OrdinalIgnoreCase) && (Directory.Exists(dest)||File.Exists(dest));n++) dest=Path.Combine(root,leaf+" ("+n+")");
            if(src==null) Directory.CreateDirectory(dest);
            string owner=Path.Combine(src??dest,marker);
            if(!File.Exists(owner)) using(var w=new StreamWriter(new FileStream(owner,FileMode.CreateNew,FileAccess.Write),new UTF8Encoding(false))) w.Write(id);
            if(src!=null) MoveFolder(src,dest);
            return Path.GetFileName(dest);
        }
        private static void WriteProject(string id,string text)
        {
            if(String.IsNullOrEmpty(id) || SafeId(id)!=id) throw new Exception("项目 id 无效");
            Directory.CreateDirectory(ProjectsDir);
            if(FindTrash(id)!=null) throw new IOException("项目在回收站中，请先还原");
            Dictionary<string,object> raw=Parse(text??"{}"); string desired=SafeName(Str(raw,"_folder"));
            if(Str(raw,"id")!=id) throw new IOException("项目 id 不匹配");
            if(desired=="branch-studio-export") desired=SafeName(Str(raw,"title"));
            desired=desired.TrimEnd(' ','.');
            if(desired.Length==0) throw new IOException("文件夹名称无效");
            string old=ProjectPath(id), dir=ProjectsDir;
            string oldDir=File.Exists(old)?Path.GetDirectoryName(old):"";
            bool oldOwned=File.Exists(Path.Combine(oldDir,".branch-owner")) && File.ReadAllText(Path.Combine(oldDir,".branch-owner"),Encoding.UTF8)==id;
            if(File.Exists(old) && oldDir!=ProjectsDir && String.IsNullOrEmpty(desired)) dir=oldDir;
            if(!String.IsNullOrEmpty(desired)) dir=Path.Combine(ProjectsDir,desired);
            if(File.Exists(old) && String.Equals(oldDir,dir,StringComparison.OrdinalIgnoreCase)) dir=oldDir;
            else if(!String.IsNullOrEmpty(desired) && oldOwned) {
                string oldName=Path.GetFileName(oldDir), suffix=oldName.StartsWith(desired+" (",StringComparison.OrdinalIgnoreCase) && oldName.EndsWith(")")?oldName.Substring(desired.Length+2,oldName.Length-desired.Length-3):"";
                int parsed; if(String.Equals(oldName,desired,StringComparison.OrdinalIgnoreCase) || (Int32.TryParse(suffix,out parsed) && parsed>=2)) dir=oldDir;
            }
            if((Directory.Exists(dir)||File.Exists(dir)) && !String.Equals(dir,oldDir,StringComparison.OrdinalIgnoreCase)) {
                string stem=String.IsNullOrEmpty(desired)?"未命名剧本":desired;
                for(int n=2; Directory.Exists(dir)||File.Exists(dir); n++) {
                    string owner=Path.Combine(dir,".branch-owner");
                    if(File.Exists(owner) && File.ReadAllText(owner,Encoding.UTF8)==id) break;
                    dir=Path.Combine(ProjectsDir,stem+" ("+n+")");
                }
            }
            string previous=oldDir==ProjectsDir?"":Path.GetFileName(oldDir);
            if(oldOwned && previous!="" && Plain(oldDir)) {
                if(String.Equals(previous,desired,StringComparison.OrdinalIgnoreCase)) dir=Path.Combine(ProjectsDir,desired);
                if(dir!=oldDir && (!Directory.Exists(dir)||String.Equals(dir,oldDir,StringComparison.OrdinalIgnoreCase))) {
                    MoveFolder(oldDir,dir);
                    old=Path.Combine(dir,id+".json");
                }
            }
            Directory.CreateDirectory(dir);
            string path=Path.Combine(dir,id+".json"),tmp=path+".tmp";
            File.WriteAllText(tmp,text??"{}",new UTF8Encoding(false));
            if(File.Exists(path)) File.Replace(tmp,path,null); else File.Move(tmp,path);
            string marker=Path.Combine(dir,".branch-owner");
            if(!File.Exists(marker)) File.WriteAllText(marker,id,new UTF8Encoding(false));
            if(File.Exists(old) && !String.Equals(old,path,StringComparison.OrdinalIgnoreCase)) {
                File.Delete(old);
                if(oldOwned) { string oldMarker=Path.Combine(oldDir,".branch-owner"); if(File.Exists(oldMarker)) File.Delete(oldMarker); }
                if(oldDir!=ProjectsDir && Directory.Exists(oldDir) && Directory.GetFileSystemEntries(oldDir).Length==0) Directory.Delete(oldDir);
            }
            if(previous!="" && previous!=Path.GetFileName(dir)) ExportLeaf(id,desired,previous);
        }
        // 原地重命名，保留原始字节和附件。只认专用后缀，不信任导入 JSON 中的 deletedAt。
        private const string TrashSuffix=".branch-trash";
        private static string HistoryFile { get { return Path.Combine(DataDir,".branch-trash-history"); } }
        private static long NowMs() { return (DateTime.UtcNow.Ticks-621355968000000000L)/TimeSpan.TicksPerMillisecond; }
        private sealed class TrashEntry { internal string Id, Path; internal long DeletedAt, Days; }
        private static IEnumerable<string> ProjectDirs()
        {
            if(!Plain(ProjectsDir)) yield break;
            yield return ProjectsDir;
            foreach(string d in Directory.GetDirectories(ProjectsDir))
                if(Plain(d) && !File.Exists(Path.Combine(d,".branch-export-owner"))) yield return d;
        }
        private static IEnumerable<TrashEntry> TrashFiles()
        {
            foreach(string dir in ProjectDirs())
            foreach(string path in Directory.GetFiles(dir,"*"+TrashSuffix)) {
                if(Path.GetExtension(path)!=TrashSuffix || (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) continue;
                string stem=Path.GetFileNameWithoutExtension(path), id=Path.GetFileNameWithoutExtension(stem);
                if(id.Length==0 || stem.Length<=id.Length+1 || SafeId(id)!=id) continue;
                string[] parts=stem.Substring(id.Length+1).Split('-');
                long ms, days=30;
                if(parts.Length>2 || !Int64.TryParse(parts[0],out ms) || ms<=0 || parts[0]!=ms.ToString()) continue;
                if(parts.Length==2 && (!Int64.TryParse(parts[1],out days) || days<1 || days>36500 || parts[1]!=days.ToString())) continue;
                yield return new TrashEntry { Id=id, Path=path, DeletedAt=ms, Days=days };
            }
        }
        private static TrashEntry FindTrash(string id)
        {
            foreach(var entry in TrashFiles()) if(String.Equals(entry.Id,id,StringComparison.OrdinalIgnoreCase)) return entry;
            return null;
        }
        private static bool MatchesProject(string path,string id)
        {
            if(!File.Exists(path) || (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) return false;
            var raw=Parse(File.ReadAllText(path,Encoding.UTF8));
            return Str(raw,"id")==id || (String.IsNullOrEmpty(Str(raw,"id")) && raw.ContainsKey("nodes") && raw["nodes"] is object[]);
        }
        private static void RememberTrash()
        {
            if(!File.Exists(HistoryFile)) using(new FileStream(HistoryFile,FileMode.CreateNew,FileAccess.Write)) { }
        }
        private static long TrashProject(string id,long days)
        {
            string path=ProjectPath(id);
            var existing=FindTrash(id);
            if(existing!=null) return existing.DeletedAt;
            if(!Plain(ProjectsDir) || !MatchesProject(path,id)) throw new IOException("找不到匹配的项目文件");
            long ms=NowMs();
            if(days<1 || days>36500) days=30;
            string target=Path.Combine(Path.GetDirectoryName(path),id+"."+ms+(days==30?"":"-"+days)+TrashSuffix);
            File.Move(path,target);
            try { RememberTrash(); } catch { File.Move(target,path); throw; }
            return ms;
        }
        private static void RestoreProject(string id)
        {
            if(File.Exists(ProjectPath(id))) throw new IOException("已存在同 ID 项目，无法覆盖");
            var entry=FindTrash(id);
            if(entry==null || !MatchesProject(entry.Path,id)) throw new IOException("找不到匹配的回收站项目");
            if(entry.DeletedAt<=NowMs()-entry.Days*86400000) throw new IOException("已超过保留期限");
            RememberTrash();
            File.Move(entry.Path,Path.Combine(Path.GetDirectoryName(entry.Path),id+".json"));
        }
        private static int PurgeProjects()
        {
            long now=NowMs();
            int count=0;
            foreach(var entry in TrashFiles()) {
                if(entry.DeletedAt>now-entry.Days*86400000) continue;
                try { if(!MatchesProject(entry.Path,entry.Id)) continue; }
                catch(ArgumentException) { continue; }
                catch(InvalidOperationException) { continue; }
                RememberTrash();
                File.Delete(entry.Path);
                count++;
            }
            return count;
        }

        private static Dictionary<string, object> SaveExport(string name, string text, string base64, string projectFolder)
        {
            string dir = Path.Combine(ExportsDir, SafeName(projectFolder));
            Directory.CreateDirectory(dir);
            string path = Available(dir, SafeName(name));
            if (!string.IsNullOrEmpty(base64))
            {
                File.WriteAllBytes(path, Convert.FromBase64String(base64));
            }
            else
            {
                File.WriteAllText(path, text ?? "", new UTF8Encoding(false));
            }
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["path"] = path;
            return r;
        }

        private static string ChooseExportDir()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择导出文件的保存位置";
                dlg.ShowNewFolderButton = true;
                try { dlg.SelectedPath = ExportsDir; } catch (Exception) { }
                if (dlg.ShowDialog() != DialogResult.OK) return ExportsDir;
                WriteSetting("exportsDir", dlg.SelectedPath);
                return dlg.SelectedPath;
            }
        }

        private static void OpenDir(string which)
        {
            string dir = string.Equals(which, "exports", StringComparison.OrdinalIgnoreCase) ? ExportsDir : DataDir;
            try
            {
                Directory.CreateDirectory(dir);
                Process.Start("explorer.exe", "\"" + dir + "\"");
            }
            catch (Exception) { }
        }
    }

    internal static class Native
    {
        [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadLibraryW(string path);

        private static bool prepared;

        // WebView2 需要 exe 旁边（或 PATH 里）有 WebView2Loader.dll；
        // 这里把它从资源里解到本地目录再手动加载，做到单文件。
        internal static void Prepare()
        {
            if (prepared) return;
            prepared = true;
            try
            {
                string dir = Path.Combine(LocalDir(), "bin");
                Directory.CreateDirectory(dir);
                string dll = Path.Combine(dir, "WebView2Loader.dll");
                byte[] bytes = ReadResource("native.WebView2Loader.dll");
                if (bytes != null)
                {
                    bool need = true;
                    if (File.Exists(dll) && new FileInfo(dll).Length == bytes.Length) need = false;
                    if (need) File.WriteAllBytes(dll, bytes);
                    LoadLibraryW(dll);
                }
            }
            catch (Exception)
            {
                // 静默：WebView2 也可能自己从系统里找到 loader
            }
        }

        private static string cacheDir;

        // 程序自己的缓存（WebView2 用户数据、日志、窗口位置），不放进文档
        internal static string CacheDir()
        {
            if (cacheDir != null) return cacheDir;

            // 这里必须真写一下试试：CreateDirectory 在某些受限环境下不会抛异常，
            // 但后面 WebView2 往这个目录里建子目录时会被拒绝。
            List<string> candidates = new List<string>();
            try
            {
                candidates.Add(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BranchStudio"));
            }
            catch (Exception) { }
            candidates.Add(Path.Combine(LocalDir(), "cache"));
            candidates.Add(Path.Combine(Path.GetTempPath(), "BranchStudio"));

            foreach (string dir in candidates)
            {
                if (Writable(dir))
                {
                    cacheDir = dir;
                    return dir;
                }
            }

            cacheDir = Path.Combine(Path.GetTempPath(), "BranchStudio");
            try { Directory.CreateDirectory(cacheDir); } catch (Exception) { }
            return cacheDir;
        }

        private static string docsDir;

#if DAV_PREVIEW
        // Isolate both project files and WebView2 storage, without falling back to real data.
        internal static void PreparePreview()
        {
            dataRoot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"WebDAV-TestData");
            docsDir = Path.Combine(dataRoot,"data");
            cacheDir = Path.Combine(dataRoot,"cache");
            Directory.CreateDirectory(Path.Combine(docsDir,"projects"));
            Directory.CreateDirectory(Path.Combine(docsDir,"exports"));
            Directory.CreateDirectory(cacheDir);
            if (!Writable(cacheDir) || !Writable(docsDir)) throw new IOException();
        }
#endif

        // 剧本和导出文件：文档\Branch Studio
        internal static string DocsDir()
        {
            if (docsDir != null) return docsDir;
            List<string> candidates = new List<string>();

            // 安装程序会写一个 datadir.txt（就在 exe 旁边），里面是用户在安装时选的数据目录
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
                string cfg = Path.Combine(exeDir, "datadir.txt");
                if (File.Exists(cfg))
                {
                    string custom = File.ReadAllText(cfg).Trim().Trim('"');
                    if (custom.Length > 0) candidates.Add(custom);
                }
            }
            catch (Exception) { }

            try
            {
                string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                if (!string.IsNullOrEmpty(docs)) candidates.Add(Path.Combine(docs, "Branch Studio"));
            }
            catch (Exception) { }
            candidates.Add(Path.Combine(CacheDir(), "data"));
            foreach (string dir in candidates)
            {
                if (Writable(dir)) { docsDir = dir; break; }
            }
            if (docsDir == null)
            {
                docsDir = Path.Combine(Path.GetTempPath(), "Branch Studio");
                try { Directory.CreateDirectory(docsDir); } catch (Exception) { }
            }
            foreach (string sub in new string[] { "projects", "exports" })
            {
                try { Directory.CreateDirectory(Path.Combine(docsDir, sub)); } catch (Exception) { }
            }
            return docsDir;
        }

        private static string dataRoot;

        // 数据目录：优先放在 exe 旁边（绿色版，拷走就能带走剧本），
        // 不行就退到 %LOCALAPPDATA%，再不行退到临时目录。
        internal static string LocalDir()
        {
            if (dataRoot != null) return dataRoot;

            string exeDir = null;
            try { exeDir = Path.GetDirectoryName(Application.ExecutablePath); } catch (Exception) { }

            List<string> candidates = new List<string>();
            if (!string.IsNullOrEmpty(exeDir))
            {
                candidates.Add(Path.Combine(exeDir, "BranchStudio-data"));
            }
            candidates.Add(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BranchStudio"));
            candidates.Add(Path.Combine(Path.GetTempPath(), "BranchStudio"));

            foreach (string dir in candidates)
            {
                if (Writable(dir))
                {
                    dataRoot = dir;
                    return dir;
                }
            }

            dataRoot = Path.Combine(Path.GetTempPath(), "BranchStudio");
            try { Directory.CreateDirectory(dataRoot); } catch (Exception) { }
            return dataRoot;
        }

        private static bool Writable(string dir)
        {
            try
            {
                Directory.CreateDirectory(dir);
                string probe = Path.Combine(dir, ".write-test");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return true;
            }
            catch (Exception)
            {
                return false;
            }
        }

        internal static byte[] ReadResource(string name)
        {
            Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream == null) return null;
            using (stream)
            {
                byte[] buffer = new byte[stream.Length];
                int offset = 0;
                while (offset < buffer.Length)
                {
                    int read = stream.Read(buffer, offset, buffer.Length - offset);
                    if (read <= 0) break;
                    offset += read;
                }
                if (offset == buffer.Length) return buffer;
                byte[] trimmed = new byte[offset];
                Array.Copy(buffer, trimmed, offset);
                return trimmed;
            }
        }
    }

    internal static class DesktopUpdate
    {
        const string Asset = "BranchStudio-Setup-Auto.exe";
        const string Root = "https://github.com/XDL1109/branch-studio/releases/download/";
        internal static bool ValidTag(string tag) {
            if (!System.Text.RegularExpressions.Regex.IsMatch(tag, @"\Av?[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z")) return false;
            Version v;
            return Version.TryParse(tag.TrimStart('v') + ".0", out v) && v > Assembly.GetExecutingAssembly().GetName().Version;
        }
        static byte[] Fetch(string url, int limit) {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "BranchStudio-Updater";
            request.Timeout = 30000; request.ReadWriteTimeout = 20000;
            using (WebResponse response = request.GetResponse())
            using (Stream input = response.GetResponseStream())
            using (MemoryStream data = new MemoryStream()) {
                if (response.ResponseUri.Scheme != "https") throw new InvalidDataException("非安全下载地址");
                byte[] chunk = new byte[65536]; int n;
                while ((n = input.Read(chunk, 0, chunk.Length)) > 0) {
                    if (data.Length + n > limit) throw new InvalidDataException("下载文件过大");
                    data.Write(chunk, 0, n);
                }
                return data.ToArray();
            }
        }
        internal static void Verify(byte[] bytes, byte[] signature, string current) {
            using (var cert = new X509Certificate2(X509Certificate.CreateFromSignedFile(current)))
            using (var rsa = cert.GetRSAPublicKey()) {
                if (rsa == null || !rsa.VerifyData(bytes, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                    throw new InvalidDataException("安装包签名校验失败，已停止更新");
            }
        }
        internal static string Download(string tag, string digest, out byte[] signature) {
            if (!ValidTag(tag)) throw new InvalidDataException("仅可安装更高的正式版本");
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            string url = Root + tag + "/" + Asset;
            signature = Fetch(url + ".sig", 4096);
            byte[] bytes = Fetch(url, 64 * 1024 * 1024);
            using (var sha = SHA256.Create()) {
                string actual = "sha256:" + BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
                if (!String.Equals(actual, digest, StringComparison.Ordinal)) throw new InvalidDataException("安装包 SHA-256 不匹配");
            }
            Verify(bytes, signature, Application.ExecutablePath);
            string dir = Path.Combine(Native.CacheDir(), "Updates", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, Asset);
            try {
                using (var f = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None)) f.Write(bytes, 0, bytes.Length);
                if (AssemblyName.GetAssemblyName(file).Version.ToString() != tag.TrimStart('v') + ".0") throw new InvalidDataException("安装包版本不匹配");
                return file;
            } catch { Cleanup(file); throw; }
        }
        internal static void Cleanup(string file) {
            try { File.Delete(file); Directory.Delete(Path.GetDirectoryName(file)); } catch (Exception) { }
        }
    }

    internal class MainForm : Form
    {
        private readonly WebView2 web;
        private readonly string[] args;
        private CoreWebView2 core;
        private readonly System.Windows.Forms.Timer msgTimer;
        private string savedTitle;

        internal MainForm(string[] argv)
        {
            args = argv == null ? new string[0] : argv;

            Text = Program.AppTitle;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;

            // 程序是 DPI 感知的，这里用的是物理像素，按屏幕实际大小挑一个舒服的窗口尺寸
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            int wantW = Math.Min(1400, Math.Max(1040, work.Width - 80));
            int wantH = Math.Min(900, Math.Max(700, work.Height - 80));
            Size = new Size(wantW, wantH);
            MinimumSize = new Size(940, 620);
            BackColor = Color.FromArgb(13, 17, 23);
            DoubleBuffered = true;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }

            web = new WebView2();
            web.Dock = DockStyle.Fill;
            try { web.DefaultBackgroundColor = Color.FromArgb(13, 17, 23); } catch (Exception) { }
            Controls.Add(web);

            msgTimer = new System.Windows.Forms.Timer();
            msgTimer.Interval = 4200;
            msgTimer.Tick += OnMessageTimeout;

            KeyPreview = true;
            KeyDown += OnKeyDown;
            Load += OnFormLoad;
            FormClosing += OnFormClosing;
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            // 第一次打开就铺满屏幕（画布越大越好用）；之后记住上次的窗口大小
            if (!RestoreWindowBounds())
            {
                WindowState = FormWindowState.Maximized;
            }

            try
            {
                string dataDir = Path.Combine(Native.CacheDir(), "WebView2");
                Directory.CreateDirectory(dataDir);

                CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions();
                string debugPort = ArgValue("--debug-port");
                if (!string.IsNullOrEmpty(debugPort))
                {
                    options.AdditionalBrowserArguments = "--remote-debugging-port=" + debugPort;
                }

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, dataDir, options);
                await web.EnsureCoreWebView2Async(env);
                core = web.CoreWebView2;

                CoreWebView2Settings settings = core.Settings;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreDevToolsEnabled = ArgValue("--devtools") == "1";
                settings.IsZoomControlEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.AreBrowserAcceleratorKeysEnabled = false;
                settings.IsPasswordAutosaveEnabled = false;
                settings.IsGeneralAutofillEnabled = false;
                settings.IsSwipeNavigationEnabled = false;

                core.AddWebResourceRequestedFilter(Program.BaseUrl + "*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnWebResourceRequested;
                core.DownloadStarting += OnDownloadStarting;
                core.WebMessageReceived += OnWebMessage;
                core.NewWindowRequested += delegate(object newWindowSource, CoreWebView2NewWindowRequestedEventArgs args) {
                    if (!System.Text.RegularExpressions.Regex.IsMatch(args.Uri, @"\Ahttps://github\.com/XDL1109/branch-studio/releases/(latest|tag/v?[0-9]+\.[0-9]+\.[0-9]+)\z")) return;
                    args.Handled = true;
                    try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); }
                    catch (Exception) { MessageBox.Show("请在浏览器中打开：" + args.Uri); }
                };
                core.NavigationCompleted += OnNavigationCompleted;
                core.ProcessFailed += OnProcessFailed;
                core.Navigate(Program.BaseUrl + "index.html");
                web.Focus();
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(
                    "这台电脑缺少 Microsoft Edge WebView2 运行时，程序画不出界面。\r\n\r\n"
                    + "装一次就好，以后都不用再管：搜「WebView2 Runtime」，\r\n"
                    + "从微软官网下载 Evergreen 安装包，双击装完再打开本程序。",
                    Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "界面初始化失败：\r\n" + ex.Message + "\r\n\r\n"
                    + "如果反复出现，请确认系统已安装 Microsoft Edge WebView2 运行时。",
                    Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        private static readonly Dictionary<string, string[]> Assets =
            new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
            {
                { "index.html", new string[] { "app.index.html", "text/html; charset=utf-8" } },
                { "style.css", new string[] { "app.style.css", "text/css; charset=utf-8" } },
                { "app.js", new string[] { "app.app.js", "application/javascript; charset=utf-8" } }
            };

        private void OnWebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            if (core == null) return;
            Uri uri;
            if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out uri)) return;

            string name = uri.AbsolutePath.TrimStart('/');
            if (name.Length == 0) name = "index.html";

            string[] asset;
            if (!Assets.TryGetValue(name, out asset))
            {
                e.Response = core.Environment.CreateWebResourceResponse(
                    null, 404, "Not Found", "Content-Type: text/plain; charset=utf-8");
                return;
            }

            byte[] bytes = Native.ReadResource(asset[0]);
            if (bytes == null)
            {
                e.Response = core.Environment.CreateWebResourceResponse(
                    null, 500, "Missing", "Content-Type: text/plain; charset=utf-8");
                return;
            }

            e.Response = core.Environment.CreateWebResourceResponse(
                new MemoryStream(bytes), 200, "OK",
                "Content-Type: " + asset[1] + "\r\nCache-Control: no-store");
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (!e.IsSuccess)
            {
                ShowMessage("页面加载失败（" + e.WebErrorStatus + "），按 F5 可以重试。");
            }
        }

        private void OnProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            {
                ShowMessage("内核进程退出了，重启程序试试。");
            }
        }

        // 页面里的存储、导出都走这条通道，落到本地文件上
        [DllImport("user32.dll", CharSet=CharSet.Unicode)]
        private static extern int RegisterWindowMessage(string name);
        private static readonly int setupMessage = RegisterWindowMessage("BranchStudio.SaveBeforeSetup.v1");
        private int setupToken, setupState;
        private bool updating;
        private void EndSetupRequest() {
            setupToken = setupState = 0;
            web.Enabled = true;
        }
        protected override void WndProc(ref Message m) {
            if (setupMessage == 0 || m.Msg != setupMessage) { base.WndProc(ref m); return; }
            int token = unchecked((int)m.LParam.ToInt64());
            m.Result = IntPtr.Zero;
            if (token <= 0 || updating || core == null || web == null) return;
            if (m.WParam == (IntPtr)1 && setupToken == 0) {
                if (core.Source != Program.BaseUrl + "index.html") return;
                setupToken = token; setupState = 1;
                web.Enabled = false;
                try {
                    core.PostWebMessageAsJson("{\"setupSave\":" + token + "}");
                    Task.Delay(30000).ContinueWith(delegate(Task t) {
                        if (setupToken == token && setupState != 3) EndSetupRequest();
                    }, TaskScheduler.FromCurrentSynchronizationContext());
                } catch { EndSetupRequest(); return; }
                m.Result = (IntPtr)1;
            } else if (setupToken == token && m.WParam == (IntPtr)2) {
                // Only the installer that observed a completed save may request exit.
                if (setupState == 2) {
                    setupState = 3;
                    BeginInvoke(new Action(Close));
                }
                m.Result = (IntPtr)setupState;
            } else if (setupToken == token && m.WParam == (IntPtr)3 && setupState != 3) EndSetupRequest();
        }
        private void FinishUpdate(string originalPath, string tag, int exitCode)
        {
            if (exitCode != 0)
                throw new IOException("安装程序返回错误（退出码 " + exitCode + "）。请保存项目并重新打开编辑器，确认版本后再重试。");

            // Windows 的 FileVersionInfo 可能仍返回本进程映射的旧 EXE 的版本。
            // 从磁盘读取替换后的程序集，并保持只读锁直到新进程接手。
            using (File.Open(originalPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                var installed = AssemblyName.GetAssemblyName(originalPath);
                if (installed.Name != "BranchStudio" || installed.Version != new Version(tag.TrimStart('v') + ".0"))
                    throw new InvalidDataException("磁盘上的程序与目标版本 " + tag + " 不符，已取消自动重启。");

                using (var next = Process.Start(new ProcessStartInfo(originalPath, "--after-update") { UseShellExecute = false }))
                {
                    if (next == null) throw new IOException("新版已安装，请保存项目后手动重启编辑器。");
                }
            }
            // 新进程会等待单实例锁；只有启动成功才解除关闭保护，正常退出旧窗口。
            updating = false;
            Close();
        }

        private async void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string id = null;
            string reply;
            try
            {
                // 页面是用 postMessage(JSON字符串) 发过来的：
                // 这时 WebMessageAsJson 会把整个字符串再包一层引号，必须先用
                // TryGetWebMessageAsString 把里面那层 JSON 取出来。
                string raw = null;
                try { raw = e.TryGetWebMessageAsString(); } catch (Exception) { }
                if (raw == null) raw = e.WebMessageAsJson;

                Dictionary<string, object> msg = DataStore.Parse(raw);
                id = DataStore.Str(msg, "id");
                string cmd = DataStore.Str(msg, "cmd");
                var parameters = DataStore.Dict(msg, "args");
                if (cmd == "setupSaved") {
                    if (setupState == 1 && DataStore.Num(parameters,"token") == setupToken && e.Source == Program.BaseUrl + "index.html") {
                        if (DataStore.Str(parameters,"result") == "saved") setupState = 2;
                        else EndSetupRequest();
                    }
                    return;
                }
                if (cmd == "installRelease") {
#if DAV_PREVIEW
                    throw new InvalidOperationException("隔离试用版不提供覆盖更新。请使用正式版检查更新。");
#else
                    if (e.Source != Program.BaseUrl + "index.html" || core.Source != e.Source || updating || setupToken != 0) throw new InvalidOperationException("更新请求无效");
                    string tag = DataStore.Str(parameters, "tag"), digest = DataStore.Str(parameters, "digest");
                    string file = null, originalPath = Application.ExecutablePath;
                    updating = true;
                    try {
                        byte[] signature = null;
                        file = await Task.Run(() => DesktopUpdate.Download(tag, digest, out signature));
                        using (var locked = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                            if (locked.Length > 64 * 1024 * 1024) throw new InvalidDataException("文件已变化");
                            DesktopUpdate.Verify(File.ReadAllBytes(file), signature, originalPath);
                            core.PostWebMessageAsJson("{\"updatePhase\":\"install\"}");
                            int pid = Process.GetCurrentProcess().Id;
                            int code = await Task.Run(() => {
                                using (var setup = Process.Start(new ProcessStartInfo(file, "--update " + pid) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(file) })) {
                                    setup.WaitForExit(); return setup.ExitCode;
                                }
                            });
                    FinishUpdate(originalPath, tag, code);
                }
                return;
                    } finally { updating = false; if (file != null) DesktopUpdate.Cleanup(file); }
#endif
                }
                object data;
                if(cmd.StartsWith("dav",StringComparison.Ordinal)) {
                    if(e.Source!=Program.BaseUrl+"index.html" || core.Source!=e.Source) return;
                    if(cmd=="davExitDone") { if(davClosing) { davMayClose=true; BeginInvoke(new Action(Close)); } return; }
                    if(cmd=="davLocal" || cmd=="davApply" || cmd=="davRecycle") data=DataStore.DavLocal(cmd,parameters);
                    else {
                        data=await Task.Run(()=>DavBridge.Handle(cmd,parameters));
                        if(IsDisposed || core.Source!=Program.BaseUrl+"index.html") return;
                    }
                } else data=DataStore.Handle(cmd, parameters);
                reply = DataStore.Reply(id, true, data, null);
            }
            catch (Exception ex)
            {
                reply = DataStore.Reply(id, false, null, ex.Message);
            }
            try { core.PostWebMessageAsJson(reply); } catch (Exception) { }
        }

        // 大图和浏览器下载回退也使用用户选定的导出目录。
        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            try
            {
                string dir;
                dir = Path.Combine(DataStore.ExportsDir, DataStore.SafeName(DataStore.CurrentDownloadFolder));
                string name = Path.GetFileName(e.ResultFilePath);
                if (string.IsNullOrEmpty(name)) name = "branch-studio-export.png";

                Directory.CreateDirectory(dir);
                string target = AvailablePath(dir, name);
                e.ResultFilePath = target;
                e.Handled = true;

                string shown = Path.GetDirectoryName(target);
                ShowMessage("已保存到「" + Path.GetFileName(shown) + "」文件夹：" + Path.GetFileName(target));
            }
            catch (Exception)
            {
                // 出问题就让 WebView2 按默认方式处理
            }
        }

        private static string DownloadsDir()
        {
            try
            {
                string known = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
                if (Directory.Exists(known)) return known;
            }
            catch (Exception) { }
            return Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        }

        private static string AvailablePath(string dir, string name)
        {
            Directory.CreateDirectory(dir);
            string baseName = Path.GetFileNameWithoutExtension(name);
            string ext = Path.GetExtension(name);
            string path = Path.Combine(dir, name);
            int i = 2;
            while (File.Exists(path) && i < 999)
            {
                path = Path.Combine(dir, baseName + " (" + i + ")" + ext);
                i++;
            }
            return path;
        }

        private void ShowMessage(string text)
        {
            if (savedTitle == null) savedTitle = Text;
            Text = Program.AppName + " — " + text;
            msgTimer.Stop();
            msgTimer.Start();
        }

        private void OnMessageTimeout(object sender, EventArgs e)
        {
            msgTimer.Stop();
            if (savedTitle != null) Text = savedTitle;
            savedTitle = null;
        }

        private void OnKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F5)
            {
                if (core != null && !updating && setupToken == 0) core.Reload();
                e.Handled = true;
                e.SuppressKeyPress = true;
                return;
            }
            if (e.KeyCode == Keys.F11)
            {
                FormBorderStyle = FormBorderStyle == FormBorderStyle.None
                    ? FormBorderStyle.Sizable : FormBorderStyle.None;
                WindowState = FormBorderStyle == FormBorderStyle.None
                    ? FormWindowState.Maximized : FormWindowState.Normal;
                e.Handled = true;
                e.SuppressKeyPress = true;
            }
        }

        private string BoundsFile()
        {
            return Path.Combine(Native.CacheDir(), "window.txt");
        }

        private void SaveBounds()
        {
            try
            {
                bool max = WindowState == FormWindowState.Maximized;
                Rectangle r = max ? RestoreBounds : Bounds;
                File.WriteAllText(BoundsFile(), r.X + "," + r.Y + "," + r.Width + "," + r.Height + "," + (max ? "1" : "0"));
            }
            catch (Exception) { }
        }

        private bool RestoreWindowBounds()
        {
            try
            {
                string file = BoundsFile();
                if (!File.Exists(file)) return false;
                string[] parts = File.ReadAllText(file).Split(',');
                if (parts.Length < 5) return false;
                int x = int.Parse(parts[0]);
                int y = int.Parse(parts[1]);
                int w = int.Parse(parts[2]);
                int h = int.Parse(parts[3]);

                if (w < MinimumSize.Width || h < MinimumSize.Height) return false;

                Rectangle r = new Rectangle(x, y, w, h);
                bool visible = false;
                foreach (Screen screen in Screen.AllScreens)
                {
                    Rectangle inter = Rectangle.Intersect(screen.WorkingArea, r);
                    if (inter.Width > 120 && inter.Height > 120) { visible = true; break; }
                }
                if (!visible) return false;

                StartPosition = FormStartPosition.Manual;
                Bounds = r;
                if (parts[4].Trim() == "1") WindowState = FormWindowState.Maximized;
                return true;
            }
            catch (Exception)
            {
                return false;
            }
        }

        private bool davClosing,davMayClose;
        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if ((updating || setupState == 1 || setupState == 2) && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; return; }
            if(!davMayClose && DavBridge.OnExit && e.CloseReason==CloseReason.UserClosing && setupToken==0 && !updating && core!=null) {
                if(davClosing) { e.Cancel=true; return; }
                try {
                    davClosing=true;
                    core.PostWebMessageAsJson("{\"davClosing\":true}");
                    var timeout=new System.Windows.Forms.Timer {Interval=5500};
                    timeout.Tick+=delegate { timeout.Stop(); timeout.Dispose(); if(!IsDisposed && !davMayClose){ davMayClose=true; Close(); } };
                    timeout.Start(); e.Cancel=true; return;
                } catch { davClosing=false; }
            }
            SaveBounds();
            msgTimer.Stop();
        }

        private string ArgValue(string name)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == name && i + 1 < args.Length) return args[i + 1];
                if (a.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase)) return a.Substring(name.Length + 1);
            }
            return null;
        }
    }
}
