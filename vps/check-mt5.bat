@echo off
title Kanairy MT5 check
cd /d "%~dp0"
echo Memory on this server:
node -e "const o=require('os');console.log('  free '+Math.round(o.freemem()/1048576)+' MB of '+Math.round(o.totalmem()/1048576)+' MB, '+o.cpus().length+' CPU(s)')"
echo.
echo MT5 and Python processes:
tasklist /fi "imagename eq terminal64.exe"
tasklist /fi "imagename eq python.exe"
echo.
echo If free memory is under 300 MB, the server is too small for the MT5 copies it is running.
echo Close extra MT5 windows (stop-other-mt5.bat) or choose a server with more memory, then run fix-everything.bat.
pause
