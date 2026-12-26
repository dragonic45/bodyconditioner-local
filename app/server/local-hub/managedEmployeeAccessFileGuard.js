import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";

// Windows' no-share-delete directory handles prevent path replacement, and
// exclusive, OPEN_REPARSE_POINT file handles make hash/read/delete operate on
// the same file. Disposition is set on the handle, never unlink(path).
// Uploads remain delete-pending until the complete text/Office package is verified.
// Closing/crashing the worker therefore removes incomplete upload files.
const script = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies System.Web.Extensions,System.IO.Compression,System.Xml -TypeDefinition @'
using System;
using System.IO;
using System.IO.Compression;
using System.Xml;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;
public static class EmployeeAccessFiles {
  [StructLayout(LayoutKind.Sequential)] struct Ft { public uint Lo,Hi; }
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public uint Attributes; public Ft Created,Accessed,Written;
    public uint Volume,SizeHi,SizeLo,Links,IndexHi,IndexLo;
  }
  [StructLayout(LayoutKind.Sequential)] struct Disposition { public byte Delete; }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref Disposition value,uint size);
  static readonly List<SafeFileHandle> directories=new List<SafeFileHandle>();
  static readonly Dictionary<string,FileStream> uploads=new Dictionary<string,FileStream>();
  static string root;
  static string stage="request";
  static readonly JavaScriptSerializer json=new JavaScriptSerializer { MaxJsonLength=1024*1024 };
  static void Fail(string code) { throw new Exception(code); }
  static void OsError() {
    int code=Marshal.GetLastWin32Error();
    Fail(code==2||code==3 ? "ACCESS_FILE_MISSING" : code==5 ? "ACCESS_FILE_DENIED" : code==32 ? "ACCESS_FILE_BUSY" : "ACCESS_FILE_IO_FAILED");
  }
  static Info Information(SafeFileHandle handle,bool directory,bool pending=false) {
    Info info; if(!GetFileInformationByHandle(handle,out info)) OsError();
    if((info.Attributes&0x400)!=0 || ((info.Attributes&0x10)!=0)!=directory || (!directory&&info.Links!=1&&!(pending&&info.Links==0))) Fail("ACCESS_FILE_UNSAFE");
    return info;
  }
  static string Identity(Info info) { return info.Volume.ToString("x8")+":"+info.IndexHi.ToString("x8")+info.IndexLo.ToString("x8")+":"+info.Created.Hi.ToString("x8")+info.Created.Lo.ToString("x8"); }
  static void Mark(FileStream file,bool deleting) {
    Disposition value=new Disposition { Delete=(byte)(deleting?1:0) };
    if(!SetFileInformationByHandle(file.SafeFileHandle,4,ref value,1)) OsError();
  }
  static string PathFor(string name) {
    const string id=@"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    if(root==null || !System.Text.RegularExpressions.Regex.IsMatch(name??"",@"^(access-"+id+@"\.(txt|hwpx|docx|xlsx)|pay-statement-"+id+@"\.(hwpx|docx|xlsx))$")) Fail("ACCESS_FILE_INVALID");
    return Path.Combine(root,name);
  }
  static FileStream Open(string name,bool writing,bool create) {
    SafeFileHandle handle=CreateFileW(PathFor(name),0x80000000u|(writing?0x40010000u:0u),0,IntPtr.Zero,create?1u:3u,0x02200080,IntPtr.Zero);
    if(handle.IsInvalid) { handle.Dispose(); OsError(); }
    try { Information(handle,false); return new FileStream(handle,writing?FileAccess.ReadWrite:FileAccess.Read); }
    catch { handle.Dispose(); throw; }
  }
  static FileStream Journal(bool writing) {
    string path=Path.Combine(root,"disposition-journal.jsonl");
    SafeFileHandle handle=CreateFileW(path,writing?0xc0000000u:0x80000000u,0,IntPtr.Zero,File.Exists(path)?3u:1u,0x02200080,IntPtr.Zero);
    if(handle.IsInvalid) { handle.Dispose(); OsError(); }
    try { Information(handle,false); return new FileStream(handle,writing?FileAccess.ReadWrite:FileAccess.Read); }
    catch { handle.Dispose(); throw; }
  }
  static object DisposalProof(Dictionary<string,object> request) {
    if(!File.Exists(Path.Combine(root,"disposition-journal.jsonl"))) return false;
    using(FileStream log=Journal(false)) using(StreamReader reader=new StreamReader(log,Encoding.UTF8)) {
      string line; while((line=reader.ReadLine())!=null) {
        Dictionary<string,object> proof;
        try { proof=json.Deserialize<Dictionary<string,object>>(line); } catch { continue; }
        if((string)proof["name"]==(string)request["name"] && (string)proof["disposalId"]==(string)request["disposalId"] && (string)proof["fileId"]==(string)request["fileId"] && (string)proof["byteHash"]==(string)request["byteHash"] && Convert.ToInt64(proof["byteLength"])==Convert.ToInt64(request["byteLength"])) return true;
      }
    }
    return false;
  }
  static Dictionary<string,object> Snapshot(FileStream file,bool pending=false) {
    Info info=Information(file.SafeFileHandle,false,pending); file.Position=0;
    string hash; using(SHA256 sha=SHA256.Create()) hash=BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant();
    return new Dictionary<string,object> { {"fileId",Identity(info)},{"byteLength",file.Length},{"byteHash",hash} };
  }
  static void Match(Dictionary<string,object> actual,Dictionary<string,object> request) {
    if((string)actual["fileId"]!=(string)request["fileId"] || (string)actual["byteHash"]!=(string)request["byteHash"] || Convert.ToInt64(actual["byteLength"])!=Convert.ToInt64(request["byteLength"])) Fail("ACCESS_FILE_CHANGED");
  }
  static void ValidateContent(FileStream file,string name) {
    file.Position=0;
    if(name.EndsWith(".txt",StringComparison.Ordinal)) {
      byte[] bom=new byte[3]; if(file.Read(bom,0,3)!=3||bom[0]!=239||bom[1]!=187||bom[2]!=191) Fail("ACCESS_FILE_CONTENT_INVALID");
      using(StreamReader reader=new StreamReader(file,new UTF8Encoding(false,true),false,4096,true)) while(reader.Read()!=-1) {}
      return;
    }
    // Validate our generated packages on the same locked handle. No extraction,
    // external XML resolution, macros, external links or executable parts.
    string format=Path.GetExtension(name).Substring(1);
    string[] required=format=="hwpx" ? new string[]{"mimetype","version.xml","META-INF/container.xml","META-INF/manifest.xml","Contents/content.hpf","Contents/header.xml","Contents/section0.xml","settings.xml","Preview/PrvText.txt"}
      : format=="docx" ? new string[]{"[Content_Types].xml","_rels/.rels","docProps/core.xml","word/document.xml","word/styles.xml","word/_rels/document.xml.rels"}
      : new string[]{"[Content_Types].xml","_rels/.rels","docProps/core.xml","xl/workbook.xml","xl/styles.xml","xl/_rels/workbook.xml.rels","xl/worksheets/sheet1.xml"};
    HashSet<string> allowed=new HashSet<string>(required,StringComparer.Ordinal), seen=new HashSet<string>(StringComparer.Ordinal);
    string mainPath=format=="docx" ? "word/document.xml" : format=="xlsx" ? "xl/workbook.xml" : "Contents/section0.xml";
    string mainRoot=format=="docx" ? "document" : format=="xlsx" ? "workbook" : "sec";
    string mainNs=format=="docx" ? "http://schemas.openxmlformats.org/wordprocessingml/2006/main" : format=="xlsx" ? "http://schemas.openxmlformats.org/spreadsheetml/2006/main" : "http://www.hancom.co.kr/hwpml/2011/section";
    string mainType=format=="docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
    bool mainTypeFound=format=="hwpx"; long expanded=0;
    try {
      using(ZipArchive zip=new ZipArchive(file,ZipArchiveMode.Read,true)) {
        if(format=="hwpx" && (zip.Entries.Count==0 || zip.Entries[0].FullName!="mimetype")) Fail("ACCESS_FILE_CONTENT_INVALID");
        foreach(ZipArchiveEntry entry in zip.Entries) {
          string path=entry.FullName;
          bool worksheet=format=="xlsx" && System.Text.RegularExpressions.Regex.IsMatch(path,@"^xl/worksheets/sheet[1-9][0-9]*\.xml$");
          if((!allowed.Contains(path)&&!worksheet) || !seen.Add(path) || entry.Length!=entry.CompressedLength) Fail("ACCESS_FILE_CONTENT_INVALID");
          expanded=checked(expanded+entry.Length); if(expanded>file.Length) Fail("ACCESS_FILE_CONTENT_INVALID");
          using(Stream content=entry.Open()) {
            if(path=="mimetype" || path=="Preview/PrvText.txt") {
              using(StreamReader reader=new StreamReader(content,new UTF8Encoding(false,true))) {
                if(path=="mimetype") { if(entry.Length!=19 || reader.ReadToEnd()!="application/hwp+zip") Fail("ACCESS_FILE_CONTENT_INVALID"); }
                else while(reader.Read()!=-1) {}
              }
            } else {
              XmlReaderSettings settings=new XmlReaderSettings { DtdProcessing=DtdProcessing.Prohibit, XmlResolver=null, MaxCharactersInDocument=entry.Length+1 };
              using(XmlReader reader=XmlReader.Create(content,settings)) {
                reader.MoveToContent();
                if(path==mainPath && (reader.LocalName!=mainRoot || reader.NamespaceURI!=mainNs)) Fail("ACCESS_FILE_CONTENT_INVALID");
                do {
                  if(reader.NodeType!=XmlNodeType.Element) continue;
                  if(reader.LocalName=="Relationship" && reader.GetAttribute("TargetMode")=="External") Fail("ACCESS_FILE_CONTENT_INVALID");
                  if(path=="[Content_Types].xml" && reader.LocalName=="Override" && reader.GetAttribute("PartName")=="/"+mainPath && reader.GetAttribute("ContentType")==mainType) mainTypeFound=true;
                } while(reader.Read());
              }
            }
          }
        }
        foreach(string path in required) if(!seen.Contains(path)) Fail("ACCESS_FILE_CONTENT_INVALID");
        if(!mainTypeFound) Fail("ACCESS_FILE_CONTENT_INVALID");
      }
    } catch(Exception) { Fail("ACCESS_FILE_CONTENT_INVALID"); }
  }
  static object Initialize(string path) {
    if(root!=null || !Path.IsPathRooted(path) || path.StartsWith(@"\\") || path.StartsWith(@"\\?")) Fail("ACCESS_FILE_UNSAFE");
    path=Path.GetFullPath(path); string drive=Path.GetPathRoot(path), current=drive;
    string[] parts=path.Substring(drive.Length).Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries);
    for(int index=-1;index<parts.Length;index++) {
      stage="directory:"+index.ToString();
      if(index>=0) current=Path.Combine(current,parts[index]);
      if(!Directory.Exists(current)) {
        if(index!=parts.Length-1) Fail("ACCESS_FILE_UNSAFE");
        Directory.CreateDirectory(current);
      }
      SafeFileHandle handle=CreateFileW(current,0x80,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
      if(handle.IsInvalid) { handle.Dispose(); OsError(); }
      Information(handle,true); directories.Add(handle);
    }
    // Only this dedicated program-managed leaf receives its private ACL.
    stage="private-acl";
    DirectorySecurity acl=new DirectorySecurity(); acl.SetAccessRuleProtection(true,false);
    SecurityIdentifier user=WindowsIdentity.GetCurrent().User, system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
    foreach(SecurityIdentifier sid in new SecurityIdentifier[]{user,system})
      acl.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
    Directory.SetAccessControl(path,acl); root=path;
    // Hold the metadata file against replacement while SQLite uses it.
    string metadata=Path.Combine(root,"metadata.sqlite");
    stage="metadata";
    SafeFileHandle db=CreateFileW(metadata,0x80,3,IntPtr.Zero,File.Exists(metadata)?3u:1u,0x00200080,IntPtr.Zero);
    if(db.IsInvalid) { db.Dispose(); OsError(); } Information(db,false); directories.Add(db);
    return new Dictionary<string,object>{{"root",root}};
  }
  static object Handle(Dictionary<string,object> r) {
    string action=(string)r["action"];
    stage=action;
    if(action=="initialize") return Initialize((string)r["root"]);
    if(action=="close") { Shutdown(); return new Dictionary<string,object>{{"closed",true}}; }
    string name=(string)r["name"]; PathFor(name);
    if(action=="disposal-proof") return DisposalProof(r);
    FileStream file;
    if(action=="start"||action=="resume") {
      if(uploads.TryGetValue(name,out file)) return Snapshot(file,true);
      file=Open(name,true,action=="start");
      try { if(action=="resume") Match(Snapshot(file),r); Mark(file,true); uploads.Add(name,file); return Snapshot(file,true); }
      catch { file.Dispose(); throw; }
    }
    bool active=uploads.TryGetValue(name,out file);
    if(!active) file=Open(name,action=="dispose",false);
    try {
      Dictionary<string,object> snapshot=Snapshot(file,active); snapshot.Add("uploadActive",active);
      if(action=="inspect") return snapshot;
      if(action=="append") {
        if(!active) Fail("ACCESS_FILE_UPLOAD_INACTIVE");
        if((string)snapshot["fileId"]!=(string)r["fileId"]) Fail("ACCESS_FILE_CHANGED");
        byte[] bytes=Convert.FromBase64String((string)r["data"]); long offset=Convert.ToInt64(r["offset"]);
        if(bytes.Length==0||bytes.Length>131072||offset<0) Fail("ACCESS_FILE_INVALID");
        if(file.Length==offset+bytes.Length) {
          byte[] stored=new byte[bytes.Length]; file.Position=offset; int count=file.Read(stored,0,stored.Length);
          if(count!=stored.Length) Fail("ACCESS_FILE_CHANGED");
          for(int i=0;i<stored.Length;i++) if(stored[i]!=bytes[i]) Fail("ACCESS_FILE_CHANGED");
        } else {
          if(file.Length!=offset || (string)snapshot["byteHash"]!=(string)r["beforeHash"]) Fail("ACCESS_FILE_CHANGED");
          file.Position=offset; file.Write(bytes,0,bytes.Length); file.Flush(true);
        }
        snapshot=Snapshot(file,true);
        if((string)snapshot["byteHash"]!=(string)r["afterHash"]) Fail("ACCESS_FILE_CHANGED");
        return snapshot;
      }
      if(action=="commit") {
        if(!active) Fail("ACCESS_FILE_UPLOAD_INACTIVE"); Match(snapshot,r);
        ValidateContent(file,name);
        Mark(file,false); uploads.Remove(name); file.Dispose(); file=null; return snapshot;
      }
      Match(snapshot,r);
      if(action=="read") {
        long offset=Convert.ToInt64(r["offset"]); int count=Convert.ToInt32(r["count"]);
        if(offset<0||offset>file.Length||count<1||count>131072) Fail("ACCESS_FILE_INVALID");
        file.Position=offset; byte[] bytes=new byte[Math.Min((long)count,file.Length-offset)];
        int read=0; while(read<bytes.Length) { int next=file.Read(bytes,read,bytes.Length-read); if(next==0) Fail("ACCESS_FILE_CHANGED"); read+=next; }
        snapshot.Add("data",Convert.ToBase64String(bytes)); snapshot.Add("offset",offset); return snapshot;
      }
      if(action=="dispose") {
        // Durable minimal proof is flushed while this exact handle is marked
        // delete-pending. Process death then closes it, so a lost reply can be
        // recovered only with this proof AND current managed-path absence.
        using(FileStream log=Journal(true)) {
          Mark(file,true);
          try {
            Dictionary<string,object> proof=new Dictionary<string,object>(snapshot);
            proof["name"]=name; proof["disposalId"]=(string)r["disposalId"];
            byte[] encoded=Encoding.UTF8.GetBytes(json.Serialize(proof)+"\n");
            log.Position=log.Length; log.Write(encoded,0,encoded.Length); log.Flush(true);
          } catch { if(!active) Mark(file,false); throw; }
        }
        if(active) uploads.Remove(name); file.Dispose(); file=null;
        try { using(FileStream check=Open(name,false,false)) Fail("ACCESS_FILE_DISPOSAL_UNVERIFIED"); }
        catch(Exception error) { if(error.Message!="ACCESS_FILE_MISSING") throw; }
        return new Dictionary<string,object>{{"absent",true},{"deletedFileId",snapshot["fileId"]}};
      }
      Fail("ACCESS_FILE_INVALID"); return null;
    } finally { if(file!=null&&!active) file.Dispose(); }
  }
  public static string Run(string input) {
    try { return json.Serialize(new Dictionary<string,object>{{"ok",true},{"result",Handle(json.Deserialize<Dictionary<string,object>>(input))}}); }
    catch(Exception error) {
      string code=error.Message;
      if(!code.StartsWith("ACCESS_FILE_")) code=error is UnauthorizedAccessException?"ACCESS_FILE_DENIED":"ACCESS_FILE_IO_FAILED";
      return json.Serialize(new Dictionary<string,object>{{"ok",false},{"code",code},{"stage",stage}});
    }
  }
  public static void Shutdown() {
    foreach(FileStream file in uploads.Values) file.Dispose(); uploads.Clear();
    for(int i=directories.Count-1;i>=0;i--) directories[i].Dispose(); directories.Clear(); root=null;
  }
}
'@
try {
  while(($line=[Console]::ReadLine()) -ne $null) {
    [Console]::WriteLine([EmployeeAccessFiles]::Run($line))
    if(($line | ConvertFrom-Json).action -eq 'close') { break }
  }
} finally { [EmployeeAccessFiles]::Shutdown() }
`;

export function createManagedEmployeeAccessFileGuard(root) {
  if (process.platform !== "win32") throw Object.assign(new Error("관리 TXT 파일은 Windows PC에서 확인해주세요."), { code: "ACCESS_FILE_PLATFORM_UNAVAILABLE" });
  // A short fixed bootstrap avoids Windows' command-line length limit. The
  // trusted program code goes through stdin before any JSON data requests.
  const bootstrap = "$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);$b=[Convert]::FromBase64String([Console]::ReadLine());$m=[IO.MemoryStream]::new($b);$g=[IO.Compression.GzipStream]::new($m,[IO.Compression.CompressionMode]::Decompress);$r=[IO.StreamReader]::new($g,[Text.Encoding]::UTF8);$s=$r.ReadToEnd();$r.Dispose();& ([ScriptBlock]::Create($s))";
  const child = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(bootstrap, "utf16le").toString("base64")],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = []; let stopped = false, tail = Promise.resolve();
  const failure = () => Object.assign(new Error("관리 파일의 Windows 보호 기능을 확인할 수 없습니다."), { code: "ACCESS_FILE_GUARD_UNAVAILABLE" });
  child.stderr.on("data", () => {}); // Never expose native path/content in errors.
  createInterface({ input: child.stdout }).on("line", line => {
    const current = pending.shift(); if (!current) return;
    clearTimeout(current.timer);
    try { const response = JSON.parse(line); response.ok ? current.resolve(response.result)
      : current.reject(Object.assign(new Error("관리 파일의 현재 상태를 다시 확인해주세요."), { code: response.code, action: current.action, stage: response.stage })); }
    catch { current.reject(failure()); }
  });
  const stop = () => { if (stopped) return; stopped = true; for (const item of pending.splice(0)) { clearTimeout(item.timer); item.reject(failure()); } };
  // 'close' also follows spawn failure, which need not emit 'exit'.
  const exited = new Promise(resolve => child.once("close", code => { stop(); resolve(code); }));
  child.once("error", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  child.stdin.write(`${gzipSync(Buffer.from(script, "utf8")).toString("base64")}\n`, error => { if (error) stop(); });
  function request(input) {
    const result = tail.then(() => new Promise((resolve, reject) => {
      if (stopped) return reject(failure());
      const timer = setTimeout(() => { stop(); child.kill(); }, 30_000);
      pending.push({ resolve, reject, action: input.action, timer });
      child.stdin.write(`${JSON.stringify(input)}\n`, error => { if (error) reject(failure()); });
    })); tail = result.catch(() => {}); return result;
  }
  const ready = request({ action: "initialize", root });
  return { ready, pid: child.pid, request: input => ready.then(() => request(input)),
    async close() { await tail; if (!stopped) await request({ action: "close" }).catch(() => {}); child.stdin.end(); await exited; } };
}
