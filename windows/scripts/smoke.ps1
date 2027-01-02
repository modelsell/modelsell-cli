#Requires -Version 7.2
# Run after building the Windows distribution. -Launch needs an interactive
# desktop, WebView2 and a clean runner with no other ModelSell instance.
[CmdletBinding()]
param([switch]$Launch)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Run this check with pwsh on Windows.' }

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$dist = Join-Path $repo 'windows/dist/ModelSell'
$desktop = Join-Path $dist 'ModelSell.exe'
$helper = Join-Path $dist 'helpers/modelsell.exe'
$version = (Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json).version
$expectedNodes = Get-Content -Raw -LiteralPath (Join-Path $repo 'src/api/nodes.json') | ConvertFrom-Json

function Assert-Check([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw "Failed: $Message" }
}

foreach ($file in $desktop, $helper) {
    Assert-Check ([IO.File]::Exists($file)) "missing $file"
}

# Construct each child environment from scratch. Never change the invoking
# shell's HOME or inherit its logins, Agent directories or Node launch flags.
function New-StartInfo([string]$FileName) {
    $info = [Diagnostics.ProcessStartInfo]::new($FileName)
    $info.UseShellExecute = $false
    $info.WorkingDirectory = $sandbox
    $info.Environment.Clear()
    foreach ($key in 'SystemRoot','SystemDrive','windir','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles') {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ($value) { $info.Environment[$key] = $value }
    }
    $info.Environment['PATH'] = Join-Path $env:SystemRoot 'System32'
    foreach ($key in 'HOME','USERPROFILE','TMP','TEMP') { $info.Environment[$key] = $sandbox }
    foreach ($key in $dirs.Keys) { $info.Environment[$key] = $dirs[$key] }
    return $info
}

function Invoke-Helper([string[]]$Arguments, [string]$StdinText = '') {
    $info = New-StartInfo $helper
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
    $child = [Diagnostics.Process]::Start($info)
    try {
        $outTask = $child.StandardOutput.ReadToEndAsync()
        $errTask = $child.StandardError.ReadToEndAsync()
        if ($StdinText) { $child.StandardInput.WriteLine($StdinText) }
        $child.StandardInput.Close()
        if (-not $child.WaitForExit(25000)) { throw "Timeout: $($Arguments[0])" }
        $null = $errTask.GetAwaiter().GetResult()
        Assert-Check ($child.ExitCode -eq 0) "CLI $($Arguments[0]) exited with $($child.ExitCode)"
        return $outTask.GetAwaiter().GetResult().Trim()
    } finally {
        if (-not $child.HasExited) { $child.Kill($true); $child.WaitForExit() }
        $child.Dispose()
    }
}

function Invoke-Cli([string[]]$Arguments) {
    return (Invoke-Helper ($Arguments + '--json') | ConvertFrom-Json)
}

function Get-Registration([string]$Target) {
    return (Invoke-Cli @('agent','detect','--target',$Target)).clients[0].registration
}

function Test-Mcp([string]$Target, [string]$Config, [bool]$ReadOnly) {
    $install = @('agent',$Target,'--install','--bundled','--profile','smoke')
    $server = @('mcp')
    if ($ReadOnly) { $install += '--read-only'; $server += '--read-only' }
    $server += @('--profile','smoke','--config-dir',$dirs.MODELSELL_CONFIG_DIR)
    Assert-Check (-not [IO.File]::Exists($Config)) "$Target initial state"
    $plan = Invoke-Cli ($install + '--dry-run')
    Assert-Check ($plan.file -eq $Config -and $plan.scope -eq 'user' -and $plan.dry_run -and
        $plan.would_change -and !$plan.conflict -and !$plan.changed -and !$plan.writes_credentials -and
        ![IO.File]::Exists($Config)) "$Target preview"
    Assert-Check ($plan.registration.command -eq $helper -and
        ($plan.registration.args -join [char]0) -ceq ($server -join [char]0)) "$Target bundled command"
    $added = Invoke-Cli $install
    Assert-Check ($added.changed -and $added.change_id -and $added.file -eq $Config) "$Target install"
    $hash = (Get-FileHash -LiteralPath $Config).Hash
    $entry = Get-Registration $Target
    Assert-Check ($entry.status -eq 'registered' -and $entry.file -eq $Config -and $entry.bundled -and
        $entry.removable -and $entry.profile -eq 'smoke' -and $entry.read_only -eq $ReadOnly -and
        $entry.registration_id -match '^[a-f0-9]{64}$') "$Target registration"

    # Only run the trusted, fixed-path helper. Never execute client-supplied commands.
    $requests = @'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"windows-smoke","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"modelsell_status","arguments":{}}}
'@
    $replies = (Invoke-Helper $server $requests) -split '\r?\n' | ForEach-Object { ConvertFrom-Json $_ }
    $tools = ($replies | Where-Object id -EQ 2).result.tools
    $status = ($replies | Where-Object id -EQ 3).result.content[0].text | ConvertFrom-Json
    $expected = if ($ReadOnly) { 9 } else { 13 }
    Assert-Check ($tools.Count -eq $expected -and ($tools.name -contains 'modelsell_discover') -and ($tools.name -contains 'modelsell_api_request') -eq (!$ReadOnly) -and
        !$status.authenticated -and $status.profile -eq 'smoke') "$Target MCP capabilities"

    $remove = @('agent',$Target,'--remove','--registration-id',$entry.registration_id)
    $preview = Invoke-Cli ($remove + '--dry-run')
    Assert-Check ($preview.would_change -and !$preview.changed -and !$preview.conflict -and
        (Get-FileHash -LiteralPath $Config).Hash -eq $hash) "$Target removal preview"
    $removed = Invoke-Cli $remove
    Assert-Check ($removed.removed -and $removed.change_id -and (Get-Registration $Target).status -eq 'missing') "$Target removal"
    $restored = Invoke-Cli @('undo',$removed.change_id)
    Assert-Check ($restored.changed -and (Get-FileHash -LiteralPath $Config).Hash -eq $hash -and
        (Get-Registration $Target).registration_id -eq $entry.registration_id) "$Target exact restoration"
    $undone = Invoke-Cli @('undo',$added.change_id)
    Assert-Check ($undone.changed -and ![IO.File]::Exists($Config) -and
        (Get-Registration $Target).status -eq 'missing') "$Target undo install"
    Write-Host "PASS $Target, $expected tools, offline MCP registration, removal and both undo operations"
}

function Test-Desktop {
    if (Get-Process -Name ModelSell -ErrorAction SilentlyContinue) {
        throw 'Use -Launch on a clean runner without a running ModelSell instance.'
    }
    $info = New-StartInfo $desktop
    $info.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--force-renderer-accessibility --disable-background-networking'
    $app = [Diagnostics.Process]::Start($info)
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        do {
            Start-Sleep -Milliseconds 250
            $app.Refresh()
            Assert-Check (!$app.HasExited) 'desktop exited before showing a window'
        } until ($app.MainWindowHandle -ne 0 -or [DateTime]::UtcNow -gt $deadline)
        Assert-Check ($app.MainWindowHandle -ne 0 -and $app.MainWindowTitle -eq 'ModelSell') 'desktop window'
        # Use the .NET Framework UI Automation assemblies in Windows PowerShell.
        # A startup error dialog or blank webview must never count as a pass.
        $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        & $shell -NoProfile -NonInteractive -File "$PSScriptRoot/check-window.ps1" -Handle $app.MainWindowHandle.ToInt64() -Heading '欢迎使用 ModelSell'
        Assert-Check ($LASTEXITCODE -eq 0 -and !$app.HasExited) 'signed-out home page'
        Write-Host 'PASS Wails window and signed-out home page'
    } finally {
        if (!$app.HasExited) {
            $null = $app.CloseMainWindow()
            if (!$app.WaitForExit(5000)) { $app.Kill($true); $app.WaitForExit() }
        }
        $app.Dispose()
    }
}

$sandbox = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ('ModelSell smoke ' + [Guid]::NewGuid().ToString('N'))))
$null = New-Item -ItemType Directory -Path $sandbox
try {
    $dirs = @{}
    foreach ($name in 'APPDATA','LOCALAPPDATA','MODELSELL_CONFIG_DIR','XDG_CONFIG_HOME','CODEX_HOME','CLAUDE_CONFIG_DIR','WORKBUDDY_CONFIG_DIR','CODEBUDDY_CONFIG_DIR') {
        $dirs[$name] = Join-Path $sandbox $name
        $null = [IO.Directory]::CreateDirectory($dirs[$name])
    }
    Assert-Check ((Invoke-Helper @('--version')) -eq $version) 'helper version'
    $nodes = (Invoke-Cli @('network','list')).nodes
    Assert-Check ($nodes.Count -eq 5 -and ($nodes.url -join '|') -ceq ($expectedNodes.url -join '|')) 'offline node list'
    $doctor = Invoke-Cli @('doctor','--offline','--target','all','--profile','default')
    Assert-Check ($doctor.version -eq $version -and $doctor.network -eq 'skipped' -and !$doctor.configured -and
        $doctor.mcp.local_handshake -and $doctor.mcp.transport -eq 'stdio' -and $doctor.mcp.version -eq $version) 'offline diagnostics'
    Write-Host "PASS bundled CLI $version, five offline nodes and doctor"
    foreach ($mode in $true, $false) {
        Test-Mcp 'codex' (Join-Path $dirs.CODEX_HOME 'config.toml') $mode
        Test-Mcp 'claude' (Join-Path $dirs.CLAUDE_CONFIG_DIR '.claude.json') $mode
        Test-Mcp 'workbuddy' (Join-Path $dirs.WORKBUDDY_CONFIG_DIR 'mcp.json') $mode
    }
    if ($Launch) { Test-Desktop }
} finally {
    # WebView2 may briefly retain its own cache handles after the app exits.
    for ($i = 0; $i -lt 20; $i++) {
        try { Remove-Item -LiteralPath $sandbox -Force -Recurse; break }
        catch { if ($i -eq 19) { throw }; Start-Sleep -Milliseconds 250 }
    }
}
