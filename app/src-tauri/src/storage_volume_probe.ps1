$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    Get-BCVolumeEvidence $env:BC_STORAGE_VOLUME_ID | ConvertTo-Json -Compress
} catch { exit 4 }
