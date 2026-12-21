@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title Positron
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
    echo 请先安装 Node.js 22 或更新版本。
    pause
    popd
    exit /b 1
)
node.exe tools\quick-start.mjs
set "result=%errorlevel%"
if not "%result%"=="0" pause
popd
exit /b %result%
