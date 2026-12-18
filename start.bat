@echo off
cd /d "%~dp0"
echo RadioPartsBY Bot - start
echo ==============================
if not exist "node_modules\" (
  echo [1/2] npm install...
  call npm install
  if errorlevel 1 (
    echo FAILED: npm install
    pause
    exit /b 1
  )
) else (
  echo [1/2] deps ok
)
if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
    echo EDIT .env AND PUT YOUR BOT_TOKEN, THEN RUN AGAIN
    notepad ".env"
    pause
    exit /b 1
  ) else (
    echo NO .env AND NO .env.example
    pause
    exit /b 1
  )
)
echo [2/2] run node index.js
echo ==============================
node index.js
echo ==============================
echo bot stopped
pause
