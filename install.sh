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
    echo "[错误] 未检测到 Node.js 环境！"
    echo "Antigravity 汉化工具需要 Node.js 支持（建议 v16 或更高版本）。"
    echo "请访问 https://nodejs.org/ 下载安装最新 LTS 版本。"
    if [ "$OS_NAME" = "Darwin" ]; then
        echo "提示：macOS 用户亦可使用 Homebrew 安装："
        echo "  brew install node"
    else
        echo "提示：Linux 用户亦可使用包管理器安装（例如 sudo apt install nodejs）。"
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
        echo "[提示] 检测到 Antigravity 安装在系统目录，需要管理员权限，正在请求提权..."
        if [ -x "$SCRIPT_DIR/install.sh" ]; then
            exec sudo env "PATH=$PATH" "$SCRIPT_DIR/install.sh" "$@"
        else
            exec sudo env "PATH=$PATH" bash "$SCRIPT_DIR/install.sh" "$@"
        fi
    else
        echo "[权限不足] 目标安装目录位于系统目录，需要管理员权限，且当前环境未找到 sudo 命令。"
        echo "请切换为 root 用户后重新运行此脚本。"
        wait_on_error
        exit 1
    fi
fi

# Parse brand title and optional context-monitor flags from arguments or prompt interactively
HAS_BRAND_ARG=false
HAS_CTX_ARG=false
for arg in "$@"; do
    if [ "$arg" = "--brand-title" ] || [[ "$arg" == --brand-title=* ]]; then
        HAS_BRAND_ARG=true
    elif [ "$arg" = "--context-monitor" ] || [[ "$arg" == --context-monitor=* ]] || [ "$arg" = "--with-context-monitor" ] || [ "$arg" = "--no-context-monitor" ]; then
        HAS_CTX_ARG=true
    fi
done

if [ "$HAS_BRAND_ARG" = false ] || [ "$HAS_CTX_ARG" = false ]; then
    echo ""
    echo "=========================================="
    echo "  Antigravity 中文汉化安装工具 ($PLATFORM_LABEL)"
    echo "=========================================="
fi

BRAND_ARGS=()
if [ "$HAS_BRAND_ARG" = false ]; then
    echo ""
    echo "请选择左上角品牌显示方式："
    echo "  [1] 显示英文 Antigravity（默认推荐）"
    echo "  [2] 不显示品牌名"
    echo ""
    CHOICE_VAL=""
    if [ -t 0 ]; then
        read -rp "请输入选项 [1/2]（直接按 Enter 默认为 1）: " CHOICE_VAL
    fi
    case "$CHOICE_VAL" in
        2) BRAND_ARGS=(--brand-title hidden) ;;
        *) BRAND_ARGS=(--brand-title english) ;;
    esac
fi

CTX_ARGS=()
if [ "$HAS_CTX_ARG" = false ]; then
    echo ""
    echo "是否额外注入「上下文窗口与速率监控」增强模块？"
    echo "  [1] 不注入，仅安装纯汉化"
    echo "  [2] 注入上下文窗口与速率监控模块（含生成速率胶囊与分类构成面板）"
    echo ""
    CTX_CHOICE=""
    if [ -t 0 ]; then
        read -rp "请输入选项 [1/2]（直接按 Enter 默认为 1）: " CTX_CHOICE
    fi
    case "$CTX_CHOICE" in
        2) CTX_ARGS=(--context-monitor) ;;
        *) CTX_ARGS=(--no-context-monitor) ;;
    esac
fi

echo ""
echo "[1/2] 正在注入汉化代码..."
if ! node "$SCRIPT_DIR/localization_engine.js" "${BRAND_ARGS[@]}" "${CTX_ARGS[@]}" "$@"; then
    echo ""
    echo "[错误] 注入失败，请检查上方错误信息。"
    if [ "$(id -u)" -ne 0 ]; then
        echo "提示：如果上方显示“权限不足”或 “EACCES”，请使用 sudo 重新运行此脚本。"
        echo "示例：sudo ./install.sh"
    fi
    wait_on_error
    exit 1
fi

echo ""
echo "[2/2] 注入完成！"
echo ""
echo "提示：汉化已成功部署。"
echo "请重新启动 Antigravity 软件即可畅享全中文界面！"
echo ""

for i in 5 4 3 2 1; do
    printf "\r窗口将在 %d 秒后自动退出（按 Enter 立即退出）... " "$i"
    if [ -t 0 ]; then
        read -t 1 -r && break || true
    else
        sleep 1
    fi
done
printf "\r\033[K已就绪，正在退出...\n"
