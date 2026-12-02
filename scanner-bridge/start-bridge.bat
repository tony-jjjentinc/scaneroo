@echo off
rem Starts the scan bridge. Extra arguments are passed through, e.g.:
rem   start-bridge.bat --backend mock       (no scanner needed)
rem   start-bridge.bat --backend naps2      (force TWAIN via NAPS2)
cd /d "%~dp0"
where py >nul 2>nul && (set PY=py) || (set PY=python)
%PY% -m pip install -q --disable-pip-version-check -r requirements.txt || goto :err
%PY% bridge.py %*
goto :eof
:err
echo Failed to install Python requirements.
pause
