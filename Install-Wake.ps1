# Copies wake.mts and starts it at every logon. Write the settings to monitor.local.json in the destination first.
# -CopyOnly copies and checks the files without registering the task. -Remove takes the task away and keeps the files.
[CmdletBinding()]
param([string]$Destination = (Join-Path $HOME '.local\share\agmsg-monitor-wake'), [switch]$CopyOnly, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$task = 'agmsg-monitor-wake'
$known = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
if ($Remove) {
    if ($known) { Stop-ScheduledTask -TaskName $task; Unregister-ScheduledTask -TaskName $task -Confirm:$false }
    Write-Host 'Task removed.'
    return
}
if ($known -and $known.State -eq 'Running' -and !$CopyOnly) { throw 'Already running. Use -Remove first.' }
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
if ([version]((& $node --version).TrimStart('v')) -lt [version]'24.0') { throw 'Node.js 24 or later is required.' }
if (!(Get-Command gh.exe -CommandType Application -ErrorAction SilentlyContinue)) { throw 'Install GitHub CLI and sign in first.' }
New-Item -ItemType Directory -Path (Join-Path $Destination 'agmsg-monitor') -Force | Out-Null
foreach ($file in 'wake.mts', 'agmsg-monitor\check.mts', 'agmsg-monitor\flow.mts') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $Destination $file)
}
if (!(Test-Path (Join-Path $Destination 'monitor.local.json'))) { throw "Write $Destination\monitor.local.json first, then run this again." }
& $node (Join-Path $Destination 'wake.mts') --check
if ($LASTEXITCODE) { throw 'The settings are not valid.' }
if ($CopyOnly) { return }
# conhost --headless keeps a console window from opening.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -WorkingDirectory $Destination `
    -Argument ('--headless "{0}" "{1}"' -f $node, (Join-Path $Destination 'wake.mts'))
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $task
Write-Host "Started. Log: $HOME\.local\state\agmsg-monitor\wake.log"
