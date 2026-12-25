# PowerShell 7. Run one foreground CPU-heavy job at a time in this Windows session.
[CmdletBinding(PositionalBinding=$false)]
param([Parameter(Mandatory)][string]$Program, [string[]]$Arguments = @())
$ErrorActionPreference = 'Stop'
$exe = (Get-Command -Name $Program -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($env:AGMSG_CPU_QUEUE_OWNER) { throw 'Already running inside the CPU queue. Run the inner command directly.' }
$mutex = [Threading.Mutex]::new($false, 'Local\OrangeHeavyCpuJob-v1')
$held = $false
$code = 1
try {
    try {
        $held = $mutex.WaitOne(0)
        if (!$held) {
            Write-Host 'Waiting for the current heavy CPU job to finish.'
            while (!$held) { $held = $mutex.WaitOne(1000) }
        }
    } catch [Threading.AbandonedMutexException] {
        $held = $true
        Write-Warning 'The previous launcher exited unexpectedly. Check for orphaned workers.'
    }
    $env:AGMSG_CPU_QUEUE_OWNER = "$PID"
    & $exe @Arguments
    $code = $LASTEXITCODE
} finally {
    $env:AGMSG_CPU_QUEUE_OWNER = $null
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
exit $code
