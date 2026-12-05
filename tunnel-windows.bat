@echo off
title Bot Studio - public link
cd /d "%~dp0"
setlocal enabledelayedexpansion

set CF=%~dp0tools\cloudflared.exe
set LOG=%TEMP%\botstudio-tunnel.log

echo.
echo   Public link for the platform
echo   ---------------------------
echo.

if not exist "tools" mkdir "tools"

if not exist "%CF%" (
  echo   Downloading the tunnel tool once. This takes a moment.
  powershell -NoProfile -Command "try { Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile '%CF%' -UseBasicParsing; exit 0 } catch { exit 1 }"
  if errorlevel 1 goto downloadfail
  echo   Done.
  echo.
)

echo   Keep start-windows.bat running. Getting the link now...
echo.

if exist "%LOG%" del "%LOG%" >nul 2>nul

start "" /b "%CF%" tunnel --url http://localhost:3000 --no-autoupdate > "%LOG%" 2>&1

set FOUND=
for /l %%i in (1,1,40) do (
  if not defined FOUND (
    timeout /t 2 >nul
    for /f "delims=" %%u in ('powershell -NoProfile -Command "if (Test-Path '%LOG%') { $m = Select-String -Path '%LOG%' -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches; if ($m) { $m.Matches[0].Value } }"') do set FOUND=%%u
  )
)

if not defined FOUND goto nourl

echo.
echo   ================================================================
echo    PUBLIC URL - copy this whole line:
echo.
echo    !FOUND!
echo.
echo   ================================================================
echo.
echo   Where to paste it:
echo    - Meta: WhatsApp - Configuration - Webhook - Edit
echo      the URL plus /webhook/whatsapp
echo    - Platform: Notifications page - "Platform link" field
echo      the same URL, WITHOUT /webhook/whatsapp
echo.
echo   Keep this window open. If you close it, the link stops working.
echo   The link changes every time you open this file.
echo.
pause
exit /b 0

:nourl
echo.
echo   Could not get the public URL.
echo.
echo   1) Make sure the platform is running at http://localhost:3000
echo   2) Make sure the internet works
echo   3) Run this file again
echo.
echo   Last lines from the tunnel tool:
echo   ---------------------------------------------------
type "%LOG%"
echo   ---------------------------------------------------
pause
exit /b 1

:downloadfail
echo.
echo   Could not download the tunnel tool.
echo.
echo   Do it by hand:
echo   1) Open this link in the browser:
echo      https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
echo   2) The file downloads as cloudflared-windows-amd64.exe
echo   3) Rename it to cloudflared.exe and put it in the tools folder
echo      inside the platform folder
echo   4) Run tunnel-windows.bat again
echo.
pause
exit /b 1
