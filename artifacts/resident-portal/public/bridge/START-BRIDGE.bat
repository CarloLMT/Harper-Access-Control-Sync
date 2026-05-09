@echo off
title ResiSync UniFi Bridge — Harpers Preserve HOA
echo.
echo  ============================================================
echo   ResiSync Bridge — Harpers Preserve HOA
echo   Palmetto UDM Pro: 192.168.1.1:12445
echo  ============================================================
echo.
echo  Starting bridge... (keep this window open)
echo.
node "%~dp0start.js" --ngrok gully-protrude-eliminate.ngrok-free.dev --site palmetto:192.168.1.1:12445
echo.
echo  Bridge stopped. Press any key to close.
pause >nul
