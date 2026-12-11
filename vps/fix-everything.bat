@echo off
title Kanairy fix everything
cd /d "%~dp0"
rem Needs Administrator (firewall, Defender and MT5 settings). Ask for it if missing.
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for Administrator permission...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is missing. Run start-kanairy.bat first, it installs it.
  pause
  exit /b
)

echo.
echo [1/5] Telling Windows Defender to skip the Kanairy and MT5 folders (MT5 starts much faster)...
powershell -NoProfile -Command "try { Add-MpPreference -ExclusionPath ($env:ProgramData + '\Kanairy'), '%~dp0' -ErrorAction Stop; 'done' } catch { 'skipped: ' + $_.Exception.Message }"

echo.
echo [2/5] Updating the MT5 reader package for Python...
python -m pip install --upgrade -r requirements.txt >nul 2>&1
if errorlevel 1 (echo skipped: could not update. Python or internet is not available, the installed one is kept.) else (echo done)

echo.
echo [3/5] Setting the power plan to High performance...
powercfg /setactive SCHEME_MIN >nul 2>&1
if errorlevel 1 (echo skipped: this server has no power plans.) else (echo done)

echo.
echo [4/5] Optional: close MT5 windows that are NOT Kanairy's own copies (they eat memory and slow every sign-in).
choice /c YN /t 10 /d N /m "Close the other MT5 windows now"
if not errorlevel 2 powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-other-mt5.ps1"

echo.
echo [5/5] Checking memory, MT5 copies, leftovers and repairing what is safe...
node doctor.js --fix
echo.
echo Report saved in data\doctor-report.txt
echo If it says Kanairy server is NOT running, double-click start-kanairy.bat and run this again.
echo Nothing here changes your broker accounts or places any trade.
pause
