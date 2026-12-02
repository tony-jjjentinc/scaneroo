@echo off
rem Starts the scanner bridge and both web apps, each in its own window, then opens the browser.
rem   start-demo.bat         use the real scanner
rem   start-demo.bat mock    simulated scanner (rehearsal, no hardware needed)
cd /d "%~dp0"
set BRIDGE_ARGS=
if /i "%~1"=="mock" set BRIDGE_ARGS=--backend mock

start "Scanner bridge" cmd /k call scanner-bridge\start-bridge.bat %BRIDGE_ARGS%
start "Document app - port 3000" cmd /k call web-demo\start-web.bat
start "Expense Claims app - port 4000" cmd /k call integration-demo\start-integration.bat

echo Waiting for the servers to start...
timeout /t 8 /nobreak >nul
start "" http://localhost:3000
start "" http://localhost:4000
