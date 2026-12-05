@echo off
chcp 65001 >nul
title Bot Studio
cd /d "%~dp0"

echo.
echo   Bot Studio
echo   ----------
echo.

where node >nul 2>nul
if errorlevel 1 goto nonode

for /f "delims=" %%v in ('node -v') do set NODEVER=%%v
echo   Node موجود: %NODEVER%
echo.

if not exist "node_modules" (
  echo   أول مرة: بنجهز الملفات. خد دقيقتين.
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 goto installfail
  echo.
)

echo   بنشغل المنصة...
echo   لو طلع أي خطأ أحمر، صوره وابعته.
echo.

rem افتح المتصفح بعد 6 ثواني، عشان السيرفر يلحق يقوم.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 6; Start-Process 'http://localhost:3000'"

call npm start
echo.
echo   المنصة وقفت.
echo   لو هذا مو مقصود، شوف الخطأ اللي فوق.
pause
exit /b 0

:nonode
echo   ما لقينا Node على الجهاز.
echo.
echo   ١) افتح هذا الرابط:  https://nodejs.org/ar
echo   ٢) نزل النسخة LTS وثبتها (Next Next Finish).
echo   ٣) اقفل هذه النافذة، وافتح start-windows.bat مرة ثانية.
echo.
pause
exit /b 1

:installfail
echo   تعبت الملفات ما نزلت.
echo   تأكد إن النت شغال، وجرب مرة ثانية.
pause
exit /b 1
