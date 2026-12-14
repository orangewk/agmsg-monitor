@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath node.exe -ArgumentList 'monitor.mts'"
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:19580/
