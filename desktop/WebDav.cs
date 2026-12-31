// Windows host only. C# 5 / .NET Framework. No cloud secrets in project files or WebView storage.
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Xml;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace BranchStudio
{
    internal static class DavBridge
    {
        const string DefaultServer = "https://dav.jianguoyun.com/dav/";
#if DAV_PREVIEW
        // Earlier previews do not understand deletion records. Do not mix them by default.
        const string DefaultFolder = "BranchStudio-Delete-Test";
#else
        const string DefaultFolder = "BranchStudio";
#endif
        static readonly UTF8Encoding Utf = new UTF8Encoding(false,true);
        static readonly object Gate = new object();
        static readonly Queue<DateTime> Hits = new Queue<DateTime>();
        internal static volatile bool OnExit;
        // All profile operations run under Gate. Pick one directory for both
        // credentials and version vectors; never split an existing profile.
        static string selectedRoot;
        static string AlternateRoot {
            get {
#if DAV_TEST || DAV_PREVIEW
                return null;
#else
                return Path.Combine(Native.CacheDir(),"WebDAV",Hash(Path.GetFullPath(DataStore.DataDir).ToUpperInvariant()));
#endif
            }
        }
        static string Root {
            get {
                if(selectedRoot!=null) return selectedRoot;
#if DAV_TEST
                return selectedRoot=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"test-profile");
#elif DAV_PREVIEW
                // Native.PreparePreview() has already isolated this directory next to the EXE.
                // Never open the regular installation's AppData profile in a preview.
                return selectedRoot=Path.Combine(Native.LocalDir(),"WebDAV");
#else
                string primary=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Branch Studio","WebDAV",Hash(Path.GetFullPath(DataStore.DataDir).ToUpperInvariant()));
                string alternate=AlternateRoot;
                // Keep using a previously selected fallback even if permissions change.
                return selectedRoot=File.Exists(Path.Combine(alternate,"settings.bin")) ? alternate : primary;
#endif
            }
        }
        static string Config { get { return Path.Combine(Root,"settings.bin"); } }
        internal static string Hash(string text) {
            using(var h=SHA256.Create()) return BitConverter.ToString(h.ComputeHash(Utf.GetBytes(text))).Replace("-","").ToLowerInvariant();
        }
        static string S(Map m,string k) { return DataStore.Str(m,k); }
        static bool Flag(Map m,string k) { return m.ContainsKey(k) && true.Equals(m[k]); }
        static void Protect(string path,string text) {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string tmp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                File.WriteAllBytes(tmp,ProtectedData.Protect(Utf.GetBytes(text),Utf.GetBytes(path),DataProtectionScope.CurrentUser));
                if(File.Exists(path)) File.Replace(tmp,path,null); else File.Move(tmp,path);
            } finally { if(File.Exists(tmp)) File.Delete(tmp); }
        }
        static void SaveConfig(Map cfg) {
            string text=new JavaScriptSerializer().Serialize(cfg);
            string original=Config;
            bool existing=File.Exists(original);
            try { Protect(original,text); return; }
            catch(UnauthorizedAccessException) { if(existing) throw; }
            catch(IOException) { if(existing) throw; }
            string alternate=AlternateRoot;
            if(String.IsNullOrEmpty(alternate) || String.Equals(Root,alternate,StringComparison.OrdinalIgnoreCase) || File.Exists(original))
                throw ProfileError();
            string dest=Path.Combine(alternate,"settings.bin");
            if(File.Exists(dest)) throw ProfileError();
            Protect(dest,text);
            selectedRoot=alternate;
        }
        static InvalidOperationException ProfileError() {
#if DAV_PREVIEW
            return new InvalidOperationException("本机配置无法写入。请确认试用程序旁的 WebDAV-TestData 文件夹可写，再保存设置。");
#else
            return new InvalidOperationException("本机同步配置无法读写，请检查本机文件夹权限和磁盘空间。无需更换应用密码。");
#endif
        }
        static string Unprotect(string path) {
            return Utf.GetString(ProtectedData.Unprotect(File.ReadAllBytes(path),Utf.GetBytes(path),DataProtectionScope.CurrentUser));
        }
        static Map ReadConfig() {
            if(!File.Exists(Config)) return new Map { {"server",DefaultServer},{"folder",DefaultFolder},{"startup",true},{"after",true},{"poll",true},{"exit",true} };
            try { return new JavaScriptSerializer().Deserialize<Map>(Unprotect(Config)); }
            catch { throw new InvalidOperationException("无法读取本机加密配置。请在原 Windows 用户下打开，或清除后重新配置。"); }
        }
        static Map Display(Map cfg) {
            OnExit=Flag(cfg,"enabled") && Flag(cfg,"exit");
            var result=new Map(cfg); result.Remove("password"); result["hasPassword"]=S(cfg,"password").Length>0; return result;
        }
        internal static bool ValidId(string id) {
            return Regex.IsMatch(id,@"\A[A-Za-z0-9_-]{1,80}\z") && !Regex.IsMatch(id,@"\A(con|nul|prn|aux|com\d|lpt\d)\z",RegexOptions.IgnoreCase);
        }
        static Map Prepare(Map prev,Map args) {
            string input=S(args,"server").Trim(), account=S(args,"account").Trim(), folder=S(args,"folder").Trim().Trim('/');
            Uri uri;
            if(!Uri.TryCreate(input,UriKind.Absolute,out uri) || uri.UserInfo!="" || uri.Query!="" || uri.Fragment!="" || uri.Host=="" || input.Contains("\\") ||
#if DAV_TEST
              !(uri.Scheme=="http" && uri.Host=="127.0.0.1"))
#else
              uri.Scheme!="https")
#endif
                throw new InvalidOperationException("请使用 HTTPS 服务器地址，不要在地址中填写账号或参数。");
            string server=uri.AbsoluteUri.TrimEnd('/')+"/";
            if(!Regex.IsMatch(folder,@"\A[\p{L}\p{N}_ -]{1,64}\z") || folder.Trim().Length==0) throw new InvalidOperationException("请填写单层目录名，如 BranchStudio，勿含路径符号。");
            string pass=S(args,"password");
            if(pass=="" && server==S(prev,"server") && account==S(prev,"account")) pass=S(prev,"password");
            if(account.Length==0 || account.Length>254 || account.Contains(":") || Regex.IsMatch(account,@"[\x00-\x1f]") || String.IsNullOrWhiteSpace(pass) || pass.Length>1024)
                throw new InvalidOperationException("请填写账号和第三方应用密码。更换服务器或账号时须重新填写密码。");
            string ids=S(args,"ids");
            if(ids.Length>120000) throw new InvalidOperationException("项目列表过长。");
            foreach(string id in ids.Split(',')) if(id!="" && !ValidId(id)) throw new InvalidOperationException("项目编号无效。");
            var cfg=new Map { {"server",server},{"account",account},{"folder",folder},{"password",pass},{"ids",ids},
                {"scope",Hash(server+"\n"+account+"\n"+folder)} };
            foreach(string flag in new[]{"enabled","all","startup","after","poll","exit"}) cfg[flag]=Flag(args,flag);
            return cfg;
        }
        internal static object Handle(string cmd,Map args) {
            lock(Gate) {
                try { return HandleLocked(cmd,args); }
                catch(UnauthorizedAccessException) { throw ProfileError(); }
                catch(IOException) {
                    if(cmd=="davSave" || cmd=="davForget" || cmd=="davStateGet" || cmd=="davStateSet") throw ProfileError();
                    throw;
                }
            }
        }
        static object HandleLocked(string cmd,Map args) {
                // An explicit connection probe doesn't need an existing local profile.
                if(cmd=="davTest" && S(args,"password").Length>0) {
                    new Transport(Prepare(new Map(),args)).Probe(); return true;
                }
                if(cmd=="davForget") { if(File.Exists(Config)) File.Delete(Config); return Display(ReadConfig()); }
                var cfg=ReadConfig();
                if(cmd=="davStatus") return Display(cfg);
                if(cmd=="davSave" || cmd=="davTest") {
                    cfg=Prepare(cfg,args);
                    if(cmd=="davTest") { new Transport(cfg).Probe(); return true; }
                    SaveConfig(cfg); return Display(cfg);
                }
                if(!Flag(cfg,"enabled") || S(args,"scope")!=S(cfg,"scope")) throw new InvalidOperationException("同步已暂停或账号已更改，请重新打开设置。");
                string state=Path.Combine(Root,S(cfg,"scope")+".bin");
                if(cmd=="davStateGet") return File.Exists(state)?Unprotect(state):"";
                if(cmd=="davStateSet") {
                    string text=S(args,"text"); if(text.Length>1500000) throw new InvalidOperationException("本机同步记录过大。");
                    Protect(state,text); return true;
                }
                var dav=new Transport(cfg);
                if(cmd=="davList") return dav.List();
                string name=S(args,"name");
                if(!Transport.Slot(name) && !Transport.Marker(name)) throw new InvalidOperationException("云端文件名不合法。");
                if(cmd=="davGet") return dav.Get(name);
                if(cmd=="davPut") return dav.Put(name,S(args,"text"),S(args,"etag"),S(args,"previous"));
                if(cmd=="davVerify" && Transport.Slot(name)) return dav.Verify(name,S(args,"previous"),S(args,"etag"));
                if(cmd=="davDelete" && Transport.Slot(name)) return dav.DeletePart(name,S(args,"marker"),S(args,"previous"),S(args,"etag"));
                throw new InvalidOperationException("不支持的同步操作。");
        }
        sealed class Transport {
            readonly string server,folder,auth;
            const int MaxBytes=8*1024*1024;
            const string LockInfo="<?xml version=\"1.0\" encoding=\"utf-8\"?><d:lockinfo xmlns:d=\"DAV:\"><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype><d:owner>Branch Studio</d:owner></d:lockinfo>";
            const string Query="<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>";
            internal Transport(Map cfg) {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                server=S(cfg,"server"); folder=server+Uri.EscapeDataString(S(cfg,"folder"))+"/";
                auth="Basic "+Convert.ToBase64String(Utf.GetBytes(S(cfg,"account")+":"+S(cfg,"password")));
            }
            internal static bool Slot(string name) { return Regex.IsMatch(name,@"\Abs1-[A-Za-z0-9_-]{1,80}\.[0-9a-f]{32}\.json\z"); }
            internal static bool Marker(string name) { return Regex.IsMatch(name,@"\Abs2-[A-Za-z0-9_-]{1,80}\.state\.json\z"); }
            static bool Strong(string tag) { return Regex.IsMatch(tag,"\\A\"[!#-~]{1,256}\"\\z"); }
            // A bare value is only a candidate for a guarded read, not a strong
            // validator. Never turn a weak tag, wildcard or list into If-Match.
            static string TagValue(string tag) {
                if(Strong(tag)) return tag.Substring(1,tag.Length-2);
                return Regex.IsMatch(tag,@"\A(?![Ww]/)[a-zA-Z0-9._~:+/=-]{1,256}\z") ? tag : "";
            }
            static string Reason(int code) {
                switch(code) {
                    case 401: return "授权失败，请核对账号和应用密码。";
                    case 403: return "访问受限，请检查读写权限或稍后重试。";
                    case 404: return "远程目录或文件不存在，请检查地址或重新同步。";
                    case 409: case 412: case 423: return "文件已改变或被锁定，请重新同步。";
                    case 429: return "请求过于频繁，稍后自动重试。";
                    case 507: return "云端可用空间不足。";
                    default: return "WebDAV 请求失败，请检查服务器地址和权限。";
                }
            }
            HttpWebResponse Request(string method,string url,string body,string depth,string guard,params int[] allowed) {
                var now=DateTime.UtcNow;
                while(Hits.Count>0 && now-Hits.Peek()>=TimeSpan.FromMinutes(30)) Hits.Dequeue();
                // Gate serialises calls; reserve enough requests for LOCK, GET,
                // a guarded mutation and UNLOCK before taking a short-lived lock.
                if(Hits.Count>=480 || (method=="LOCK" && Hits.Count>476)) throw new InvalidOperationException("请求已接近坚果云免费额度，请稍后重试。");
                Hits.Enqueue(now);
                var req=(HttpWebRequest)WebRequest.Create(url);
                req.AllowAutoRedirect=false; req.Timeout=15000; req.ReadWriteTimeout=15000;
                req.Method=method; req.UserAgent="BranchStudio-WebDAV/1";
                req.Headers[HttpRequestHeader.Authorization]=auth;
                req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
                if(depth!=null) req.Headers["Depth"]=depth;
                if(method=="LOCK") {
                    req.Headers["Timeout"]="Second-120";
                    req.Headers["If-Match"]="*"; // do not create a missing resource
                } else if(method=="UNLOCK") req.Headers["Lock-Token"]=guard;
                else if(guard=="*") req.Headers["If-None-Match"]="*";
                else if(!String.IsNullOrEmpty(guard) && guard[0]=='<') req.Headers["If"]="("+guard+")";
                else if(!String.IsNullOrEmpty(guard)) req.Headers["If-Match"]=guard;
                HttpWebResponse res=null;
                try {
                    if(body!=null) {
                        byte[] bytes=Utf.GetBytes(body);
                        if(bytes.Length>MaxBytes) throw new InvalidOperationException("单个剧本超过 8 MiB，已跳过云同步。");
                        req.ContentType=(depth==null?"application/json":"application/xml")+"; charset=utf-8";
                        req.ContentLength=bytes.Length;
                        using(var stream=req.GetRequestStream()) stream.Write(bytes,0,bytes.Length);
                    } else if(method=="MKCOL" || method=="UNLOCK") req.ContentLength=0;
                    res=(HttpWebResponse)req.GetResponse();
                } catch(WebException ex) {
                    res=ex.Response as HttpWebResponse;
                    if(res==null) throw new InvalidOperationException("无法连接云端，请检查网络、证书和服务器地址。" );
                }
                int code=(int)res.StatusCode;
                if(Array.IndexOf(allowed,code)>=0) return res;
                res.Close(); throw new InvalidOperationException("HTTP "+code+" · "+Reason(code));
            }
            static string Body(HttpWebResponse res) {
                using(var source=res.GetResponseStream()) using(var memory=new MemoryStream()) {
                    byte[] buf=new byte[32768]; int n;
                    while((n=source.Read(buf,0,buf.Length))>0) {
                        if(memory.Length+n>MaxBytes) throw new InvalidOperationException("服务器返回内容超过 8 MiB，已停止同步。");
                        memory.Write(buf,0,n);
                    }
                    return Utf.GetString(memory.ToArray()).TrimStart('\uFEFF');
                }
            }
            static List<object> Entries(string xml) {
                var doc=new XmlDocument(); doc.XmlResolver=null;
                using(var r=XmlReader.Create(new StringReader(xml),new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=MaxBytes})) doc.Load(r);
                var ns=new XmlNamespaceManager(doc.NameTable); ns.AddNamespace("d","DAV:");
                var nodes=doc.SelectNodes("/d:multistatus/d:response",ns);
                if(nodes.Count==0) throw new InvalidOperationException("响应不是有效的 WebDAV 目录。");
                if(nodes.Count>=750) throw new InvalidOperationException("目录达到 750 项，列表可能不完整。请改用较小的专用目录。");
                var list=new List<object>();
                foreach(XmlNode item in nodes) {
                    XmlNode path=item.SelectSingleNode("d:href",ns);
                    if(path==null) throw new InvalidOperationException("云端列表缺少路径。");
                    string href=path.InnerText;
                    if(href.EndsWith("/") || item.SelectSingleNode(".//d:collection",ns)!=null) continue;
                    string name=Uri.UnescapeDataString(href.Substring(href.LastIndexOf('/')+1));
                    if(!Slot(name) && !Marker(name)) continue;
                    var status=item.SelectSingleNode("d:status",ns);
                    if(status!=null && !status.InnerText.Contains(" 200 ")) throw new InvalidOperationException("云端项目清单不完整，请稍后重试。");
                    var tag=item.SelectSingleNode("d:propstat[contains(d:status,' 200 ')]/d:prop/d:getetag",ns);
                    list.Add(new {name=name,etag=tag==null?"":tag.InnerText.Trim()});
                }
                return list;
            }
            internal void Probe() {
                using(var res=Request("PROPFIND",server,Query,"0",null,207)) Entries(Body(res));
            }
            // Only accept an explicit zone. A missing Date must never start a
            // retention period using the (possibly skewed) local clock.
            static long ServerTime(HttpWebResponse res) {
                string value=(res.Headers["Date"]??"").Trim();
                if(value.Length<20 || value.Length>40) return 0;
                value=Regex.Replace(value,@"([+-]\d\d)(\d\d)\z","$1:$2");
                var formats=new[]{"r","ddd, d MMM yyyy HH:mm:ss 'GMT'","ddd, d MMM yyyy HH:mm:ss 'UTC'","ddd, d MMM yyyy HH:mm:ss zzz"};
                DateTimeOffset date;
                if(!DateTimeOffset.TryParseExact(value,formats,System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AssumeUniversal,out date)) return 0;
                return Math.Max(0L,(date.UtcTicks-621355968000000000L)/10000L);
            }
            static object Listing(HttpWebResponse res) {
                return new {items=Entries(Body(res)),now=ServerTime(res)};
            }
            internal object List() {
                using(var res=Request("PROPFIND",folder,Query,"1",null,207,404)) {
                    if((int)res.StatusCode==207) return Listing(res);
                }
                using(Request("MKCOL",folder,null,null,null,201,200,405)) {}
                using(var res=Request("PROPFIND",folder,Query,"1",null,207)) return Listing(res);
            }
            internal Map Get(string name) {
                using(var res=Request("GET",folder+name,null,null,null,200)) {
                    string body=Body(res);
                    return new Map{{"text",body},{"etag",(res.Headers["ETag"]??"").Trim()},{"revision",Hash(body)},{"bytes",Utf.GetByteCount(body)},{"now",ServerTime(res)}};
                }
            }
            static InvalidOperationException Changed() {
                return new InvalidOperationException("云端文件已变化，已停止操作。请刷新列表并核对版本。");
            }
            // Some services quote only PROPFIND or only GET, and some ignore
            // non-standard If-Match syntax. Test both a non-matching and a matching
            // read. Only reads may negotiate formatting, never retry a failed write
            // with another guard. A real revision change must always stop the edit.
            string MatchFor(string name,string tag,string previous) {
                string value=TagValue(tag);
                if(value.Length==0) return null;
                string alternate=Strong(tag)?value:"\""+value+"\"";
                foreach(string candidate in new[]{tag,alternate}) {
                    if(TagValue(candidate)!=value) continue;
                    string other=Guid.NewGuid().ToString("N");
                    if(Strong(candidate)) other="\""+other+"\"";
                    using(var miss=Request("GET",folder+name,null,null,other,200,400,412)) {
                        if((int)miss.StatusCode!=412) continue;
                    }
                    using(var hit=Request("GET",folder+name,null,null,candidate,200,400,412)) {
                        if((int)hit.StatusCode!=200) continue;
                        if(Hash(Body(hit))!=previous) throw Changed();
                        string current=(hit.Headers["ETag"]??"").Trim();
                        if(current!="" && TagValue(current)!=value) throw Changed();
                        return candidate;
                    }
                }
                return null;
            }
            string Acquire(string name) {
                using(var res=Request("LOCK",folder+name,LockInfo,"0",null,200,201,400,405,501)) {
                    int code=(int)res.StatusCode;
                    string token=(res.Headers["Lock-Token"]??"").Trim();
                    if((code!=200 && code!=201) || !Regex.IsMatch(token,@"\A<[a-zA-Z][a-zA-Z0-9+.\-]*:[^\s<>\x00-\x1f\x7f-\uffff]{1,768}>\z"))
                        throw new InvalidOperationException("无法验证强 ETag，服务器也未提供可用的独占写锁（HTTP "+code+"）。已停止操作，请检查 WebDAV 服务支持的功能。");
                    if(code!=200) { Release(name,token); throw Changed(); }
                    return token;
                }
            }
            void Release(string name,string token) {
                using(Request("UNLOCK",folder+name,null,null,token,200,204,404,409)) {}
            }
            // The same preflight is used before committing trash/purging and at
            // the actual mutation. A probe is never a reusable authorisation.
            long Guarded(string name,string previous,string hint,string method,string text) {
                string tag; long now;
                using(var res=Request("GET",folder+name,null,null,null,200,404)) {
                    if((int)res.StatusCode==404) {
                        if(method=="DELETE") return 0; // interrupted purge, already gone
                        throw Changed();
                    }
                    now=ServerTime(res);
                    tag=(res.Headers["ETag"]??"").Trim();
                    if(Hash(Body(res))!=previous) throw Changed();
                    if(tag=="") tag=hint;
                    else if(TagValue(hint)!="" && TagValue(tag)!="" && TagValue(hint)!=TagValue(tag)) throw Changed();
                }
                string guard=MatchFor(name,tag,previous),token=null;
                bool deleted=false,success=false;
                try {
                    if(guard==null) {
                        token=guard=Acquire(name);
                        // A writer may have won the race before we acquired the lock.
                        var current=Get(name);
                        if(S(current,"revision")!=previous) throw Changed();
                        string lockedTag=S(current,"etag");
                        if(TagValue(tag)!="" && TagValue(lockedTag)!="" && TagValue(lockedTag)!=TagValue(tag)) throw Changed();
                        if(now==0) now=(long)current["now"];
                    }
                    if(method=="PUT") {
                        using(Request("PUT",folder+name,text,null,guard,200,201,204)) {}
                    } else if(method=="DELETE") {
                        using(Request("DELETE",folder+name,null,null,guard,200,204,404)) {}
                        deleted=true; // WebDAV removes the lock with the resource
                    }
                    success=true; return now;
                } finally {
                    if(token!=null && !deleted) {
                        try { Release(name,token); }
                        catch { if(success) throw; } // preserve the operation's original error
                    }
                }
            }
            internal object Verify(string name,string previous,string tag) {
                return new {now=Guarded(name,previous,tag,null,null)};
            }
            // Only a named, frozen part of a committed purge may be removed. Never DELETE a
            // directory, a control file or an unrecognised file, even on a malformed request.
            internal bool DeletePart(string name,string marker,string previous,string tag) {
                string id=name.Substring(4,name.IndexOf('.')-4);
                var file=Get("bs2-"+id+".state.json");
                var doc=DataStore.Parse(S(file,"text"));
                if(!ValidId(id) || S(file,"revision")!=marker || S(doc,"id")!=id || S(doc,"phase")!="purging" || !doc.ContainsKey("parts"))
                    throw new InvalidOperationException("云端清理状态已变化，已停止。");
                bool matched=false;
                foreach(object[] part in (object[])doc["parts"]) {
                    if(part.Length==3 && name.Equals(part[0]) && previous.Equals(part[1])) matched=true;
                }
                if(!matched) throw new InvalidOperationException("该文件不在已确认的清理清单中。");
                Guarded(name,previous,tag,"DELETE",null);
                return true;
            }
            internal object Put(string name,string text,string tag,string previous) {
                if(previous.Length>0 && (Marker(name) || (!Strong(tag) && TagValue(tag)!=""))) {
                    Guarded(name,previous,tag,"PUT",text);
                } else {
                    // A new file is create-only. Preserve the pre-existing no-tag
                    // upload path only for the writer's own slot, never for a marker.
                    string guard=previous.Length==0?"*":Strong(tag)?tag:null;
                    if(guard==null && S(Get(name),"revision")!=previous) throw Changed();
                    using(Request("PUT",folder+name,text,null,guard,200,201,204)) {}
                }
                var check=Get(name);
                if(S(check,"text")!=text) throw new InvalidOperationException("云端回读校验未通过，已保留本地版本。");
                return new {etag=S(check,"etag"),revision=S(check,"revision"),bytes=check["bytes"]};
            }
        }
    }
}
