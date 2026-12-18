@echo off
cd /d "%~dp0"
title RadioPartsBY Bot (auto-restart)
echo ==========================================
echo  RadioPartsBY Bot - AUTO-RESTART mode
echo  If bot crashes - it restarts in 3 sec.
echo  Press Ctrl+C (twice) in this window to stop.
echo ==========================================

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: node.js not found in PATH. Install from https://nodejs.org
  pause
  exit /b 1
)

if not exist ".env" (
  echo ERROR: .env file not found. Create it from .env.example with your BOT_TOKEN.
  pause
  exit /b 1
)

:loop
echo.
echo [%date% %time%] starting bot...
echo ------------------------------------------
node index.js
echo ------------------------------------------
echo [%date% %time%] bot exited (code %errorlevel%)
echo restarting in 3 seconds... press Ctrl+C to stop
timeout /t 3 /nobreak >nul
goto loop
