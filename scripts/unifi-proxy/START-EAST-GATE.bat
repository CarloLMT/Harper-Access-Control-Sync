@echo off
title ResiSync East Gate Bridge
echo.
echo  Starting ResiSync East Gate Bridge...
echo  This window must stay open while using the app.
echo.

node "%~dp0start.js" ^
  --ngrok eastgatereplit.ngrok.app ^
  --site east-gate-nvr:192.168.1.130:12445

echo.
echo  Bridge stopped. Press any key to close.
pause >nul
