@echo off
chcp 65001 >nul
title Bot Studio - رابط عام
cd /d "%~dp0"
setlocal enabledelayedexpansion

set CF=%~dp0tools\cloudflared.exe
set LOG=%TEMP%\botstudio-tunnel.log
set URLFILE=%TEMP%\botstudio-url.txt

echo.
echo   رابط عام للمنصة
echo   ---------------
echo.

if not exist "tools" mkdir "tools"

if not exist "%CF%" (
  echo   بننزل أداة الاتصال مرة واحدة بس...
  powershell -NoProfile -Command "try { Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile '%CF%' -UseBasicParsing; exit 0 } catch { exit 1 }"
  if errorlevel 1 goto downloadfail
  echo   نزلت.
  echo.
)

echo   تأكد إن نافذة start-windows.bat شغالة، وبعدها سيبنا نطلع الرابط.
echo.

if exist "%LOG%" del "%LOG%" >nul 2>nul
if exist "%URLFILE%" del "%URLFILE%" >nul 2>nul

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
echo   +--------------------------------------------------------------+
echo   ^|                                                              ^|
echo   ^|   الرابط العام جاهز. انسخه كله:                              ^|
echo   ^|                                                              ^|
echo   ^|   !FOUND!
echo   ^|                                                              ^|
echo   +--------------------------------------------------------------+
echo.
echo   هذا الرابط يتحط في Meta كـ Webhook، وفي خانة «رابط المنصة».
echo   خلي هذي النافذة مفتوحة. لو قفلتها، الرابط يوقف.
echo.
echo   ملاحظة: الرابط بيتغير كل مرة تفتح البرنامج.
echo.
pause
exit /b 0

:nourl
echo.
echo   ما قدرنا نطلع الرابط.
echo.
echo   جرّب هذه الخطوات:
echo   ١) اتأكد إن المنصة شغالة على http://localhost:3000
echo   ٢) اتأكد إن النت شغال
echo   ٣) جرب مرة ثانية
echo.
echo   آخر ما كتبته الأداة:
echo   ---------------------------------------------------
type "%LOG%"
echo   ---------------------------------------------------
pause
exit /b 1

:downloadfail
echo.
echo   ما قدرنا ننزل أداة الاتصال.
echo.
echo   اعملها بإيدك:
echo   ١) افتح هذا الرابط في المتصفح:
echo      https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
echo   ٢) الملف ينزل باسم cloudflared-windows-amd64.exe
echo   ٣) غير اسمه لـ cloudflared.exe وحطه في فولدر tools جوة فولدر المنصة
echo   ٤) شغل tunnel-windows.bat مرة ثانية
echo.
pause
exit /b 1
