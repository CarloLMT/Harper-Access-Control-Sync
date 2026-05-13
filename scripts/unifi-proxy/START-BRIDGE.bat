@echo off
title ResiSync UniFi Bridge
echo.
echo  Starting ResiSync UniFi Bridge...
echo  This window must stay open while using the app.
echo.

node "%~dp0start.js" ^
  --ngrok gully-protrude-eliminate.ngrok-free.dev ^
  --site palmetto-fabric:192.168.1.1:443 ^
  --site palmetto-nvr:192.168.1.107:12445

echo.
echo  Bridge stopped. Press any key to close.
pause >nul
