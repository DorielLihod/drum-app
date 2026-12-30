@echo off
cd /d "%~dp0"
title Drum separator
if not exist ".venv\Scripts\python.exe" (
  echo Please double-click install.bat first.
  pause
  exit /b 1
)
if not exist input mkdir input
if not exist output mkdir output
start "" explorer "%~dp0input"
.venv\Scripts\python.exe separate.py %*
pause
