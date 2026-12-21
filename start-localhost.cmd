@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title CP Whiteboard - localhost

where node >nul 2>nul
if errorlevel 1 (
    echo 找不到 Node.js，請先到 https://nodejs.org 安裝 LTS 版本後再執行。
    pause
    exit /b 1
)

node dev-server.mjs --open %*
pause
