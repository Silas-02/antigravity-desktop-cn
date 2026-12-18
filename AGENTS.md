# Antigravity 简体中文汉化项目 — 指南与开发规范

本规范适用于参与本项目的所有 AI 智能体与贡献者。核心目标是在绝不破坏 Antigravity 原生功能、用户私有内容、技术标识符及渲染层性能的前提下，提供自然、完整且具备高可维护性的简体中文本地化体验。

## 1. 当前目标与权威基准

- **当前版本**：当前汉化发布版本为 **v2.42.0**，匹配官方 **Antigravity v2.42.0** 客户端。当前版本独立词典固定为 `dicts/release.json`（文件名不随版本变化，版本号仅在本文件与 `README.md` 中维护）；三端安装/还原脚本运行时会自动从 `README.md` 顶部的 `Version-vX.Y.Z` 徽章动态读取当前版本号，升级时请保持该徽章格式与发布日期一致，勿在脚本中硬编码版本号。
- **权威依据**：以仓库实际文件与可执行行为为准。进行版本升级时，直接在 `dicts/release.json` 上审慎增删迁移词条，严禁按版本号新建或重命名字典文件；该文件名须在字母序上排在其他分包字典之后（引擎按文件名排序加载，后加载者覆盖同名键）。保持面向用户的安装、还原、支持平台与路径说明与引擎逻辑严格一致。

## 2. 词典归属与语义规则

- `dicts/*.json` 仅收录确定的渲染层固定界面文案。编辑前先检索现有字典，复用已有规范译法，归入最合适的模块分包字典。
- **1:1 官方源文对应**：字典键名必须且仅保留与官方实际界面严格一致的英文源文，全局保持唯一映射。
- **标点 1:1 严格对齐**：英文是什么标点，译文就对齐使用对应半角标点。
  - 英文含有或以句号 `.` 结尾的，译文必须对齐使用英文 `.`（断句处保留 `. `，末尾保留 `.`，绝不吞掉句号，严禁替换为中文句号 `。`）；
  - 英文末尾没有句号的，译文末尾严禁添加 `.` 或 `。`；
  - 英文冒号 `:`、感叹号 `!`、问号 `?`、分号 `;`、圆括号 `()` 及引号 `"`，译文必须严格对应半角英文标点，严禁替换为全角标点。
- **通配单字与碎片文案禁令**：字典具备大小写不敏感回退匹配（`lowerMap`），**严禁在字典中收录与系统命令、内置技能或 CLI 选项同名的孤立通配单字**（如 `"Automation"`、`"Plugin"`、`"Command"`），**严禁收录英语高频介词/代词/助动词单字**（如 `"on"`、`"in"`、`"to"`、`"will"`），**严禁收录 React 拆分的半截碎片文案**（如 `"Are you sure you want to delete the"`），防止终端命令、技能路径或自然语言段落被意外污染篡改。
  - **复合短语正常录入**：包含上述词汇的明确短语（如 `"Add Plugin": "添加插件"`、`"Marketplace Plugins": "插件市场"`）有明确上下文，完全允许正常录入；
  - **技能显示安全替换**：若需在技能列表中为技能名称提供友好中文，必须通过引擎中的 `SKILL_PICKER_DISPLAY_ENTRIES` 绑定行描述上下文进行安全有界替换；
  - **常规控件单字正常录入**：常规表单控件标签与动作单字（如 `Trigger`、`Save`、`General`）在确认无命令或技能命名重叠时可正常精确录入，由引擎 `isIsolatedUiControlLabel` 独立控件守卫保护，仅在独立 UI 控件节点生效。
- **仅翻译产品包装层文案**：仅翻译产品自身的包装层文案（弹窗、按钮、系统标签及功能说明）。严禁翻译用户 Prompt、聊天消息、**模型思考过程（Thought 正文）**、**会话工具活动折叠块及其子项（如 `Explored X files`、`Ran X commands`、`Edited X files`）**、网页内容、模型回复、代码、终端输出、错误堆栈、URL、文件路径、命令行、快捷键定义、密钥、模型/产品专有名词、环境变量或进程状态码（模型思考与会话状态区仅保留 `工作中`、`压缩中`、`工作了 XX 分钟` 等顶层进度与总耗时状态）。

## 3. 动态渲染与判定流

面对待汉化文案或截图反馈，按以下决策流处理，避免盲目溯源或错误硬编码：

1. **纯静态文本（直接录入字典）**：
   - 按钮标签、菜单项、表单字段名、输入框占位符（Placeholder）、以及不含任何实体变量的完整系统释义；
   - 若用户截图清晰展示为未受污染的官方英文，直接以截图中的英文源文翻译后 1:1 录入符合的归属字典，注意各分包字典间严禁重复录入同一键名。
2. **动态/模板文本（禁止静态录入，必须走引擎正则）**：
   - 凡包含动态计数、时长、日期时间、项目/文件名、分支名、模型名或进度百分比的文案；
   - 严禁按单张截图的具体数值录入字典，必须在 `localization_engine.js` 中编写带单复数适配与边界锁定的上下文捕获正则，精确保留占位符与运行时变量。
3. **存疑或碎片文案的处理边界**：
   - 优先通过 `dicts/*.json` 比对是否已有同族模式；
   - 若需查验代码结构，检索范围严格限制在轻量前端渲染层脚本（如 `dist/*.js`），**严禁对服务端二进制文件（如 `language_server.exe`）执行全量扫描**；仍无法确定时直接向用户确认。
   - React 碎片化 DOM（如跨文本节点/内联元素的确认语句）需通过 `translateFragmentedStatus`、`getCombinedStatusTranslation` 或最小包裹容器结合 `getBoundedTextContent` 有界上下文更新，必须完整保留图标、超链接、加粗、徽标、无障碍属性及内部事件。

## 4. 引擎开发安全底线（仅修改 engine 时生效）

- **DOM 保护与会话/思考流/路径隔离边界**：严格守护 `data-testid="user-input-step"`、`data-ag-localization-skip`、模型思考正文（`markThoughtContentSibling` 标记区）、会话活动状态折叠块（`isCollapsibleActivityHeader` 命中后须返回 `'skip_children'` 阻断子树递归）、工作区文件树（`role="tree"` / `treeitem`）、辅助面板路径面包屑（`File path breadcrumbs`）、动态文件/目录标签页、变更文件列表路径、终端、Monaco 编辑器、图标字体节点（`.google-symbols` / `.codicon` 等）及黑名单标签，严禁使用大范围 `innerHTML` 粗暴替换，严禁向 SVG/图标节点写入翻译标记。
- **零阻塞遍历与性能底线**：严禁在高频遍历函数中对未受限的祖先或容器直接调用 `element.textContent`，必须使用 `getBoundedTextContent`（限制子节点数与字符上限）；保持 `WeakMap` 正向/负向祖先缓存以及对 `.monaco-editor`、`.view-lines` 等大型代码预览容器的整树剪枝（零子树递归）。
- **模板字符串转义陷阱**：`generateJs()` 通过巨型模板字面量生成注入脚本：
  - 包含撇号（`'`）的字符串**严禁**放在单引号字面量中，包含双引号（`"`）的字符串**严禁**在双引号字面量中仅写单层 `\"`（外层模板字面量会吞掉反斜杠），须改用异种引号包裹、`\\\"` 或 `JSON.stringify()` 生成，防止语法穿透；
  - 正则字符类转义（如 `\\s`、`\\d`、`\\w`、`[\\\\/]`）**必须严格使用双反斜杠 `\\\\`**，防止降级失效。

## 5. 开发实施工作流与分级自检

1. **修改前**：执行 `git status --short --untracked-files=all`，确认工作区状态，严格保留用户无关修改。
2. **编码实施**：遵循最小侵入性原则，严禁无故重排字典或格式化无关文件。
3. **内置工具被动自检与动态排查（优先复用 `scripts/ag_audit.js`，禁止重复造轮子）**：
   - **仅修改字典（`dicts/*.json`）**：必须执行 `node scripts/ag_audit.js dicts`（纯读 `dicts/*.json`，不加载 `localization_engine.js`，一次性完成 JSON 合法性、跨分包重键、大小写冲突、1:1 半角标点对齐与孤立单字预警校验）。
   - **修改引擎（`localization_engine.js`）或升级客户端适配**：必须执行 `node scripts/ag_audit.js check`（或在仅验证语法时执行 `node scripts/ag_audit.js engine` / `asar [--asar <path>]`）；脚本会在只读沙箱中校验 `generateJs()` 编译合法性，并动态从 `localization_engine.js` 解析主进程补丁锚点校验 `app.asar` 与原生菜单覆盖（严禁触发 `main()`）。
   - **定位客户端渲染源码/动态模板**：需要查验客户端前端渲染原句与上下文时，直接调用 `node scripts/ag_audit.js search <kw> [contextLen]` 与 `node scripts/ag_audit.js slice <offset> [len]` 检索运行态 `main.js`，无需额外手写临时扫描脚本。
4. **修改后审查**：使用 `git diff` 仔细审查改动，确认无非预期修改。

## 6. 安装与 Git 平台底线

- **严禁直接执行安装脚本**：严禁在开发期间直接执行 `node localization_engine.js`、`install.sh`、`uninstall.sh`、批处理或命令脚本，严禁删除备份或用户数据。所有安装部署统一指引用户手动运行官方入口脚本。
- **Git 规范与文件属性保护**：仅在用户明确指示时执行版本升级、打标签或提交推送。跨平台脚本（`install.sh`、`uninstall.sh`、`macOS-*.command`）在 Git 中固化了 `100755` 权限位，Windows 下维护时保持 `core.filemode = false`，禁止提交虚假权限变动；Windows 批处理脚本（`Windows-*.bat`）必须严格保持 GBK/CP936 编码与 CRLF 换行符。

## 7. 插件市场与 MCP 商店汉化及专项技能索引

- **词典归属（严格分包）**：官方插件市场文案专用分包字典为 `dicts/marketplace_plugins.json`；官方 MCP 服务器商店文案专用分包字典为 `dicts/page_mcp_knowledge.json`，两份词典保持独立，严禁合并。
- **专项技能边界**：插件市场同步与审计技能（[`.agents/skills/sync-marketplace-plugins/`](.agents/skills/sync-marketplace-plugins/SKILL.md)）统一覆盖官方插件市场与官方 MCP 服务器商店的全量同步与审计比对，**严格仅在用户明确要求同步或审计插件市场/MCP 商店，或涉及的翻译文案命中上述两份专用分包字典时按需激活，常规零散界面汉化严禁预载或调用**。

## 8. 上下文窗口与速率监控模块（context_monitor.js）

- **挂载与隔离边界**：`context_monitor.js` 为**可选增强模块**（默认不注入），仅在 `localization_engine.js`（第 9.5 步）显式传入 `--context-monitor` 或通过 `install.sh` / `Windows-安装简体中文.bat` 交互选择开启时才打包为 `dist/contextMonitor.js` 并通过 `ag-ctx:metrics` IPC 桥接；维护或升级引擎时须保留该可选挂载点及未启用时的清理逻辑。监控 UI 直接使用简体中文并挂载于带 `data-ag-localization-skip` 标记的 Shadow DOM 中，严禁将其界面文案录入 `dicts/*.json`。
- **只读采集与动态模型映射**：指标采集必须经主进程内置 `./languageServer` 通道并保持流式白名单裁剪（不驻留对话/文件正文），严禁扫描或读取 `language_server` 二进制；模型显示名优先通过 `GetUserStatus` 动态获取客户端配置并辅以通用清洗，禁止硬编码特定内部占位符或第三方模型代号对照表。
- **跨平台与自检要求**：路径分类正则与主进程探测逻辑须同时兼容 Windows、macOS 与 Linux，严禁写入硬编码系统路径或调用平台专属进程探测命令；修改 `context_monitor.js` 后须执行 `node -c context_monitor.js` 与 `node scripts/ag_audit.js check` 校验。

## 9. 插件详情页按需翻译模块（plugin_translator.js）

- **挂载与隔离边界**：`plugin_translator.js` 为**可选增强模块**（默认不注入），仅在 `localization_engine.js`（第 9.6 步）显式传入 `--plugin-translator` 或通过 `install.sh` / `Windows-安装简体中文.bat` 交互选择开启时才打包为 `dist/pluginTranslator.js` 并通过 `ag-tr:*` IPC 桥接（`window.__agTrBridge`）；未启用或还原时须清理主进程与 preload 注入标记。详情页右侧可拖动贴边胶囊使用带 `data-ag-localization-skip` 的 Shadow DOM，配置界面原生融合在应用设置「模型」栏下方的「插件翻译」页（同样带 `data-ag-localization-skip` 标记），严禁将其界面文案录入 `dicts/*.json`。
- **安全与持久化边界**：IPC 通道仅放行本地 Hub 来源，禁止使用 Antigravity 账户会话配额或调用第三方不可信内容进入带工具权限的 Agent 会话；出站翻译请求统一经主进程 `electron.net.fetch`（默认免费多源降级，支持自定义 OpenAI 兼容 / Gemini / Ollama 接口），API Key 优先经 `electron.safeStorage` 系统密钥链 / DPAPI 加密（降级 `0600` 权限）且不向渲染层回传明文，配置与 SHA-256 本地缓存保存在用户目录 `~/.gemini/antigravity/ag-plugin-translator-*.json`。
- **DOM 零破坏与自检要求**：双语/仅中文视图切换不得删除、替换或包裹 React 托管的原节点（仅追加带 `data-ag-localization-skip` 的 `.ag-tr-bilingual` 子节点并以 CSS 类控制显隐）；修改 `plugin_translator.js` 后须执行 `node -c plugin_translator.js` 与 `node scripts/ag_audit.js check` 校验。
