@echo off
cd /d "%~dp0"
rem npm install is quick when nothing changed, and picks up new dependencies after an update
call npm install --no-audit --no-fund || (echo npm install failed & pause & exit /b 1)
call npm start
