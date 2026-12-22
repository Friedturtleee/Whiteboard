@echo off
chcp 65001 >nul
rem Create / update the Cloudflare Worker that powers cloud boards. Safe to run again.
setlocal
cd /d "%~dp0"
title CP Whiteboard - cloud setup

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install the LTS version from https://nodejs.org
  pause
  exit /b 1
)

node server\setup-cloud.mjs
pause
