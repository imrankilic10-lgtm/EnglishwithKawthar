@echo off
title English with Kawthar - platform
cd /d "%~dp0web"
where npm >nul 2>nul || (echo Node.js bulunamadi. https://nodejs.org adresinden LTS surumunu kurup tekrar deneyin. & pause & exit /b)
if not exist node_modules (echo Ilk kurulum yapiliyor, biraz bekleyin... & call npm install)
echo Platform baslatiliyor. Bu pencere acik kaldigi surece http://localhost:5173 calisir.
start "" cmd /c "timeout /t 5 >nul & start http://localhost:5173"
call npm run dev -- --port 5173
echo.
echo Platform durdu. Hata mesaji varsa bu pencerenin ekran goruntusunu gonderin.
pause
