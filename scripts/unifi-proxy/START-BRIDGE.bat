@echo off
title ResiSync UniFi Bridge
echo.
echo  Starting ResiSync UniFi Bridge...
echo  This window must stay open while using the app.
echo.
node "%~dp0start.js"
echo.
echo  Bridge stopped. Press any key to close.
pause >nul
