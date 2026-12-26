# Embedded in the native executable. The caller supplies only a native-owned
# helper path and read-only selected LAN addresses, encoded as JSON (not code).
# These functions are also exercised with fake NetSecurity commands in tests.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-BcConnectionRules([string] $Program) {
    if (-not [IO.Path]::IsPathRooted($Program) -or [IO.Path]::GetFileName($Program) -ne 'bodyconditioner-paired-hub.exe') { throw 'INVALID_PROGRAM' }
    $digest = [Security.Cryptography.SHA256]::Create()
    try { $id = ([BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes($Program.ToLowerInvariant())))).Replace('-', '').Substring(0, 16) }
    finally { $digest.Dispose() }
    @(
        @{ Name = "BC-Charting-LAN-$id-TCP"; DisplayName = 'BodyConditioner shop connection (TCP)'; Protocol = 'TCP'; LocalPort = @('43181', '43185') },
        @{ Name = "BC-Charting-LAN-$id-UDP"; DisplayName = 'BodyConditioner shop discovery (UDP)'; Protocol = 'UDP'; LocalPort = @('43183') }
    ) | ForEach-Object {
        $_.Group = 'BodyConditioner.ConnectionPreparation.v1'
        $_.Program = $Program
        $_.Direction = 'Inbound'
        $_.Action = 'Allow'
        $_.Enabled = 'True'
        $_.Profile = 'Private'
        $_.RemoteAddress = 'LocalSubnet'
        $_.LocalAddress = 'Any'
        $_.RemotePort = 'Any'
        $_.InterfaceType = 'Wired,Wireless'
        $_.EdgeTraversalPolicy = 'Block'
        $_.PolicyStore = 'PersistentStore'
        $_
    }
}

function Test-BcConnectionRule($Rule, $Expected) {
    $app = $Rule | Get-NetFirewallApplicationFilter -ErrorAction Stop
    $port = $Rule | Get-NetFirewallPortFilter -ErrorAction Stop
    $address = $Rule | Get-NetFirewallAddressFilter -ErrorAction Stop
    $interface = $Rule | Get-NetFirewallInterfaceTypeFilter -ErrorAction Stop
    $wantedProtocol = if ($Expected.Protocol -eq 'TCP') { '6' } else { '17' }
    return ($Rule.Group -eq $Expected.Group -and [string]$Rule.Enabled -eq 'True' -and
        [string]$Rule.Direction -eq 'Inbound' -and [string]$Rule.Action -eq 'Allow' -and
        [string]$Rule.Profile -eq 'Private' -and [string]$Rule.EdgeTraversalPolicy -eq 'Block' -and
        $app.Program -eq $Expected.Program -and [string]$port.Protocol -in @($wantedProtocol, $Expected.Protocol) -and
        (@($port.LocalPort | Sort-Object) -join ',') -eq (@($Expected.LocalPort | Sort-Object) -join ',') -and
        (@($port.RemotePort) -join ',') -eq 'Any' -and
        (@($address.RemoteAddress) -join ',') -eq 'LocalSubnet' -and
        (@($address.LocalAddress) -join ',') -eq 'Any' -and
        ([string]$interface.InterfaceType).Replace(' ', '') -in @('Wired,Wireless', 'Wireless,Wired'))
}

function Get-BcMatchingRules($Expected, [string] $Store = 'PersistentStore') {
    # Query success with zero matches means absent. Permission/query failure
    # must propagate, never be converted to 'missing' or 'firewall blocked'.
    @(Get-NetFirewallRule -PolicyStore $Store -ErrorAction Stop | Where-Object { $_.Name -eq $Expected.Name })
}

function Get-BcConnectionInspection($Config) {
    $result = @{ rules = 'unknown'; network = 'unknown'; privatePathCount = 0; publicPathCount = 0; unknownPathCount = 0; paths = @(); phoneReachability = 'unverified' }
    try {
        $ipRows = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object { $_.IPAddress -in @($Config.addresses) })
        $indices = @($ipRows | Select-Object -ExpandProperty InterfaceIndex -Unique)
        $profiles = @(Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.InterfaceIndex -in $indices })
        $result.paths = @($Config.addresses | Sort-Object -Unique | ForEach-Object {
            $address = $_
            $pathIndices = @($ipRows | Where-Object { $_.IPAddress -eq $address } | Select-Object -ExpandProperty InterfaceIndex -Unique)
            $pathProfiles = @($profiles | Where-Object { $_.InterfaceIndex -in $pathIndices })
            $network = if ($pathIndices.Count -ne 1 -or $pathProfiles.Count -ne 1) { 'unknown' }
                elseif ([string]$pathProfiles[0].NetworkCategory -eq 'Private') { 'private' }
                elseif ([string]$pathProfiles[0].NetworkCategory -eq 'DomainAuthenticated') { 'managed' }
                else { 'public' }
            @{ address = $address; network = $network }
        })
        $result.privatePathCount = @($result.paths | Where-Object network -eq 'private').Count
        $result.publicPathCount = @($result.paths | Where-Object { $_.network -in @('public', 'managed') }).Count
        $result.unknownPathCount = @($result.paths | Where-Object network -eq 'unknown').Count
        $result.network = if ($result.paths.Count -eq 0 -or $result.unknownPathCount -gt 0) { 'unknown' }
            elseif ($result.privatePathCount -eq 0) { 'not_private' }
            elseif ($result.publicPathCount -gt 0) { 'mixed' } else { 'private' }    } catch { $result.network = 'unknown' }
    try {
        $expected = @(Get-BcConnectionRules $Config.program)
        $matches = 0
        $drift = $false
        foreach ($item in $expected) {
            $rules = @(Get-BcMatchingRules $item 'ActiveStore')
            if ($rules.Count -eq 1 -and (Test-BcConnectionRule $rules[0] $item)) { $matches++ }
            elseif ($rules.Count -gt 0) { $drift = $true }
        }
        $result.rules = if ($drift) { 'different' } elseif ($matches -eq $expected.Count) { 'prepared' } else { 'not_prepared' }
    } catch { $result.rules = 'unknown' }
    return $result
}

function Install-BcConnectionRules($Config) {
    if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -gt $Config.validUntil) { throw 'APPROVAL_EXPIRED' }
    if (-not (Test-Path -LiteralPath $Config.program -PathType Leaf)) { throw 'PROGRAM_MISSING' }
    $expected = @(Get-BcConnectionRules $Config.program)
    $missing = @()
    # Validate the entire plan before changing anything. Never replace a block
    # or a changed administrator policy, even if its name matches our own rule.
    foreach ($item in $expected) {
        $existing = @(Get-BcMatchingRules $item)
        if ($existing.Count -eq 0) { $missing += $item }
        elseif ($existing.Count -ne 1 -or -not (Test-BcConnectionRule $existing[0] $item)) { throw 'EXISTING_POLICY_DIFFERS' }
    }
    $created = @()
    try {
        foreach ($item in $missing) {
            if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -gt $Config.validUntil) { throw 'APPROVAL_EXPIRED' }
            New-NetFirewallRule @item -ErrorAction Stop | Out-Null
            $created += $item.Name
        }
        foreach ($item in $expected) {
            $active = @(Get-BcMatchingRules $item 'ActiveStore')
            if ($active.Count -ne 1 -or -not (Test-BcConnectionRule $active[0] $item)) { throw 'POLICY_NOT_ACTIVE' }
        }
    } catch {
        # Roll back only rules created by this call. Other applications, old
        # allow/block rules, network profiles, routing and adapters stay intact.
        foreach ($name in $created) { Remove-NetFirewallRule -PolicyStore PersistentStore -Name $name -ErrorAction SilentlyContinue }
        throw
    }
}
