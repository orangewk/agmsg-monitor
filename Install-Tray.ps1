param([string]$NodePath,[string]$Destination,[switch]$BuildOnly)
$ErrorActionPreference = 'Stop'
$dest = if ($Destination) { $Destination } else { Join-Path $env:LOCALAPPDATA 'AgmsgMonitor' }
$exe = Join-Path $dest 'AgmsgMonitorTray.exe'
if (!$NodePath) { $NodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source }
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (!(Test-Path "$PSScriptRoot\monitor.mts")) { throw 'monitor.mts missing' }
if (Get-Process -Name AgmsgMonitorTray -ErrorAction SilentlyContinue | Where-Object Path -eq $exe) {
    throw 'Exit the agmsg Monitor tray icon before reinstalling. The server stays up.'
}
New-Item -ItemType Directory -Path $dest -Force | Out-Null
& $compiler /nologo /target:winexe /codepage:65001 /optimize+ /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/out:$exe" "$PSScriptRoot\MonitorTray.cs"
if ($LASTEXITCODE) { throw 'Tray build failed' }
if ($BuildOnly) { return }
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in 'Programs','Startup') {
    $link = Join-Path ([Environment]::GetFolderPath($folder)) 'agmsg Monitor.lnk'
    $shortcut = $shell.CreateShortcut($link)
    if ($shortcut.TargetPath -and $shortcut.TargetPath -ne $exe) { throw "Shortcut already exists: $link" }
    $shortcut.TargetPath = $exe
    $shortcut.Arguments = '"{0}" "{1}"' -f $PSScriptRoot, $nodePath
    if ($folder -eq 'Programs') { $shortcut.Arguments += ' --open' }
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.Description = 'agmsg Monitor'
    $shortcut.Save()
}
Start-Process -FilePath $link -WindowStyle Hidden
