@echo off
start "" cmd /c "npm start"
timeout /t 3 /nobreak >nul
start http://localhost:3000
