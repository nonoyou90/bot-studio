@echo off
chcp 65001 >nul
title Bot Studio
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed.
  echo   Download the LTS version from https://nodejs.org then run this file again.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo [1/3] Installing packages for the first time... this may take a minute
  call npm install
  if errorlevel 1 (
    echo.
    echo   Install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

if not exist data\botstudio.db (
  echo [2/3] Creating the demo data...
  call npm run seed
)

echo [3/3] Starting Bot Studio on http://localhost:3000
echo.
echo   Owner panel : http://localhost:3000/admin    password: admin123
echo   Client panel: http://localhost:3000/portal   BS-100001 / 0112345678
echo   Test chat   : http://localhost:3000/chat
echo.
echo   Keep this window open. Close it to stop the server.
echo.

start "" cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node server.js
pause
