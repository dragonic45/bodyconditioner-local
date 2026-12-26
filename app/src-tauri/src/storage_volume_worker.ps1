# Elevated worker: no files, commands from the client, encryption/key mutation,
# remote listener, customer data, or Windows service registration. Status only.
$ErrorActionPreference = 'Stop'
try {
    $bcParent = [Diagnostics.Process]::GetProcessById([int]$bcConfig.parentPid)
    $bcParentStart = $bcParent.StartTime.ToUniversalTime().Ticks
    $bcClient = [Net.Sockets.TcpClient]::new()
    $bcClient.Connect('127.0.0.1', [int]$bcConfig.port)
    $bcWriter = [IO.StreamWriter]::new($bcClient.GetStream(), [Text.UTF8Encoding]::new($false))
    $bcWriter.AutoFlush = $true
    $bcKey = [Convert]::FromBase64String([string]$bcConfig.key)
    $bcHmac = [Security.Cryptography.HMACSHA256]::new($bcKey)
    function Send-BCProof($Kind, $Evidence, $Code, [long]$Sequence) {
        $bcBody = [ordered]@{ schema='BC-VOLUME-PROOF-1'; challenge=[string]$bcConfig.challenge; kind=$Kind;
            volumeId=[string]$bcConfig.volumeId; sequence=$Sequence; capturedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); evidence=$Evidence; code=$Code } | ConvertTo-Json -Compress -Depth 5
        $bcMac = [Convert]::ToBase64String($bcHmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($bcBody)))
        $bcWriter.WriteLine(([ordered]@{body=$bcBody;mac=$bcMac} | ConvertTo-Json -Compress))
    }
    Send-BCProof 'hello' $null $null 0
    $bcSequence = 0L
    while ($true) {
        $bcParent.Refresh()
        if ($bcParent.HasExited -or $bcParent.StartTime.ToUniversalTime().Ticks -ne $bcParentStart) { break }
        $bcSequence++
        try { $bcEvidence = Get-BCVolumeEvidence ([string]$bcConfig.volumeId); Send-BCProof 'status' $bcEvidence $null $bcSequence }
        catch { Send-BCProof 'status' $null 'STORAGE_PROTECTION_UNVERIFIED' $bcSequence }
        Start-Sleep -Seconds 5
    }
} catch { exit 5 }
finally {
    if ($null -ne $bcWriter) { $bcWriter.Dispose() }
    if ($null -ne $bcClient) { $bcClient.Dispose() }
    if ($null -ne $bcHmac) { $bcHmac.Dispose() }
    if ($null -ne $bcKey) { [Array]::Clear($bcKey, 0, $bcKey.Length) }
}
