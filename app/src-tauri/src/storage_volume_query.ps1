function Get-BCVolumeEvidence([string]$VolumeId) {
    if ($VolumeId -notmatch '^\\\\\?\\Volume\{[0-9a-fA-F-]{36}\}\\$') { throw 'Invalid volume identifier' }
    $bcDisk = Get-CimInstance -ClassName Win32_Volume | Where-Object { $_.DeviceID -eq $VolumeId } | Select-Object -First 1
    $bcEncrypted = Get-CimInstance -Namespace 'root/CIMV2/Security/MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume | Where-Object { $_.DeviceID -eq $VolumeId } | Select-Object -First 1
    if ($null -eq $bcDisk -or $null -eq $bcEncrypted) { throw 'Volume unavailable' }
    $bcConversion = Invoke-CimMethod -InputObject $bcEncrypted -MethodName GetConversionStatus
    $bcProtection = Invoke-CimMethod -InputObject $bcEncrypted -MethodName GetProtectionStatus
    $bcLock = Invoke-CimMethod -InputObject $bcEncrypted -MethodName GetLockStatus
    if ($bcConversion.ReturnValue -ne 0 -or $bcProtection.ReturnValue -ne 0 -or $bcLock.ReturnValue -ne 0) { throw 'Status unavailable' }
    return [ordered]@{
        volumeId = ([string]$bcDisk.DeviceID).ToLowerInvariant()
        persistentId = [string]$bcEncrypted.PersistentVolumeID
        fileSystem = [string]$bcDisk.FileSystem
        driveType = [uint32]$bcDisk.DriveType
        conversion = [uint32]$bcConversion.ConversionStatus
        protection = [uint32]$bcProtection.ProtectionStatus
        locked = [bool]($bcLock.LockStatus -ne 0)
    }
}
