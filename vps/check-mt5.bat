@echo off
title Kanairy MT5 check
echo Memory and MT5 processes on this server:
wmic OS get FreePhysicalMemory,TotalVisibleMemorySize /value
tasklist /fi "imagename eq terminal64.exe"
tasklist /fi "imagename eq python.exe"
echo.
echo If free memory is under 300000 (KB), the server is too small for several MT5 copies.
echo Close extra MT5 windows (stop-other-mt5.bat), or restart the server, then start-kanairy.bat.
pause
