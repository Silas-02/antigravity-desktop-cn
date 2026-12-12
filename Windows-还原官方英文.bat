@echo off
title Antigravity Desktop 简体中文汉化 - 还原向导

rem Enable ANSI colors (skip PowerShell probe inside Windows Terminal)
set "C_RESET="
set "C_BOLD="
set "C_DIM="
set "C_CYAN="
set "C_GREEN="
set "C_YELLOW="
set "C_RED="
if not defined NO_COLOR (
    if not defined WT_SESSION (
        powershell -NoProfile -Command "" >nul 2>nul
    )
    for /f %%e in ('echo prompt $E^| cmd') do set "ESC=%%e"
)
if defined ESC (
    set "C_RESET=%ESC%[0m"
    set "C_BOLD=%ESC%[1m"
    set "C_DIM=%ESC%[90m"
    set "C_CYAN=%ESC%[36m"
    set "C_GREEN=%ESC%[92m"
    set "C_YELLOW=%ESC%[93m"
    set "C_RED=%ESC%[91m"
)

set "NODE_CMD=node"
where node >nul 2>nul
if %errorlevel%==0 goto NODE_READY

if exist "C:\Program Files\nodejs\node.exe" (
    set "NODE_CMD=C:\Program Files\nodejs\node.exe"
    set "PATH=C:\Program Files\nodejs;%PATH%"
    goto NODE_READY
)
if exist "C:\Program Files (x86)\nodejs\node.exe" (
    set "NODE_CMD=C:\Program Files (x86)\nodejs\node.exe"
    set "PATH=C:\Program Files (x86)\nodejs;%PATH%"
    goto NODE_READY
)
if exist "%LOCALAPPDATA%\Programs\node\node.exe" (
    set "NODE_CMD=%LOCALAPPDATA%\Programs\node\node.exe"
    set "PATH=%LOCALAPPDATA%\Programs\node;%PATH%"
    goto NODE_READY
)

echo.
echo   %C_RED%×%C_RESET% %C_BOLD%未检测到 Node.js 运行环境%C_RESET%
echo   %C_DIM%│ Antigravity Desktop 简体中文汉化需要基础 Node.js 支持（建议 LTS 版本）。%C_RESET%
echo   %C_DIM%│ 请前往 https://nodejs.org/ 下载安装最新 LTS 版本。%C_RESET%
echo   %C_RED%╰─%C_RESET% %C_DIM%安装完成后，重新双击运行此脚本即可。%C_RESET%
echo.
pause
exit /b 1

:NODE_READY

set "PKG_VERSION="
for /f "usebackq delims=" %%v in (`node -e "try{const m=require('fs').readFileSync(process.argv[1],'utf8').match(/Version-(v\d+\.\d+\.\d+)/);if(m)console.log(m[1]);}catch{}" "%~dp0README.md"`) do set "PKG_VERSION=%%v"
if "%PKG_VERSION%"=="" set "PKG_VERSION=latest"

set "VER_SPACES=                      "
set "_v=%PKG_VERSION%"
:PAD_LOOP
if defined _v (
    set "_v=%_v:~1%"
    set "VER_SPACES=%VER_SPACES:~1%"
    goto PAD_LOOP
)
if "%VER_SPACES%"=="" set "VER_SPACES= "

echo.
echo %C_CYAN%╭──────────────────────────────────────────────────────────╮%C_RESET%
echo %C_CYAN%│%C_RESET%  %C_BOLD%Antigravity Desktop 简体中文汉化%C_RESET%%VER_SPACES%%C_CYAN%%C_BOLD%%PKG_VERSION%%C_RESET%  %C_CYAN%│%C_RESET%
echo %C_CYAN%│%C_RESET%  %C_DIM%还原向导 · Windows · 从备份恢复官方原版英文%C_RESET%             %C_CYAN%│%C_RESET%
echo %C_CYAN%╰──────────────────────────────────────────────────────────╯%C_RESET%

echo.
echo   %C_CYAN%●%C_RESET% %C_BOLD%[1/2] 正在还原官方原版英文%C_RESET%
echo   %C_DIM%│ 正在从备份恢复原始客户端资源...%C_RESET%
echo.
"%NODE_CMD%" "%~dp0localization_engine.js" --huifu %*

if %errorlevel% neq 0 goto FAIL

echo.
echo   %C_GREEN%√%C_RESET% %C_BOLD%[2/2] 已无损恢复为官方原版英文%C_RESET%
echo   %C_GREEN%╰─%C_RESET% %C_DIM%请重启 Antigravity Desktop 以生效。%C_RESET%
echo.
echo   %C_DIM%窗口将在 5 秒后自动关闭（按任意键立即退出）...%C_RESET%
timeout /t 5 >nul 2>nul || ping -n 6 127.0.0.1 >nul
exit /b 0

:FAIL
echo.
echo   %C_RED%×%C_RESET% %C_BOLD%还原失败，请检查上方错误详情。%C_RESET%
echo   %C_RED%╰─%C_RESET% %C_DIM%如提示权限不足，请右键选择“以管理员身份运行”。%C_RESET%
echo.
pause
exit /b 1
