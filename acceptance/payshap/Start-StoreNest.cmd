@echo off
cd /d "%~dp0"
call npm ci --include=optional --no-audit --no-fund
if errorlevel 1 goto failed
node local.cjs
if errorlevel 1 goto failed
exit /b 0
:failed
echo Check that Node.js 24 and npm are installed, then try again from a clean terminal.
pause
