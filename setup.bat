@echo off
REM One-time setup: creates a Python 3.12 virtual environment and installs dependencies.
cd /d "%~dp0"
py -3.12 -m venv .venv || (echo Python 3.12 not found. Install it from python.org first. & pause & exit /b 1)
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if not exist docs mkdir docs
echo.
echo Setup complete. Put your resume/papers in the docs folder, then double-click run.bat
pause
