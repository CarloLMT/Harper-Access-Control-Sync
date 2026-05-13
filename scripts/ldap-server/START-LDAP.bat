@echo off
title ResiSync LDAP Directory Server
echo.
echo  ResiSync LDAP Directory Server
echo  ================================
echo  This window must stay open while UniFi syncs residents.
echo.

REM ── Edit these two values ──────────────────────────────────────────────────
set API_URL=https://YOUR-REPLIT-DOMAIN/api
set BIND_PASSWORD=change-me-to-something-secret
REM ──────────────────────────────────────────────────────────────────────────

if not exist "%~dp0node_modules" (
  echo  Installing dependencies (one-time)...
  call npm install --prefix "%~dp0"
  echo.
)

node "%~dp0start.js" --api-url "%API_URL%" --bind-password "%BIND_PASSWORD%"

echo.
echo  Server stopped. Press any key to close.
pause >nul
