@echo off
cd /d "%~dp0"
title Drum separator - Google Drive
if not exist ".venv\Scripts\python.exe" (
  echo Please double-click install.bat first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe separate.py --connect-drive
pause
