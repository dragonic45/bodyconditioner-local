param(
  [Parameter(Mandatory = $true)]
  [string] $LiteralPath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSModuleAutoloadingPreference = 'None'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

try {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
      -not [IO.Path]::IsPathRooted($LiteralPath)) { throw 'Unsupported input' }

  # Resolve the modules from this Windows installation, not PSModulePath or the
  # candidate directory. Never install a certificate or change execution policy.
  $moduleRoot = [IO.Path]::Combine([Environment]::GetFolderPath([Environment+SpecialFolder]::System), 'WindowsPowerShell\v1.0\Modules')
  $null = Import-Module -Name ([IO.Path]::Combine($moduleRoot, 'Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')) -ErrorAction Stop
  $null = Import-Module -Name ([IO.Path]::Combine($moduleRoot, 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')) -ErrorAction Stop

  $signature = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $LiteralPath -ErrorAction Stop
  if ($null -eq $signature -or $signature -is [array]) { throw 'Ambiguous signature result' }
  $signerSha256 = $null
  if ($null -ne $signature.SignerCertificate) {
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try { $signerSha256 = [BitConverter]::ToString($sha256.ComputeHash($signature.SignerCertificate.RawData)).Replace('-', '').ToLowerInvariant() }
    finally { $sha256.Dispose() }
  }
  # Catalog signatures are reported as Catalog; only the JS verifier's exact
  # Valid + Authenticode branch can produce a passed embedded-signature fact.
  $result = [ordered]@{ schema = 'BC-WINDOWS-AUTHENTICODE-1'; status = [string] $signature.Status;
    signatureType = [string] $signature.SignatureType; signerSha256 = $signerSha256 }
  [Console]::Out.WriteLine((Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $result -Compress))
  exit 0
} catch {
  # Native diagnostics can contain the candidate path. Return a code only.
  [Console]::Error.WriteLine('RELEASE_WINDOWS_VERIFICATION_FAILED')
  exit 1
}
