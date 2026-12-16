#!/usr/bin/env bash

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Ensure scripts have execute permission
chmod +x "$0" "$SCRIPT_DIR/install.sh" "$SCRIPT_DIR/uninstall.sh" "$SCRIPT_DIR"/*.command 2>/dev/null || true

OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Darwin" ]; then
    PLATFORM_LABEL="macOS"
else
    PLATFORM_LABEL="Linux"
fi

# Read current release version dynamically from README.md (single source of truth)
PKG_VERSION="$(grep -oE 'Version-v[0-9]+\.[0-9]+\.[0-9]+' "$SCRIPT_DIR/README.md" 2>/dev/null | head -n 1 | sed 's/^Version-//' || true)"

# ANSI color & visual helpers (auto-disabled when not a TTY or NO_COLOR is set)
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    C_RESET='\033[0m'
    C_BOLD='\033[1m'
    C_DIM='\033[2m'
    C_CYAN='\033[36m'
    C_BLUE='\033[34m'
    C_GREEN='\033[32m'
    C_YELLOW='\033[33m'
    C_RED='\033[31m'
else
    C_RESET=''
    C_BOLD=''
    C_DIM=''
    C_CYAN=''
    C_BLUE=''
    C_GREEN=''
    C_YELLOW=''
    C_RED=''
fi

print_banner() {
    local ver_text="${PKG_VERSION:-latest}"
    local ver_pad=$((20 - ${#ver_text}))
    [ "$ver_pad" -lt 1 ] && ver_pad=1
    local spaces
    spaces="$(printf '%*s' "$ver_pad" '')"
    echo ""
    printf "${C_CYAN}╭────────────────────────────────────────────────────────╮${C_RESET}\n"
    printf "${C_CYAN}│${C_RESET}  ${C_BOLD}Antigravity Desktop 简体中文汉化${C_RESET}%s${C_CYAN}${C_BOLD}%s${C_RESET}  ${C_CYAN}│${C_RESET}\n" "$spaces" "$ver_text"
    printf "${C_CYAN}│${C_RESET}  ${C_DIM}安装向导 · %-5s · 原生离线注入 · 支持无损还原${C_RESET}        ${C_CYAN}│${C_RESET}\n" "$PLATFORM_LABEL"
    printf "${C_CYAN}╰────────────────────────────────────────────────────────╯${C_RESET}\n"
}

print_mode_selector() {
    echo ""
    printf "  ${C_CYAN}┌─${C_RESET} ${C_BOLD}安装模式${C_RESET} ${C_DIM}────────────────────────────────────────────${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}  ${C_CYAN}${C_BOLD}[1]${C_RESET} ${C_BOLD}◆ 仅安装简体中文汉化${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}        ${C_DIM}纯界面本地化，轻量零侵入${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}  ${C_BLUE}${C_BOLD}[2]${C_RESET} ${C_BOLD}◈ 简体中文汉化 + 上下文窗口与速率监控${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}        ${C_DIM}附带工具栏生成速率胶囊、缓存命中与分类构成面板${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}  ${C_BLUE}${C_BOLD}[3]${C_RESET} ${C_BOLD}◈ 简体中文汉化 + 插件详情页按需翻译${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}        ${C_DIM}免费多源降级 / 自配 LLM，默认中文可选双语并本地缓存${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}  ${C_GREEN}${C_BOLD}[4]${C_RESET} ${C_BOLD}★ 完整增强版（汉化 + 上下文监控 + 插件详情翻译）${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}        ${C_DIM}一次开启全部可选增强模块${C_RESET}\n"
    printf "  ${C_CYAN}│${C_RESET}\n"
    printf "  ${C_CYAN}└───────────────────────────────────────────────────────${C_RESET}\n"
}

print_step_start() {
    echo ""
    printf "  ${C_CYAN}●${C_RESET} ${C_BOLD}%s${C_RESET}\n" "$1"
    printf "  ${C_DIM}│ %s${C_RESET}\n" "$2"
    echo ""
}

print_step_done() {
    echo ""
    printf "  ${C_GREEN}✔${C_RESET} ${C_BOLD}%s${C_RESET}\n" "$1"
    printf "  ${C_GREEN}╰─${C_RESET} ${C_DIM}%s${C_RESET}\n" "$2"
}

print_warn() {
    printf "  ${C_YELLOW}⚠${C_RESET} %s\n" "$1"
}

print_err() {
    printf "  ${C_RED}✖ %s${C_RESET}\n" "$1"
}

wait_on_error() {
    echo ""
    if [ -t 0 ]; then
        read -rp "按 Enter 键退出..." _
    elif [ -e /dev/tty ]; then
        read -rp "按 Enter 键退出..." _ </dev/tty 2>/dev/null || true
    fi
}

# Locate Node.js runtime (handling standard paths, user NVM/fnm/volta/pnpm under sudo)
find_node_dir() {
    if command -v node >/dev/null 2>&1; then
        local node_bin
        node_bin="$(command -v node)"
        echo "${node_bin%/*}"
        return 0
    fi
    for p in /opt/homebrew/bin /usr/local/bin /opt/local/bin; do
        if [ -f "$p/node" ] && [ -x "$p/node" ]; then
            echo "$p"
            return 0
        fi
    done
    local homes=()
    [ -n "$HOME" ] && homes+=("$HOME")
    if [ -n "$SUDO_USER" ] && [ "$SUDO_USER" != "root" ]; then
        local sudo_home=""
        if command -v getent >/dev/null 2>&1; then
            local entry
            entry=$(getent passwd "$SUDO_USER" 2>/dev/null || true)
            if [ -n "$entry" ]; then
                local old_ifs="$IFS"
                IFS=:
                set -- $entry
                IFS="$old_ifs"
                sudo_home="$6"
            fi
        fi
        if [ -z "$sudo_home" ]; then
            sudo_home="$(eval echo "~$SUDO_USER" 2>/dev/null || true)"
        fi
        if [ -z "$sudo_home" ] || [ ! -d "$sudo_home" ]; then
            if [ "$OS_NAME" = "Darwin" ]; then
                sudo_home="/Users/$SUDO_USER"
            else
                sudo_home="/home/$SUDO_USER"
            fi
        fi
        [ "$sudo_home" != "$HOME" ] && homes+=("$sudo_home")
    fi
    for h in "${homes[@]}"; do
        [ -d "$h" ] || continue
        # Direct common paths
        for cand in \
            "$h/.local/bin" \
            "$h/bin" \
            "$h/.volta/bin" \
            "$h/.asdf/shims" \
            "$h/.local/share/mise/shims" \
            "$h/Library/pnpm" \
            "$h/.n/bin" \
            "$h/.local/share/pnpm" \
            "$h/.nvm/current/bin" \
            "$h/.local/share/fnm/current/bin" \
            "$h/.fnm/current/bin"; do
            if [ -f "$cand/node" ] && [ -x "$cand/node" ]; then
                echo "$cand"
                return 0
            fi
        done
        # NVM version directories (select latest version)
        local latest_nvm=""
        for nvm_node in "$h"/.nvm/versions/node/*/bin/node; do
            if [ -f "$nvm_node" ] && [ -x "$nvm_node" ]; then
                latest_nvm="$nvm_node"
            fi
        done
        if [ -n "$latest_nvm" ]; then
            echo "${latest_nvm%/*}"
            return 0
        fi
        # FNM version directories (select latest version)
        local latest_fnm=""
        for fnm_node in "$h"/.local/share/fnm/node-versions/*/installation/bin/node; do
            if [ -f "$fnm_node" ] && [ -x "$fnm_node" ]; then
                latest_fnm="$fnm_node"
            fi
        done
        if [ -n "$latest_fnm" ]; then
            echo "${latest_fnm%/*}"
            return 0
        fi
    done
    for p in /usr/bin /bin /usr/sbin /sbin; do
        if [ -f "$p/node" ] && [ -x "$p/node" ]; then
            echo "$p"
            return 0
        fi
    done
    return 1
}

NODE_DIR=$(find_node_dir || true)
if [ -n "$NODE_DIR" ]; then
    export PATH="$NODE_DIR:$PATH"
fi

if ! command -v node >/dev/null 2>&1; then
    echo ""
    print_err "未检测到 Node.js 运行环境"
    echo "  Antigravity Desktop 简体中文汉化需要基础 Node.js 支持（建议 LTS 版本）。"
    echo "  请前往 https://nodejs.org/ 下载安装最新 LTS 版本。"
    if [ "$OS_NAME" = "Darwin" ]; then
        printf "  ${C_DIM}macOS 亦可使用 Homebrew 安装：brew install node${C_RESET}\n"
    else
        printf "  ${C_DIM}Linux 亦可使用包管理器安装（例如：sudo apt install nodejs）${C_RESET}\n"
    fi
    wait_on_error
    exit 1
fi

# Check if target installation directory requires elevated permissions
set +e
node "$SCRIPT_DIR/localization_engine.js" --check-write "$@" >/dev/null 2>&1
CHECK_STATUS=$?
set -e

if [ "$CHECK_STATUS" -eq 2 ] && [ "$(id -u)" -ne 0 ]; then
    if command -v sudo >/dev/null 2>&1; then
        print_warn "检测到 Antigravity 安装在系统目录，正在请求管理员权限..."
        if [ -x "$SCRIPT_DIR/install.sh" ]; then
            exec sudo env "PATH=$PATH" "$SCRIPT_DIR/install.sh" "$@"
        else
            exec sudo env "PATH=$PATH" bash "$SCRIPT_DIR/install.sh" "$@"
        fi
    else
        print_err "目标目录位于系统路径，需要管理员权限，且当前环境未找到 sudo 命令。"
        echo "  请切换为 root 用户后重新运行此脚本。"
        wait_on_error
        exit 1
    fi
fi

# Parse optional feature flags from arguments or prompt interactively
HAS_OPT_ARG=false
for arg in "$@"; do
    case "$arg" in
        --context-monitor|--context-monitor=*|--with-context-monitor|--no-context-monitor|\
        --plugin-translator|--plugin-translator=*|--with-plugin-translator|--no-plugin-translator)
            HAS_OPT_ARG=true
            ;;
    esac
done

print_banner

OPT_ARGS=()
if [ "$HAS_OPT_ARG" = false ]; then
    print_mode_selector
    echo ""
    OPT_CHOICE=""
    if [ -t 0 ]; then
        read -rp "  ▸ 请输入选项 [1/2/3/4]（直接按 Enter 选择 1）: " OPT_CHOICE
    fi
    case "$OPT_CHOICE" in
        2) OPT_ARGS=(--context-monitor --no-plugin-translator) ;;
        3) OPT_ARGS=(--no-context-monitor --plugin-translator) ;;
        4) OPT_ARGS=(--context-monitor --plugin-translator) ;;
        *) OPT_ARGS=(--no-context-monitor --no-plugin-translator) ;;
    esac
fi

print_step_start "[1/2] 正在部署简体中文汉化" "正在解析并修补客户端核心资源..."
if ! node "$SCRIPT_DIR/localization_engine.js" "${OPT_ARGS[@]}" "$@"; then
    echo ""
    print_err "部署失败，请检查上方错误详情。"
    if [ "$(id -u)" -ne 0 ]; then
        printf "  ${C_DIM}提示：若上方提示权限不足或 EACCES，请使用 sudo ./install.sh 重试。${C_RESET}\n"
    fi
    wait_on_error
    exit 1
fi

print_step_done "[2/2] 简体中文汉化部署完成" "请重启 Antigravity Desktop 以应用最新简体中文界面。"
echo ""

for i in 5 4 3 2 1; do
    printf "\r  ${C_DIM}窗口将在 %d 秒后自动关闭（按 Enter 立即退出）...${C_RESET} " "$i"
    if [ -t 0 ]; then
        read -t 1 -r && break || true
    else
        sleep 1
    fi
done
printf "\r\033[K  ${C_DIM}已退出。${C_RESET}\n"
