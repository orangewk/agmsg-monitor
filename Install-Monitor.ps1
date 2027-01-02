# Windows x64. The staging mode builds the same files without touching login or launching the tray.
[CmdletBinding()]
param([string]$StageOnly, [switch]$PortableNode, [ValidateSet('agmsg','agmsg195')][string]$Core)
$ErrorActionPreference='Stop'
if (![Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
if (!(Test-Path 'C:\Program Files\Git\bin\bash.exe')) { throw 'Install Git for Windows in C:\Program Files\Git first. https://gitforwindows.org/' }
if (!$Core) {
    $Core = if (Test-Path "$HOME\.agents\skills\agmsg195\scripts\api.sh") { 'agmsg195' } else { 'agmsg' }
}
$base = Join-Path $HOME ".agents\skills\$Core"
foreach ($file in 'api.sh','lib\storage.sh') {
    if (!(Test-Path "$base\scripts\$file")) { throw "Set up agmsg first. Missing $base\scripts\$file" }
}
$dest = if ($StageOnly) { [IO.Path]::GetFullPath($StageOnly) } else { Join-Path $env:LOCALAPPDATA 'AgmsgMonitor' }
if ($StageOnly -and (Test-Path $dest)) { throw 'Use a new empty staging path.' }
$root = Join-Path $dest 'app'
if (!$StageOnly) {
    if (Get-Process -Name AgmsgMonitorTray -ErrorAction SilentlyContinue) { throw 'Monitor is already running. No changes made.' }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 19580) { throw 'Port 19580 is in use. No changes made.' }
    if (Test-Path "$root\monitor.mts") { throw 'Already installed. Keep the existing configuration and use the installed shortcut.' }
    $shell=New-Object -ComObject WScript.Shell
    foreach ($folder in 'Programs','Startup') {
        $link=Join-Path ([Environment]::GetFolderPath($folder)) 'agmsg Monitor.lnk'
        if (Test-Path $link) { throw "Existing shortcut preserved: $link" }
    }
}
$node=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$runtime=$null
if (!$PortableNode -and $node -and ([version]((& $node.Source --version).TrimStart('v')) -ge [version]'24.22.1')) {
    $runtime=$node.Source
}
New-Item -Type Directory -Path $dest -Force | Out-Null
if (!$runtime) {
    $runtime=Join-Path $dest 'node-v24.24.0.exe'
    $hash='48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
    if (!(Test-Path $runtime)) {
        Write-Host 'Downloading the private Node.js runtime from nodejs.org ...'
        Add-Type -AssemblyName System.Net.Http
        $client = New-Object Net.Http.HttpClient
        $sha = [Security.Cryptography.SHA256]::Create()
        try {
            $bytes=$client.GetByteArrayAsync('https://nodejs.org/dist/v24.24.0/win-x64/node.exe').GetAwaiter().GetResult()
            if ([BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') -ne $hash) { throw 'Node download did not match SHA-256.' }
            $stream=[IO.File]::Open($runtime,'CreateNew','Write')
            try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
        } finally { $client.Dispose(); $sha.Dispose() }
    }
    if ((Get-FileHash $runtime -Algorithm SHA256).Hash -ne $hash) { throw 'Unexpected runtime hash.' }
}
$files='monitor.mts','delivery.mts','bridge.mts','tracking.mts','empty-inbox.mts','reply-history.mts','decisions.mts','question-sources.mts','question-jev.mts','questions.mts','index.html','agmsg-monitor\flow.mts','MonitorTray.cs','Install-Tray.ps1'
foreach ($name in $files) { if (!(Test-Path "$PSScriptRoot\$name")) { throw "Missing $name. Extract the entire archive." } }
New-Item -Type Directory -Path "$root\agmsg-monitor" -Force | Out-Null
foreach ($name in $files) { Copy-Item -LiteralPath "$PSScriptRoot\$name" -Destination "$root\$name" }
if (!(Test-Path "$root\monitor.local.json")) {
    $recipient='operator'
    if (!$StageOnly) {
        $inputName=Read-Host 'Your agmsg-app member name for decision requests (Enter for operator)'
        if ($inputName -match '^[A-Za-z0-9_][A-Za-z0-9_.-]*$') { $recipient=$inputName }
        elseif ($inputName) { throw 'Invalid agmsg member name.' }
    }
    @{core=$Core;recipient=$recipient} | ConvertTo-Json | Set-Content -Encoding Ascii "$root\monitor.local.json"
}
& $runtime --check "$root\monitor.mts"
if ($LASTEXITCODE) { throw 'Node.js cannot load the monitor.' }
& "$root\Install-Tray.ps1" -NodePath $runtime -Destination $dest -BuildOnly:([bool]$StageOnly)
Write-Host "Monitor files: $root"
if (!$StageOnly) { Write-Host 'PC dashboard: http://127.0.0.1:19580/  Optional: in the All teams pane, compare the six digits and allow only if they match.' }
