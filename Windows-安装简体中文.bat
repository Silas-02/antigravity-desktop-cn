@echo off
title Antigravity Desktop 简体中文汉化 - 安装向导

rem Enable ANSI colors (skip PowerShell probe inside Windows Terminal)
set "C_RESET="
set "C_BOLD="
set "C_DIM="
set "C_CYAN="
set "C_BLUE="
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
    set "C_BLUE=%ESC%[94m"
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
echo %C_CYAN%│%C_RESET%  %C_DIM%安装向导 · Windows · 原生离线注入 · 支持无损还原%C_RESET%        %C_CYAN%│%C_RESET%
echo %C_CYAN%╰──────────────────────────────────────────────────────────╯%C_RESET%

set "HAS_OPT_ARG="
for %%a in (%*) do (
    if "%%~a"=="--context-monitor" set "HAS_OPT_ARG=1"
    if "%%~a"=="--with-context-monitor" set "HAS_OPT_ARG=1"
    if "%%~a"=="--no-context-monitor" set "HAS_OPT_ARG=1"
    if "%%~a"=="--plugin-translator" set "HAS_OPT_ARG=1"
    if "%%~a"=="--with-plugin-translator" set "HAS_OPT_ARG=1"
    if "%%~a"=="--no-plugin-translator" set "HAS_OPT_ARG=1"
)

set "OPT_ARGS="
if defined HAS_OPT_ARG goto RUN_INSTALL

echo.
echo   %C_CYAN%┌─%C_RESET% %C_BOLD%安装模式%C_RESET% %C_DIM%─────────────────────────────────────────────%C_RESET%%C_CYAN%┐%C_RESET%
echo   %C_CYAN%│%C_RESET%                                                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%  %C_CYAN%%C_BOLD%[1]%C_RESET% %C_BOLD%◆ 仅安装简体中文汉化%C_RESET%                              %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%        %C_DIM%纯界面本地化，轻量零侵入%C_RESET%                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%                                                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%  %C_BLUE%%C_BOLD%[2]%C_RESET% %C_BOLD%◇ 简体中文汉化 + 上下文窗口与速率监控%C_RESET%             %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%        %C_DIM%附带工具栏生成速率胶囊、缓存命中与分类构成面板%C_RESET%  %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%                                                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%  %C_BLUE%%C_BOLD%[3]%C_RESET% %C_BOLD%◇ 简体中文汉化 + 插件详情页按需翻译%C_RESET%               %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%        %C_DIM%免费多源降级 / 自配 LLM，默认中文可选双语并本地缓存%C_RESET%   %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%                                                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%  %C_GREEN%%C_BOLD%[4]%C_RESET% %C_BOLD%★ 完整增强版（汉化 + 上下文监控 + 插件详情翻译）%C_RESET%  %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%        %C_DIM%一次开启全部可选增强模块%C_RESET%                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%│%C_RESET%                                                        %C_CYAN%│%C_RESET%
echo   %C_CYAN%└────────────────────────────────────────────────────────┘%C_RESET%
echo.
set "OPT_CHOICE=1"
set /p "OPT_CHOICE=  %C_CYAN%→%C_RESET% 请输入选项 [1/2/3/4]（直接按 Enter 选择 1）: "
set "OPT_ARGS=--no-context-monitor --no-plugin-translator"
if "%OPT_CHOICE%"=="2" set "OPT_ARGS=--context-monitor --no-plugin-translator"
if "%OPT_CHOICE%"=="3" set "OPT_ARGS=--no-context-monitor --plugin-translator"
if "%OPT_CHOICE%"=="4" set "OPT_ARGS=--context-monitor --plugin-translator"

:RUN_INSTALL
echo.
echo   %C_CYAN%●%C_RESET% %C_BOLD%[1/2] 正在部署简体中文汉化%C_RESET%
echo   %C_DIM%│ 正在解析并修补客户端核心资源...%C_RESET%
echo.
"%NODE_CMD%" "%~dp0localization_engine.js" %OPT_ARGS% %*

if %errorlevel% neq 0 goto FAIL

echo.
echo   %C_GREEN%√%C_RESET% %C_BOLD%[2/2] 简体中文汉化部署完成%C_RESET%
echo   %C_GREEN%╰─%C_RESET% %C_DIM%请重启 Antigravity Desktop 以应用最新简体中文界面。%C_RESET%
echo.
echo   %C_DIM%窗口将在 5 秒后自动关闭（按任意键立即退出）...%C_RESET%
timeout /t 5 >nul 2>nul || ping -n 6 127.0.0.1 >nul
exit /b 0

:FAIL
echo.
echo   %C_RED%×%C_RESET% %C_BOLD%部署失败，请检查上方错误详情。%C_RESET%
echo   %C_RED%╰─%C_RESET% %C_DIM%如提示权限不足，请右键选择“以管理员身份运行”。%C_RESET%
echo.
pause
exit /b 1
