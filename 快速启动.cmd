@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title WebSharp
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
    echo 请先安装 Node.js 22 或更新版本。
    pause
    popd
    exit /b 1
)
if not exist node_modules\playwright\package.json (
    call corepack.cmd pnpm install --frozen-lockfile
    if errorlevel 1 (
        pause
        popd
        exit /b 1
    )
)
node.exe tools\quick-start.mjs %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
popd
exit /b %result%
