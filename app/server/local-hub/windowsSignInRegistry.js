import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// Only the installed Windows hub calls this adapter. One value publishes the
// whole snapshot (including the immutable first request) or none of it.
// Never put a URL, an operation, user data or encrypted bytes in argv or env.
const invalid = () => { throw Object.assign(new Error('PC_SIGN_IN_STORE_UNAVAILABLE'), { code: 'PC_SIGN_IN_STORE_UNAVAILABLE' }); };
const hex = data => createHash('sha256').update(data).digest('hex');
const script = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName System.Security
$p=ConvertFrom-Json ([Console]::In.ReadToEnd())
if ($p.bucket -cnotmatch '^[a-f0-9]{64}$' -or $p.binding -cnotmatch '^[a-f0-9]{64}$') { throw 'invalid' }
$path='Software\BodyConditioner.PcSignIn.v1.'+$p.bucket
$who=[Security.Principal.WindowsIdentity]::GetCurrent().User
$sid=[Security.Principal.SecurityIdentifier]
$trusted=@($who.Value,'S-1-5-18','S-1-5-32-544')
$access=[Security.AccessControl.RegistryRights]
$modify=[int64]($access::SetValue -bor $access::CreateSubKey -bor $access::CreateLink -bor $access::Delete -bor $access::ChangePermissions -bor $access::TakeOwnership)
function Confirm-Key($k) {
  $acl=$k.GetAccessControl()
  if ($acl.GetOwner($sid).Value -notin $trusted) { throw 'owner' }
  $rules=$acl.GetAccessRules($true,$true,$sid)
  if (!$rules.Count) { throw 'access' }
  foreach ($rule in $rules) {
    if ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and
        ([int64]$rule.RegistryRights -band $modify)) { throw 'access' }
  }
}
$entropy=[Text.Encoding]::UTF8.GetBytes('bodyconditioner/pc-sign-in/1/'+$p.binding)
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$hash=[Security.Cryptography.SHA256]::Create()
function Revision([byte[]]$v) {
  return ([BitConverter]::ToString($hash.ComputeHash($v))).Replace('-','').ToLowerInvariant()
}
function Unseal([byte[]]$v) {
  if (!$v.Length -or $v.Length -gt 786432) { throw 'size' }
  return [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($v,$entropy,$scope))
}
function Seal([string]$data) {
  if (!$data -or $data.Length -gt 900000) { throw 'size' }
  $result=[Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($data),$entropy,$scope)
  if ((Unseal $result) -cne $data) { throw 'verify' }
  return ,$result
}
$write=$p.op -ceq 'commit'
if ($write) { $sealed=Seal $p.data }
$lock=[Threading.Mutex]::new($false,('Global\BodyConditioner.SignIn.'+$who.Value+'.'+$p.bucket))
$locked=$false
$key=$null
try {
  try { $locked=$lock.WaitOne(3000) }
  catch [Threading.AbandonedMutexException] { $locked=$true }
  if (!$locked) { throw 'busy' }
  $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path,$write)
  $revision='none'
  if ($null -ne $key) {
    Confirm-Key $key
    if ($key.GetValueKind('State') -ne [Microsoft.Win32.RegistryValueKind]::Binary) { throw 'incomplete' }
    $prior=$key.GetValue('State')
    $revision=Revision $prior
  }
  if ($p.op -ceq 'read') {
    if ($null -eq $key) { [Console]::Write('none') }
    else { [Console]::Write(($revision+':'+(Unseal $prior))) }
  } elseif ($write) {
    if ($revision -cne $p.expected) { throw 'changed' }
    if ($null -eq $key) {
      $key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($path)
      Confirm-Key $key
      if ($key.ValueCount -ne 0) { throw 'changed' }
    }
    # When rotating requests, retain the original (no authorization URL,
    # OTP or password) before replacing the single current pointer.
    if ($p.archive) {
      if ($p.archive -cnotmatch '^[a-f0-9]{64}$') { throw 'invalid' }
      $name='Start.'+$p.archive
      $archived=$key.GetValue($name)
      if ($null -eq $archived) {
        $key.SetValue($name,(Seal $p.original),[Microsoft.Win32.RegistryValueKind]::Binary)
        $key.Flush()
        $archived=$key.GetValue($name)
      }
      if ((Unseal $archived) -cne $p.original) { throw 'changed' }
    }
    $key.SetValue('State',$sealed,[Microsoft.Win32.RegistryValueKind]::Binary)
    $key.Flush()
    $actual=$key.GetValue('State')
    if ((Revision $actual) -cne (Revision $sealed) -or (Unseal $actual) -cne $p.data) { throw 'changed' }
    [Console]::Write((Revision $actual))
  } else { throw 'op' }
} finally {
  if ($null -ne $key) { $key.Dispose() }
  if ($locked) { $lock.ReleaseMutex() }
  $lock.Dispose()
  $hash.Dispose()
}`;
const encoded = Buffer.from(script, 'utf16le').toString('base64');
const pack = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
export function windowsSignInRegistry({ bucket, binding }) {
  if (process.platform !== 'win32' || ![bucket, binding].every(v => /^[a-f0-9]{64}$/.test(v))) invalid();
  const bin = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const options = { windowsHide: true, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] };
  function exchange(request) {
    try {
      return execFileSync(join(bin, 'WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded],
        { ...options, timeout: 10000, input: JSON.stringify({ bucket, binding, ...request }) }).trim();
    } catch { invalid(); }
  }
  return Object.freeze({
    open() {
      const result = exchange({ op: 'read' });
      if (result === 'none') return null;
      const parts = /^([a-f0-9]{64}):([A-Za-z0-9+/]+={0,2})$/.exec(result);
      if (!parts) invalid();
      try { return { revision: parts[1], data: JSON.parse(Buffer.from(parts[2], 'base64').toString('utf8')) }; }
      catch { invalid(); }
    },
    // Readers never use an unverified cached operation after another hub
    // commits, a value disappears, or the user's access changes.
    check(revision) {
      try {
        const output = execFileSync(join(bin, 'reg.exe'), ['query',
          'HKCU\\Software\\BodyConditioner.PcSignIn.v1.' + bucket, '/v', 'State'], { ...options, timeout: 3000 });
        const result = /\sState\s+REG_BINARY\s+([0-9a-fA-F]+)\s*$/.exec(output);
        if (!result || result[1].length % 2 || hex(Buffer.from(result[1], 'hex')) !== revision) invalid();
      } catch { invalid(); }
    },
    commit(expected, data, archive = null) {
      const result = exchange({ op: 'commit', expected: expected ?? 'none', data: pack(data),
        ...(archive ? { archive: hex(archive.requestId), original: pack({ kind: 'begin', value: archive }) } : {}) });
      if (!/^[a-f0-9]{64}$/.test(result)) invalid();
      return result;
    },
  });
}
