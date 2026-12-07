@echo off
setlocal
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo Stopping Strata Engine and Studio WebUI...
if exist "%ROOT%\logs\strata-server.pid" (
  for /f "usebackq delims=" %%P in ("%ROOT%\logs\strata-server.pid") do taskkill /T /F /PID %%P >nul 2>nul
  del /f /q "%ROOT%\logs\strata-server.pid" >nul 2>nul
)
taskkill /F /IM strata.exe >nul 2>nul
taskkill /F /IM strata-vision.exe >nul 2>nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*webui*server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Stopped.
