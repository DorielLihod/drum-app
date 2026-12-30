@echo off
setlocal
cd /d "%~dp0"
title Drum separator - install

where uv >nul 2>nul
if errorlevel 1 if not exist "%USERPROFILE%\.local\bin\uv.exe" (
  echo Installing uv, a small tool that sets up Python...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
)
set "PATH=%USERPROFILE%\.local\bin;%PATH%"
where uv >nul 2>nul
if errorlevel 1 goto failed

echo.
echo Installing the program. This can take several minutes...
uv sync --frozen --no-dev --no-install-package torch --no-install-package torchvision
if errorlevel 1 goto failed

set "TORCH=https://download.pytorch.org/whl/cu126"
where nvidia-smi >nul 2>nul
if errorlevel 1 (
  echo No NVIDIA graphics card found, installing the slower processor version.
  set "TORCH=https://download.pytorch.org/whl/cpu"
)
echo.
echo Downloading the AI engine. This is a large download, about 2.5 GB with a graphics card...
uv pip install --python .venv torch==2.14.1 torchvision==0.29.1 --index-url %TORCH%
if errorlevel 1 goto failed

.venv\Scripts\python.exe -c "import torch; print('Graphics card:', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'not in use')"
if errorlevel 1 goto failed
echo.
echo Installed. Now double-click start.bat
pause
exit /b 0

:failed
echo.
echo Installation did not finish. Take a photo of this window so the problem can be found.
pause
exit /b 1
