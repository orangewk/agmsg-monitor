@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0Install-Monitor.ps1"
if errorlevel 1 (
  echo Installation did not complete.
  pause
  exit /b 1
)
pause
