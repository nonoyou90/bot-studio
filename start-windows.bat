@echo off
title Bot Studio
cd /d "%~dp0"

echo.
echo   Bot Studio
echo   ----------
echo.

where node >nul 2>nul
if errorlevel 1 goto nonode

for /f "delims=" %%v in ('node -v') do set NODEVER=%%v
echo   Node found: %NODEVER%
echo.

if not exist "node_modules" (
  echo   First run: installing packages. This takes a minute or two.
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 goto installfail
  echo.
)

echo   Preparing the demo data...
node seed-demo.js --if-empty
if errorlevel 1 goto seedfail
echo.

echo   Starting Bot Studio...
echo   If a red error shows up, take a photo of this window and send it.
echo.

rem Open the browser after a short wait, so the server is up first.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 6; Start-Process 'http://localhost:3000'"

call npm start
echo.
echo   The platform stopped.
echo   If that was not on purpose, read the error above.
pause
exit /b 0

:nonode
echo   Node.js was not found on this computer.
echo.
echo   1) Open this link: https://nodejs.org/en/download
echo   2) Download the LTS version and install it (Next, Next, Finish).
echo   3) Close this window and run start-windows.bat again.
echo.
pause
exit /b 1

:installfail
echo   Installing the packages failed.
echo   Check the internet connection and run this file again.
pause
exit /b 1

:seedfail
echo   Preparing the demo data failed. The reason is printed above.
echo   Take a photo of this window and send it.
pause
exit /b 1
