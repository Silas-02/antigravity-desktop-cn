<div align="center">

<br />

<h1>Antigravity Desktop 简体中文汉化</h1>

<p>
  <strong>专为 Google Antigravity 桌面端打造的跨平台简体中文本地化方案</strong><br />
  <sub>原生 Node.js 离线注入 · 严格内容隔离防误译 · 可选上下文监控与插件详情翻译 · 一键无损还原</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-v2.43.0-2563eb?style=flat-square&labelColor=1e293b" alt="Version v2.43.0" />&nbsp;<img src="https://img.shields.io/badge/Antigravity-v2.43.0-0d9488?style=flat-square&labelColor=1e293b" alt="Target Antigravity v2.43.0" />&nbsp;<img src="https://img.shields.io/badge/Updated-2026--12--23-0284c7?style=flat-square&labelColor=1e293b" alt="Updated 2026-12-23" /><br />
  <img src="https://img.shields.io/badge/Node.js-原生标准库-15803d?style=flat-square&logo=nodedotjs&logoColor=22c55e&labelColor=1e293b" alt="Node.js Native" />&nbsp;<img src="https://img.shields.io/badge/Platform-Win%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square&labelColor=1e293b" alt="Cross Platform" />&nbsp;<img src="https://img.shields.io/badge/License-MIT-6366f1?style=flat-square&labelColor=1e293b" alt="MIT License" />
</p>

<p align="center">
  <a href="#features">核心特性</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#showcase">界面效果</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#context-monitor">上下文监控</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#plugin-translator">插件详情翻译</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#quick-start">快速开始</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#architecture">架构原理</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#structure">项目结构</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#faq">常见问题</a>
</p>

<br />

</div>

---

<a id="features"></a>
## ✨ 核心特性

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <h3>⚡ 零依赖原生极速注入</h3>
      <sub>纯 Node.js 标准库实现轻量 Chromium Pickle 与 ASAR 读写协议，无需联网、免装 <code>npm</code> / <code>npx</code>，内存流式修补且严格继承 <code>--unpack</code>，包体积零膨胀。</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ 全方位内容禁区隔离</h3>
      <sub>严格隔离用户消息、模型思考正文、工具活动折叠块、文件树、路径面包屑、Monaco 代码区与图标字体，确保工作区数据与技术标识符绝不被误译。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🌐 跨平台开箱与无损还原</h3>
      <sub>原生适配 Windows、macOS 与 Linux；首次注入自动创建 <code>app.asar.bak</code>，macOS 自动清除隔离属性并执行 Inside-Out 自签名，一键秒级还原官方原版。</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🧩 双商店同步与可选增强</h3>
      <sub>内置官方插件市场与 MCP 服务器商店双源审计技能，并提供可选安装的 Shadow DOM <strong>上下文窗口监控</strong>与<strong>插件详情页按需翻译</strong>增强模块。</sub>
    </td>
  </tr>
</table>

<br />

> **覆盖板块**：`主界面与侧边栏` `系统与右键菜单` `内置浏览器与标签页` `设置与快捷键` `模型与 API 密钥` `会话与项目管理` `自动化与计划任务` `远程环境与 WSL` `插件市场与技能` `MCP 服务器商店` `托盘与更新弹窗`

---

<a id="showcase"></a>
## 🖼️ 界面效果展示

<table width="100%">
  <tr>
    <td colspan="2" align="center" valign="middle">
      <img src="./showimg/showlogin.png" alt="欢迎页与登录新手引导" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <sub><strong>欢迎页与登录新手引导</strong> · 全流程中文指引</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showmain.png" alt="Antigravity 主编辑器中文界面预览" width="100%" />
    </td>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showmenu.png" alt="详细参数设置面板" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <sub><strong>主编辑器界面与原生菜单</strong> · 覆盖侧边栏、会话区、标签页及系统菜单</sub>
    </td>
    <td width="50%" align="center">
      <sub><strong>详细参数设置面板</strong> · 覆盖全局配置、快捷键与模型选项</sub>
    </td>
  </tr>
</table>

---

<a id="context-monitor"></a>
## 📊 上下文窗口与速率监控

> [!NOTE]
> **可选增强模块**（由 [context_monitor.js](./context_monitor.js) 实现）：安装向导默认选择 `[1] 仅安装简体中文汉化`；如需启用**工具栏生成速率胶囊**、**缓存命中统计**与**上下文分类构成**面板，可在安装时选择 <kbd>[2]</kbd>（或 <kbd>[4]</kbd> 全部开启）或通过 `--context-monitor` 启用。
>
> *注：仅支持本地运行的会话模型，远程会话（Remote Agents）因 Language Server 不在本地运行而暂不支持监控。*

<table width="100%">
  <tr>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showcontext.png" alt="上下文窗口占用与速率监控浮卡" width="100%" />
    </td>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showcontext_breakdown.png" alt="上下文分类构成与分段比例条" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <sub><strong>上下文占用圆环与详情浮卡</strong> · 悬停预览 / 点击固定</sub>
    </td>
    <td width="50%" align="center">
      <sub><strong>上下文分类构成视图</strong> · 彩色分段比例条与各维度明细</sub>
    </td>
  </tr>
</table>

<br />

- **🎯 三档占用预警** — 发送区左下角实时渲染占用比例圆环，按阈值自动切换状态色与徽章：`< 70%` **正常** · `70% ~ 90%` **占用偏高** · `≥ 90%` **接近上限**（无数据时显示 **待采样**）。
- **📈 核心指标与缓存命中** — 展示**已用百分比圆弧**、**已用 Token**、**剩余可用**与**窗口上限**（悬停精确到个位）；底部汇总**采样模型**（经 `GetUserStatus` 动态匹配官方模型名）、**生成速率**、**本次缓存**与**累计缓存**（含命中率及命中/输入/写入明细）。
- **⚡ 工具栏生成速率胶囊** — 在模型选择器旁展示最近一轮输出速率（`t/s`），无单轮数据时自动回退为会话均速；悬停可查看最近一轮输出 Token 数、耗时及会话平均速率。
- **🧩 上下文分类构成** — 点击浮卡左上角 **“构成”** 按钮展开彩色分段比例条，覆盖以下维度：
  `系统提示词` `MCP 工具` `系统工具` `规则文件` `技能定义` `子代理` `扩展与工作流` `对话消息` `可用空间`
- **🔒 多会话隔离与低开销** — 自动跟踪主对话、侧边问答及子代理多个输入框实例；复用主进程 `languageServer` 通道并在流式 JSON 解析阶段按白名单裁剪（不驻留聊天正文与文件内容），界面采用 Shadow DOM + `data-ag-localization-skip` 彻底隔离。

---

<a id="plugin-translator"></a>
## 🌐 插件详情页按需翻译

> [!NOTE]
> **可选增强模块**（由 [plugin_translator.js](./plugin_translator.js) 实现）：针对插件市场大量第三方与合作伙伴插件的长篇英文简介、README 文档与技能说明，提供**用户主动触发**的按需翻译方案。默认不注入，可在安装时选择 <kbd>[3]</kbd>（或 <kbd>[4]</kbd> 全部开启）或通过 `--plugin-translator` 启用。
>
> *注：本模块仅随用户点击按需请求外部翻译接口，绝不消耗 Antigravity 账户会话配额，也不会将第三方插件文案送入带工具权限的 Agent 会话。*

<table width="100%">
  <tr>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showplugin_before.png" alt="插件详情页翻译前英文原文与右侧胶囊" width="100%" />
    </td>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showplugin_after.png" alt="插件详情页翻译后仅中文视图" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <sub><strong>翻译前 · 插件详情页原文</strong> · 右侧悬浮竖排胶囊一键触发</sub>
    </td>
    <td width="50%" align="center">
      <sub><strong>翻译后 · 仅中文视图</strong> · 完整保留表格、链接与行内代码</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showplugin_settings.png" alt="原生融合插件翻译设置页" width="100%" />
    </td>
    <td width="50%" align="center" valign="middle">
      <img src="./showimg/showplugin_pill_progress.png" alt="竖排胶囊实时翻译进度" width="108" />&nbsp;&nbsp;&nbsp;&nbsp;<img src="./showimg/showplugin_pill_modes.png" alt="竖排胶囊三视图切换" width="108" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <sub><strong>原生融合「插件翻译」设置页</strong> · 位于「模型」栏下方，支持多引擎与密钥链加密</sub>
    </td>
    <td width="50%" align="center">
      <sub><strong>右侧可拖动贴边胶囊</strong> · 实时翻译进度与中文 / 双语 / 原文快捷切换</sub>
    </td>
  </tr>
</table>

<br />

- **📌 竖排贴边胶囊与三视图切换** — 插件详情页右侧提供基于 Shadow DOM 的可拖动悬浮胶囊（靠近右边缘自动贴边吸附），一键翻译后支持在 **仅中文**（默认）、**双语对照** 与 **原文** 间瞬时切换；完整覆盖概览正文、技能列表行、`SKILL.md` 详情弹窗与独立技能页，绝不破坏 React 原生节点或链接交互。
- **🎛️ 原生融合设置页** — 在 **应用设置 → 模型** 下方原生嵌入 **「插件翻译」** 设置页，采用官方同款弹出下拉菜单与 **5 个快捷模板**（`DeepSeek`、`通义千问`、`Gemini Flash`、`OpenAI 兼容`、`Ollama`），免记忆模型 ID。
- **⚡ 多引擎接入与并发提速** — 默认开箱使用**免费多源自动降级**（Google 免费端点 → MyMemory 公共 API），亦支持接入 OpenAI 兼容接口（先填入地址与密钥再测试连接并拉取模型列表，按最新版本自动优选低延迟非推理模型，确认后解锁保存）、Google Gemini 与本地 Ollama；采用小批并发与渐进式局部上屏策略，首屏译文即刻呈现。
- **🔐 密钥链加密与本地缓存秒开** — API Key 在主进程优先调用 Electron `safeStorage`（系统密钥链 / DPAPI）加密保存（无密钥链环境降级为 `0600` 仅当前用户可读权限），绝不向渲染层回传明文；配置与 SHA-256 持久化译文缓存统一保存在 `~/.gemini/antigravity/ag-plugin-translator-*.json`，再次打开已翻译详情页时优先从本地缓存秒开恢复，升级汉化包不丢失。

---

<a id="quick-start"></a>
## 🚀 快速开始

### 1. 获取汉化包

- **方式 A · 下载 ZIP 压缩包**（适合大多数用户）：点击仓库右上角 <kbd>Code</kbd> → <kbd>Download ZIP</kbd>，解压到本地任意目录（如 `Downloads`）。
- **方式 B · Git 克隆**（推荐开发者）：
  ```bash
  git clone https://github.com/Silas-02/antigravity-desktop-cn.git
  cd antigravity-desktop-cn
  ```

### 2. 一键安装与无损还原

进入项目目录后，按操作系统运行对应入口（脚本会自动探测并关闭运行中的 Antigravity）：

| 平台 | 安装汉化 | 卸载还原官方英文 | 权限与补充说明 |
| :--- | :--- | :--- | :--- |
| **Windows** | 双击 `Windows-安装简体中文.bat` | 双击 `Windows-还原官方英文.bat` | 仅在权限受限时右键“以管理员身份运行” |
| **macOS** | 双击 `macOS-安装简体中文.command`<br />或运行 `./install.sh` | 双击 `macOS-还原官方英文.command`<br />或运行 `./uninstall.sh` | 仅在权限不足时使用 `sudo`；首次双击被拦截见 [FAQ 3](#faq) |
| **Linux** | 终端运行 `./install.sh` | 终端运行 `./uninstall.sh` | 用户目录免提权；系统目录自动请求提权或直接加 `sudo` |

> [!TIP]
> **命令行进阶参数**（适用于 `./install.sh` / `./uninstall.sh`，或直接传入 `node localization_engine.js`）
> - **指定安装模式**（交互模式支持 `[1]` 纯汉化 · `[2]` +上下文监控 · `[3]` +插件详情翻译 · `[4]` 全部开启）：可组合 `--context-monitor` / `--no-context-monitor` 与 `--plugin-translator` / `--no-plugin-translator` 跳过交互直接安装
> - **指定客户端路径**：若自动定位失败，追加 `--install-dir "/path/to/Antigravity"` 手动指定安装目录
> - **跳过自动关进程**：追加 `--no-kill` 可在已手动关闭客户端时跳过进程检测与关闭

---

<a id="architecture"></a>
## ⚙️ 架构与注入原理

```mermaid
flowchart LR
    A["官方 app.asar"] --> B["自动关进程并备份 .bak"]
    B --> C["原生内存流式解包 (保留 --unpack)"]
    C --> D["主进程定点补丁 (menu / tray / updater / wsl / ipc)"]
    C --> E["渲染层 preload.js 注入 (WeakMap + Shadow DOM)"]
    C -. "可选 --context-monitor" .-> F["contextMonitor.js (只读 IPC 指标采集)"]
    C -. "可选 --plugin-translator" .-> H["pluginTranslator.js (详情按需翻译与 IPC 桥接)"]
    D & E & F & H --> G["无损重包 & macOS 清除隔离并自签名"]
```

### 🛡️ 内容隔离与匹配机制边界

- **会话与思考流隔离**：默认跳过用户消息（`data-testid="user-input-step"`，仅放行 `Commented on:` 等固定 UI 标签）、模型思考正文（Thought 流式块，仅精确放行模型不可用倒计时重试等固定状态提示）、散文段落及工具活动折叠块（如 `Explored/Edited X files`、`Ran X commands`）；状态区仅翻译顶层进度与耗时（如 `工作中`、`正在压缩`、`工作了 XX 分钟`）。
- **文件树、路径与代码/图标隔离**：通过 `WeakMap` 缓存与整树剪枝，直接跳过工作区文件树（`role="tree"` / `treeitem`）、辅助面板路径面包屑（`File path breadcrumbs`）、动态文件/目录标签页、变更文件列表路径、Monaco 编辑器、代码预览区与代码块（`.code-line` / `.line-content` / `.code-block` / `data-line-tokens`）、终端及图标字体节点（`.google-symbols` / `.codicon` 等）。
- **自定义禁区**：任意容器添加 `data-ag-localization-skip` 属性即可显式禁用其子树翻译。
- **分级匹配与零阻塞遍历**：文本归一化后与词典 1:1 匹配；短词与单字受独立控件守卫（`isIsolatedUiControlLabel`）约束，仅在独立按钮、菜单、表头或表单控件上生效；长度 > 20 的具体长句支持带单词边界保护的子串替换。全链路采用有界文本提取（`getBoundedTextContent`），绝不改写底层存储或请求数据；界面结构更新时请按 [AGENTS.md](./AGENTS.md) 核对边界。

<details>
<summary><strong>查看精确目标注入清单（主进程与渲染层补丁）</strong></summary>

<br />

| 目标脚本 | 注入职责 |
| :--- | :--- |
| `preload.js` | 基于 `WeakMap` 缓存与 Shadow DOM 穿透启动 `MutationObserver` 引擎，动态翻译渲染层文本 |
| `menu.js` | 在确认的插入点补充系统级标题栏与原生菜单（含 macOS 专有菜单）译文 |
| `tray.js` | 汉化系统托盘与右键通知状态菜单 |
| `updater.js` | 汉化固定的更新检查结果弹窗与原生菜单更新状态项 |
| `wsl.js` / `provisionSplash.js` / `main.js` / `utils.js` / `subframeLocalizationPreload.js` | 汉化 WSL 引导遮罩与错误弹窗，并在 Hub `did-frame-finish-load` 时仅向 `plugin://` 扩展子框架安全注入动态翻译脚本 |
| `ipcHandlers.js` | 汉化原生右键上下文菜单（含内置浏览器图片右键菜单项） |
| `contextMonitor.js` *(可选)* | 仅在显式启用 `--context-monitor` 后随 `app.asar` 打包并暴露只读 IPC 通道 `ag-ctx:metrics`，渲染上下文监控浮卡 |
| `pluginTranslator.js` *(可选)* | 仅在显式启用 `--plugin-translator` 后随 `app.asar` 打包并暴露 `ag-tr:*` IPC 桥接，渲染详情页竖排胶囊与原生「插件翻译」设置页 |

</details>

---

<a id="structure"></a>
## 📁 项目结构

```text
antigravity-desktop-cn/
├── Windows-安装简体中文.bat           # Windows 一键汉化入口
├── Windows-还原官方英文.bat           # Windows 备份还原入口
├── macOS-安装简体中文.command         # macOS Finder 双击汉化入口
├── macOS-还原官方英文.command         # macOS Finder 双击还原入口
├── install.sh                         # macOS / Linux 终端一键汉化入口
├── uninstall.sh                       # macOS / Linux 终端备份还原入口
├── localization_engine.js             # 核心跨平台汉化引擎（ASAR 解包、定向注入、macOS 自签名）
├── context_monitor.js                 # 可选上下文窗口、生成速率与分类构成监控模块
├── plugin_translator.js               # 可选插件详情页按需翻译模块（竖排贴边胶囊 + 原生设置页）
├── dicts/                             # 模块化 JSON 汉化词典目录
│   ├── release.json                   # 当前版本独立主词典（高优先级覆盖）
│   ├── marketplace_plugins.json       # 官方插件市场双专区专用词典
│   ├── page_mcp_knowledge.json        # 官方 MCP 服务器商店专用词典
│   ├── page_settings.json             # 设置面板词典
│   ├── menu_nav.json                  # 导航与菜单词典
│   └── common.json / page_*.json      # 通用与其余功能页面分包词典
├── scripts/
│   └── ag_audit.js                    # 只读工程巡检脚本（词典校验 / 沙箱编译 / 锚点体检 / 源码检索）
├── .agents/skills/
│   └── sync-marketplace-plugins/      # 插件市场与 MCP 商店双源同步审计技能
├── AGENTS.md                          # AI 协作与汉化开发规范
└── .gitattributes                     # 跨平台脚本编码（GBK/CRLF）与换行符（LF）保护
```

---

<a id="faq"></a>
## ❓ 常见问题解答

<details>
<summary><strong>1. 提示“未检测到 Node.js 运行环境”</strong></summary>

本项目基于纯 Node.js 原生标准库实现，仅需安装基础 `Node.js`（LTS 版本即可，无需 `npm` 全局包）：

```bash
# Windows（或前往 https://nodejs.org 下载安装包）
winget install OpenJS.NodeJS.LTS

# macOS (Homebrew)
brew install node

# Ubuntu / Debian
sudo apt update && sudo apt install -y nodejs

# 或通过 NodeSource 安装最新 LTS
curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
sudo apt install -y nodejs
```

</details>

<details>
<summary><strong>2. 提示“权限不足”或“找不到命令”</strong></summary>

- **Windows**：默认普通双击 `Windows-安装简体中文.bat` / `Windows-还原官方英文.bat`；仅当提示权限不足时右键选择 **“以管理员身份运行”**。
- **macOS / Linux**：
  - **权限自适应**：用户目录安装免提权；若检测到 Antigravity 安装在 `/Applications/` 或 `/opt/`（含官方 APT 包 `/opt/Antigravity` 及旧路径 `/opt/antigravity`）等系统目录，脚本会在执行前自动请求 `sudo` 提权（亦可直接运行 `sudo ./install.sh` 或 `sudo ./uninstall.sh`）。
  - **执行位自愈与环境保留**：脚本默认固化 `chmod +x`；若解压后丢失执行位会在运行时自动修复，并在 `sudo` 提权时自动向下保留 NVM / fnm / Volta / pnpm 等用户级 Node.js 路径。

</details>

<details>
<summary><strong>3. macOS 双击 .command 提示“Apple 无法验证...”或“移到废纸篓”？</strong></summary>

通过浏览器下载的 ZIP 解压后会被 macOS 附加 `com.apple.quarantine` 网络隔离属性，未公证的 Shell 脚本双击时会触发 Gatekeeper 拦截。任选以下方案即可解决：

1. **<kbd>Control</kbd> + 右键打开（推荐）**：在 Finder 中按住 <kbd>Control</kbd> 点击 `macOS-安装简体中文.command`（或 `macOS-还原官方英文.command`）→ 选择 **“打开”** → 在确认弹窗中再次点击 **“打开”**。
2. **系统设置放行**：前往 **系统设置 → 隐私与安全性 → 安全性**，点击 **“仍要打开”**。
3. **终端清除隔离属性**：
   ```bash
   cd /path/to/antigravity-desktop-cn
   xattr -d -r com.apple.quarantine .
   chmod +x *.command *.sh
   ```
4. **终端直接运行**：进入目录后执行 `./install.sh`（系统目录会自动请求 `sudo` 提权）。

</details>

<details>
<summary><strong>4. 官方客户端更新后汉化失效，或想切换已安装的可选增强模块？</strong></summary>

- **官方版本升级**：客户端升级会覆盖 `app.asar`，重新运行一次对应平台的安装脚本即可立即恢复汉化（Windows 双击 `Windows-安装简体中文.bat`，macOS 双击 `macOS-安装简体中文.command` 或运行 `./install.sh`，Linux 运行 `./install.sh`；通过官方 APT 源安装 `antigravity-app` 的用户执行 `sudo apt upgrade` 后重跑 `sudo ./install.sh` 会自动刷新 `app.asar.bak`）。
- **Linux APT 卸载提示**：若计划执行 `sudo apt remove antigravity-app` 卸载客户端，建议先运行 `sudo ./uninstall.sh` 还原并清理 `dpkg` 未追踪的 `app.asar.bak`。
- **随时增删可选模块**：重新运行安装脚本并在模式选择中切换 <kbd>[1]</kbd>（纯汉化）、<kbd>[2]</kbd>（+上下文监控）、<kbd>[3]</kbd>（+插件详情翻译）或 <kbd>[4]</kbd>（全部开启），即可无损重装或清理对应模块。

</details>

<details>
<summary><strong>5. 开启上下文监控后，为什么远程会话（Remote Agents）中不显示数据？</strong></summary>

上下文窗口与速率监控模块通过主进程只读复用本地 `Language Server` 通道采集指标。远程会话的推理与 Language Server 均运行在云端而非本机，因此仅本地会话模型支持实时监控与分类构成展示。

</details>

<details>
<summary><strong>6. 开启插件详情页翻译后，API Key 安全吗？会消耗 Antigravity 额度吗？</strong></summary>

- **绝不消耗 Antigravity 账户额度**：翻译请求默认走免费公共端点，或由您自行配置的 OpenAI 兼容 / Gemini / Ollama 接口通过主进程 `electron.net.fetch` 发出，与 Antigravity 登录会话与模型配额完全隔离。
- **密钥与缓存本地加密存储**：API Key 优先使用 Electron `safeStorage` 调用系统密钥链 / DPAPI 加密后保存在 `~/.gemini/antigravity/ag-plugin-translator-config.json`（降级为 `0600` 权限），且从不向界面回传明文；本地译文缓存保存在同目录 `ag-plugin-translator-cache.json`。

</details>

---

## 🤝 致谢与协议

本项目 Fork 自 [qqxpee/antigravity2-cn](https://github.com/qqxpee/antigravity2-cn)（MIT License），衷心感谢原作者 **qqxpee** 的开源贡献与开拓性工作；同时感谢更上游词典基础来源 [yiheng8023/antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)（MIT License）及其贡献者们的付出。

本项目基于 [MIT License](./LICENSE) 开源。

<br />

<div align="center">
  <sub>免责与权属说明：本仓库开源协议仅适用于本项目自身的汉化脚本、引擎代码、监控模块与翻译词典；Antigravity 客户端原软件本体、相关商标及版权均归官方原著作权人所有。</sub>
</div>
