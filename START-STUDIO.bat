@echo off
setlocal
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PROFILE=%~1"
if "%PROFILE%"=="" set "PROFILE=gsq-rco-iq3xxs-262k-q8"

echo ============================================================
echo   Qwen4-35B-A3B Strata Studio v3.0 + Pi Agent WebUI
echo   Root:    %ROOT%
echo   Profile: %PROFILE%
echo ============================================================
echo.

echo [1/2] Starting Strata Engine (http://127.0.0.1:8095)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\switch-strata.ps1" -ProfileId "%PROFILE%" -Port 8095
if errorlevel 1 (
  echo [ERROR] Strata failed to start. Check the logs folder.
  pause
  exit /b 1
)

echo.
echo [2/2] Starting Studio WebUI (http://127.0.0.1:8787)...
start "Qwen4 Strata Studio WebUI" /min cmd /c "cd /d "%ROOT%\webui" && set PORT=8787&& set STRATA_URL=http://127.0.0.1:8095&& set PI_PROVIDER=strata-local&& set PI_MODEL=qwen4-35b-a3b-ud-iq3_xxs&& node server.mjs"
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:8787"
echo.
echo Ready! WebUI: http://127.0.0.1:8787   Strata API: http://127.0.0.1:8095/v1
echo Run STOP-STUDIO.bat to shut down both servers cleanly.
