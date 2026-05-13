@echo off
title ResiSync LDAP Directory Server
echo.
echo  ResiSync LDAP Directory Server
echo  ================================
echo  This window must stay open while UniFi syncs residents.
echo.

set API_URL=https://30d67f48-3768-49c7-a7c3-6fdc7049d0b3-00-1bvoh526v9nxo.janeway.replit.dev/api
set BIND_PASSWORD=HarpersLDAP2026

if not exist "%~dp0node_modules" (
  echo  Installing dependencies (one-time)...
  call npm install --prefix "%~dp0"
  echo.
)

node "%~dp0start.js" --api-url "%API_URL%" --bind-password "%BIND_PASSWORD%"

echo.
echo  Server stopped. Press any key to close.
pause >nul
