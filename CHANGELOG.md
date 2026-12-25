# 更新与维护档案 (CHANGELOG)

本文件记录 `not-a-word-of-english`（一点英语都不会）自 `v1.0.0` 起每次版本迭代的核心改动、适配的 Antigravity 客户端版本、涉及模块以及**关键踩坑与设计决策**，用于在多轮对话或上下文压缩后快速还原历史细节。

---

## [Unreleased] / 待发布维护记录

> 每次完成新版本适配或重要修复后，请按下方结构补充记录并迁移至正式版本标题下：
> - **适配范围 / 修复问题**：
> - **核心改动与涉及文件**：
> - **踩坑与原因说明**：
> - **验证结果**：`node cli.js check` / `npm test`

---

## 项目停更归档公告 (2026-12-26)

- **状态变更**：正式停止常规上游版本追更，转为历史归档状态。
- **原因说明**：Google Antigravity `2.43.1` 已原生内置官方简体中文，项目核心使命已达成；针对官方中文在插件页与详情页仍存在的英文残留，市场框架预计由官方逐步补全，而动态第三方插件长文说明更适合通过划词翻译或 AI 总结解决，不再继续维护侵入式 ASAR 全量补丁。
- **核心改动与涉及文件**：更新 `README.md` 顶部停更公告、老用户 `restore` 迁移还原指引与最终适配版本说明；同步更新 `package.json` 简介与 GitHub 仓库主页说明。
- **验证结果**：`node cli.js check` 与 `npm test` 全部通过。

---

## v2.3.0 (2026-12-12)

- **适配版本**：Google Antigravity `2.38.0` → `2.40.0`
- **涉及文件**：`src/{main-hook,dom-engine}.js`、`dict/{native-menu,ui-static,ui-patterns}.json`、`tests/{main-hook,dom-engine}.test.js`、`package.json`、`README.md`、`CHANGELOG.md`、`AGENTS.md`
- **核心改动**：
  1. **内嵌浏览器持久分区隔离加固**：在 `src/main-hook.js` 中新增 `isHubBrowserSession`，在 `session-created` 阶段显式跳过 `2.40.0` 新增的 `persist:hub-browser-*`（`Partitions/hub-browser-*`）以及 `agy-browser-stream-*` / `agy-script-jail-*` 隔离分区，零侵入外部网页浏览会话。
  2. **悬浮语言切换按钮 UI 精修**：在 `src/dom-engine.js` 中将胶囊与面板三模式名称统一为 **`中文` / `中英` / `英文`**，固定胶囊宽度为 `68px` 消除模式切换时的宽度跳动；彻底移除模式说明文案与底部拖动提示，统一面板内边距与 `box-sizing: border-box`，保证三模式下面板与按钮尺寸完全一致。
  3. **2.38.0 → 2.40.0 原生层与渲染层全量补全**：
     - 原生层（`dict/native-menu.json`）：补全 `Stop all desktop agents` 托盘菜单、`Open workspace` / `Open workspaces` / `Select Download Folder` 文件框、`Finish this sign-in` 与 `sshErrorText.js` 多行报错模板。
     - 渲染层（`src/dom-engine.js`、`dict/ui-static.json`、`dict/ui-patterns.json`）：新增跨 `<strong>` 槽位权限选项翻译 `processSlottedPermissionLabel`（彻底修复带命令/域名目标时选项 2 残余 `in this conversation` 的问题，并支持 `zh`/`bilingual`/`en` 无损切换）；补全对话上方 **`Agent terminated due to error`** 报错弹窗（含拆分 `<span>` 中的 `See our` / `troubleshooting guide` / `for more help.` 及全部相邻配额/策略/验证分支）、**Automations** `Same conversation each run` / `New conversation each run` 及新版调度/模型/身份选项、以及 Remote Control、Voice & Dictation、Computer Use、GitHub Policies、AI Credits / GCP License、Onboarding、Marketplace 状态标签与 PDF/媒体查看器文案；精修对话权限审批选项文案与全套 `Allow ...?` / `Save rule to always allow ...?`（含 MCP 工具授权）弹窗标题。
  4. **应用市场新增与更新插件全覆盖**：通过完整 ZIP 中央目录、多行 YAML Frontmatter 与 `react-markdown` DOM 拆分解析器，拉取官方与合作伙伴市场最新目录及插件详情页（卡片描述、`suggestedPrompts`、详情页壳 UI、全部 `SKILL.md` 多行完整说明及 `README.md` 概览 DOM 文本节点），100% 覆盖 Google 开发者平台更新项、Developer Tools 新增的 **`Expo`**，以及更多插件板块新增/更新的 **`mumo`**、**`CAD and Simulation`**、**`CourtListener`**、**`Sinch`**、**`Lawve`**、**`LegalQuants`**、**`PolicyMate`**、**`Courtroom5`**、**`Whenever`**、**`Ideals`**、**`Solve Intelligence (EU)`**、**`Firecrawl`**、**`Aiven`**、**`Harvey`**、**`BoardWise`**、**`DirectCase Legal Search`**、**`Syntheia`**、**`Res Ipsa`**、**`Vasara`**、**`Smarter Drafter`**、**`Bird`**、**`Cortex AppSec`**、**`Obsidian`**。
- **验证结果**：`node cli.js check` 通过、`npm test` 全部通过（71/71）、本机 `2.40.0` 实装与 `node cli.js verify` 校验通过。

---

## v2.2.0 (2026-12-04)

- **适配版本**：Google Antigravity `2.38.0`
- **涉及文件**：`src/main-hook.js`、`dict/{native-menu,ui-static,ui-patterns}.json`、`tests/{main-hook,dom-engine}.test.js`、`package.json`、`README.md`、`CHANGELOG.md`
- **核心改动**：
  1. **新增原生 `Notification` 与 `dialog.showErrorBox` 代理及多行弹窗按行翻译**：在 `src/main-hook.js` 的 `installMainHook` 与 `createElectronProxy` 中同步接入 `Notification`（`createNotificationProxy`，保留 `isSupported()` 与 `instanceof` 原型链）和 `dialog.showErrorBox` 代理，覆盖 `2.38.0` 桌面自动化（Computer Use）系统通知与启动/WSL/文件夹错误弹窗；扩展 `translateDialogText` 支持整段未命中时按行拆分翻译，完整汉化 `Connection info` 等多行证书详情弹窗。
  2. **MCP App 视图分区零注册隔离**：在 `src/main-hook.js` 中新增 `isMcpAppViewSession`，在 `session-created` 阶段显式跳过 `Partitions/agy-mcp-app-*`（`persist:agy-mcp-app-*`）沙盒分区，零侵入外部 MCP App 视图。
  3. **原生层 `2.38.0` 全覆盖**：在 `dict/native-menu.json` 中补全 Computer Use 托盘菜单（`Stop all agents`、`Review in Hub`、`Deny && Stop` 及智能体状态行动态模板）、桌面自动化系统通知、`dist/webauthn.js` Passkey 账号选择弹窗、`dist/webviewPopupSecurity.js` 连接安全与证书详情弹窗、更新后的 WSL 发行版提示以及 `showErrorBox` 错误标题。
  4. **渲染层 `2.38.0` 新增 UI 与漏译全覆盖**：在 `dict/ui-static.json` 与 `dict/ui-patterns.json` 中补全 Chrome Cookie 导入与站点信息弹窗、Computer Use 应用权限/敏感操作确认卡/Agents 监控面板、Gemini API Key（BYOK）设置与状态提示、GitHub CLI/`GH_TOKEN`/代码库访问提示（保留反引号内代码标识符原样），以及 WSL/SSH/Passkeys 静态页文案。
  5. **自动化回归与本机 `2.38.0` 实装暂存**：新增 `Notification`、`showErrorBox`、Computer Use 托盘、Passkey/Connection info 弹窗、`agy-mcp-app-*` 分区跳过与 `2.38.0` 渲染层用例；递增版本号至 `2.2.0` 并同步 `README.md`。
- **验证结果**：`node cli.js check` 通过、`npm test` 全部通过（65/65）、本机 `2.38.0` 已通过 `node cli.js install --yes --apply` 生成并校验 `app.asar.staged` 与 `.orig.bak` 原版备份（因客户端正在运行处于安全待重启替换状态），`node cli.js verify` 通过。

---

## v2.1.0 (2026-12-02)

- **适配版本**：Google Antigravity `2.37.0`
- **涉及文件**：`src/main-hook.js`、`tools/patcher.js`、`dict/{native-menu,ui-static,ui-patterns}.json`、`tests/{patcher,main-hook,dom-engine}.test.js`、`package.json`、`README.md`、`CHANGELOG.md`、`AGENTS.md`
- **核心改动**：
  1. **修复 Windows 热换包终端反复弹出且失败的严重 Bug**：重构 `tools/patcher.js` 的 Windows 换包脚本为单进程纯内存 PowerShell（`apply-nawe-swap.ps1`）+ GUI 无窗启动器（`wscript.exe //B //NoLogo apply-nawe-swap.vbs`）+ 纯 ASCII 兼容入口（`apply-nawe-swap.cmd`），同步更新 `src/main-hook.js` 优先无窗拉起 `.vbs`。彻底消除 `timeout /t` 在 `stdio: 'ignore'` 下失败退出导致 `tasklist` 无间断重试与 Win11 Windows Terminal 接管弹窗闪烁的问题。
  2. **SSH 远程分区 Session 兼容性加固**：`src/main-hook.js` 在 `session-created` 事件中新增 `isSshRemoteSession` 判断，对 `persist:ssh-*`（`Partitions/ssh-*`）远程分区仅包装 `ses.protocol.handle('plugin')` 以支持远程侧边面板汉化，跳过 `registerPreloadScript`，避免与 `2.37.0` 中 `dist/remote/remoteWindowSecurity.js` 的 `removeSessionPreloads(ses)` 安全校验冲突。
  3. **原生层 `2.37.0` 新增弹窗全覆盖**：在 `dict/native-menu.json` 中补全 `remoteManager.js`（SSH 配置文件选择、服务启停、重连/接管提示、共享主目录、麦克风授权、组织登录确认）、`deviceChooser.js`（WebHID/USB/Serial 设备选择）、`ipcHandlers.js`（WSL Windows 文件系统路径警告）以及终端右键菜单词条。
  4. **渲染层漏译与实机截图补全**：在 `dict/ui-static.json` 与 `dict/ui-patterns.json` 中补全 `Baseline model quota reached`、`Loading plugin...`（含 1~6 点号及省略号动态动画）、`Higher limits on AI Ultra`、`Upgrade to AI Ultra`、`Terminals`、`Kill Terminal`、`Toggle sidebar` 等文案与分桶模板，保持 `Google AI Pro` 专有名词原样。
  5. **自动化回归与文档同步**：新增/更新 Windows 无窗换包脚本、SSH 分区 `session-created`、2.37.0 原生弹窗与渲染层用例；更新 `package.json` 至 `2.1.0` 并同步 `README.md`、`AGENTS.md`。
- **验证结果**：`node cli.js check` 通过、`npm test` 全部通过（63/63）、PowerShell AST 语法校验通过、本机 `2.37.0` 实装与 `node cli.js verify` 校验通过。

---

## v2.0.0 (2026-12-02)

- **适配版本**：Google Antigravity `2.36.x`
- **涉及文件**：`cli.js`、`src/{dom-engine,main-hook}.js`、`tools/{build-payload,patcher,auto-heal}.js`、`dict/{ui-static,ui-patterns,native-menu,sandbox-rules}.json`（移除 `dict/high-risk-bilingual.json`）、`tests/*.test.js`、`package.json`、`README.md`、`AGENTS.md`、`.agents/skills/nawe-maintenance/SKILL.md`
- **核心改动**：
  1. **标准中文模式全面纯中文化与词库精简**：取消「标准中文 (`zh`)」模式下按钮与弹窗的强制英文后缀，统一调整为简短明确的纯中文（仅保留 `极速模式 (Turbo)` 等极少数专名）；原有的独立「中英对照 (`bilingual`)」模式完整保留。
  2. **轻量化架构瘦身（下线后台更新自愈守护）**：移除 `hooks.json` 钩子注入与后台自愈守护进程，零常驻开销；在 `install` / `restore` 时内置 Fail-Closed 旧版残留安全清理，支持容错解析带注释/尾随逗号的 JSONC，解析失败绝不覆写用户配置。
  3. **多插件无损兼容叠加与手术刀式剥离**：取消安装阶段对其他扩展修改或局部汉化的硬拦截，自动归档 `.base.bak` 兼容基底并增量叠加；升级与 `restore` 时通过 `[NAWE-...-BEGIN/END]` 定界符精准剥离本补丁、完整保留用户其他扩展功能（追加 `--factory` 可一键洗回官方纯净原版）。
  4. **渲染层与子帧防冲突体系全面加固**：
     - 互通 `translate="no"` / `.notranslate` / `[data-notranslate]` 与中文 `aria-label` 免疫规则，自家悬浮球与 Toast 自带防翻译标记；
     - 新增单节点高频改写乒乓熔断器、外部二次篡改温和提示及 `processTextRun` 拆分节点断裂自动复位，杜绝死循环与半截文字残留；
     - 默认尊重 `closed` Shadow DOM 封闭边界，修复主进程 `Tray` Proxy `instanceof` 原型链；
     - 修复 `buildMainHookModuleSource` 中 `module.exports.boot` 导出断层导致主进程钩子静默未启动的问题，并统一 `installMainHook` 与 `createElectronProxy` 共享状态防止重复注册监听器或二次包装 `protocol.handle('plugin')`；
     - 恢复并加固 `plugin://` 与官方回环 Sidecar 侧边面板安全注入：惰性解析 `protocol.handle('plugin')`（支持分区 `Session`、清理 `Transfer-Encoding: chunked` / `Content-Encoding` / `Connection` 传输头与 `Cache-Control: no-store` 防缓存），优化 `electronProxy` 描述符转发以零提前求值惰性 C++ Getter，新增 `did-frame-navigate`（带多段短延迟幂等重试）+ `frame-created` → `dom-ready` 绕过 OOPIF 换帧与外部字体加载阻塞，并通过 `data-nawe-subframe-active` 实现 Isolated/Main World 跨世界幂等锁定；同时通过 `extensions:send-authorities` 与 `window.sidecar` / `script[src="/preload.js"]` / `[data-testid^="swarm-"]` 正向门控精准放行 `127.0.0.1` Sidecar 子帧，严禁污染用户本地 `localhost:*` 开发预览端口；同源 `<iframe>` 新增五层守卫保护 Generative UI / `srcdoc` 沙盒，`postMessage` 改为按握手定向同步以零打扰 MCP Apps；
     - 补充覆盖 Antigravity `2.36.x` Swarm 协作看板与插件详情页、应用市场「科学研究」（6 个插件）与「更多插件」卡片/技能/README 详情页、归档通知 Markdown 弹窗（含内联图标）、新建项目悬浮提示、创建项目/远程连接云端资源挂载说明，以及模型低额度/耗尽悬浮提示。

## v1.0.9 (2026-11-28) · `d8729b0`

- **适配版本**：Google Antigravity `2.36.0`
- **涉及文件**：`src/main-hook.js`、`src/dom-engine.js`、`tools/build-payload.js`、`tools/auto-heal.js`、`dict/ui-static.json`、`dict/ui-patterns.json`、`dict/high-risk-bilingual.json`、`dict/native-menu.json`、`tests/{dom-engine,main-hook,build-payload,auto-heal}.test.js`、`package.json`、`README.md`
- **核心改动与踩坑原因**：
  1. **`plugin://` Swarm Board 子帧语言同步与首屏防漏译**：修复子帧无法同步主窗口当前语言模式的问题，新增基于 `window.parent.postMessage` 的 `__naweQueryMode` / `__naweSyncMode` 握手协议；在主进程 `protocol.handle('plugin')` 中直接拦截 `/preload.js` 注入渲染引擎并删除旧 `content-length`，避免外部字体加载阻塞导致渲染前漏译。
  2. **含 `/swarm` 的富文本段落翻译**：支持 Swarm Board 中包含 `/swarm` 指令标签的 `innerHTML` 段落翻译，同时确保 `/swarm` 标识符本身不被改写。
  3. **2.36.0 新增 UI 覆盖**：补全 Side Question 空状态提示、Agent 选择器、已选 Agent 标签/悬浮提示、Orchestrator 行文案、Agent 弹窗及首页问候语等词条。

## v1.0.8 (2026-11-26) · `65d02b9`

- **涉及文件**：`cli.js`、`src/main-hook.js`、`src/dom-engine.js`、`tools/auto-heal.js`、`tools/build-payload.js`、`dict/{native-menu,ui-static,ui-patterns,high-risk-bilingual}.json`、`tests/{auto-heal,main-hook,dom-engine,build-payload}.test.js`、`package.json`、`README.md`
- **核心改动与踩坑原因**：
  1. **攻克 Electron 44 冻结导出导致的右键菜单失效**：新版 Electron 将导出的 `Menu`/`ipcMain`/`dialog`/`Tray` 设为只读/不可配置，传统属性覆写失效。主进程引入 `installModuleLoadHook(require('module'))` 与 `createElectronProxy`，以完全符合 ES6 Proxy 不变量的对象代理替代直接覆写。
  2. **三层更新自愈守护（Update Auto-Heal）**：官方 NSIS 更新会覆盖 `resources/app.asar` 并清空 `resources/.nawe-backups`。新增 `tools/auto-heal.js`，通过主进程拦截 `updater:quit-and-install` / `updater:apply` 在 `os.tmpdir()` 拉起独立 `--post-update-watch` 守护进程，结合用户持久目录 `~/.gemini/config/hooks.json` 的 `SessionStart` / `PreInvocation` 钩子实现更新后自动备份新版并弹出【确定】一键恢复窗口（`restore` 时自动清理钩子）。
  3. **SSH 远程连接支持**：新增 `dist/remote/sshPromptPreload.js` 注入入口，补全 Open SSH Host 弹窗与 SSH 远程安全确认提示汉化。

## v1.0.7 (2026-11-26) · `aaec8a7`

- **涉及文件**：`src/main-hook.js`、`src/dom-engine.js`、`dict/{native-menu,ui-static,ui-patterns,high-risk-bilingual}.json`、`tests/{dom-engine,main-hook}.test.js`、`package.json`
- **核心改动与踩坑原因**：
  1. **原生右键菜单与 Sidecar 初版打通**：打通 `ipcMain.handle('window:show-context-menu')`（保留菜单项 `id`）与 preload `invoke` 预翻译双链路，并用 `WeakSet` 防止 `Menu.prototype.popup` 递归重建；初版支持 `defaultSession.registerPreloadScript({ type: 'frame' })` 注入 `plugin://` 子帧。
  2. **精细化 `Cancel` 语义区分**：常规界面中的 `Cancel` 翻译为纯中文 `取消`，仅在高风险审批弹窗上下文中强制显示双语 `取消 (Cancel)`。
  3. **相邻拆分文本节点安全合并**：支持合并 React/JSX 拆分的相邻文本节点以提升匹配率，同时加边界守卫防止误伤 `Use` + `Voice` 等独立按钮组合。
  4. **界面补全**：补全 Automations、Review、Search、Open File、Feedback、Code Block 与 Swarm UI 词库。

## v1.0.6 (2026-11-26) · `3f42c75`

- **适配版本**：Google Antigravity `2.35.2`
- **涉及文件**：`dict/{ui-static,ui-patterns,high-risk-bilingual}.json`、`tests/dom-engine.test.js`、`README.md`、`package.json`（移除冗余 `SECURITY.md`）
- **核心改动**：适配 Antigravity `2.35.2` 新增的运行中模型切换提示、侧边栏显示选项、命令面板（Command Palette）以及项目/对话右键与操作菜单。

## v1.0.5 (2026-11-25) · `89eec28`

- **适配版本**：Google Antigravity `2.34.0` ~ `2.35.1`
- **涉及文件**：`cli.js`、`src/{dom-engine,main-hook}.js`、`tools/{patcher,build-payload}.js`、`dict/*.json`、`tests/{dom-engine,main-hook,patcher}.test.js`、`启动汉化工具.bat`、`README.md`、`package.json`
- **核心改动与踩坑原因**：
  1. **大规模 UI 与全应用市场覆盖**：新增 Antigravity `2.34` ~ `2.35.1` 的模型/积分配额面板、Orchestrator、Permissions、Browser Rules、Customizations/Skills 以及应用市场全部 9 大分类 108 款插件详情页词库（新增静态词条约 4000 条、动态模板约 1500 行）。
  2. **抗版本漂移归一化引擎**：在 `dom-engine.js` 与 `main-hook.js` 中引入排版/大小写/弯引号/省略号/连字符/尾随标点归一化匹配，减少客户端小版本微调导致的掉译。
  3. **客户端内一键重启换包**：主进程新增 `pending-swap.json` 轮询监听器，补丁就绪后直接在客户端窗口内弹出原生【立即重启生效】对话框，解决命令行沙盒拦截弹窗的痛点。

## v1.0.4 (2026-11-20) · `5bddc53`

- **涉及文件**：`src/dom-engine.js`、`dict/{sandbox-rules,ui-patterns,ui-static}.json`、`tests/dom-engine.test.js`、`package.json`
- **核心改动**：补全全部内置斜杠指令的中文说明、技能动态匹配模板以及语音输入悬浮提示词。

## v1.0.3 (2026-11-20) · `425cc19`

- **涉及文件**：`src/{dom-engine,main-hook}.js`、`dict/{native-menu,sandbox-rules,ui-patterns,ui-static}.json`、`tests/{dom-engine,main-hook}.test.js`、`package.json`
- **核心改动与踩坑原因**：支持在 AI 正文与文件查看器内触发划词悬浮工具栏的翻译；支持将带快捷键后缀的按钮（如 `Copy Ctrl+C`）拆分为中文标签 + 原样保留快捷键后缀，并补全复制菜单词条。

## v1.0.2 (2026-11-20) · `ca1d80a`

- **涉及文件**：`src/dom-engine.js`、`dict/{high-risk-bilingual,sandbox-rules,ui-patterns}.json`、`tests/dom-engine.test.js`、`package.json`
- **核心改动与踩坑原因**：修复终端命令审批选项中含有内部单引号、中文路径、换行符及 PowerShell `$env:` 变量时匹配失败及局部重复替换导致循环的问题。

## v1.0.1 (2026-11-20) · `bce3831`

- **涉及文件**：`src/dom-engine.js`、`dict/{ui-patterns,ui-static}.json`、`tests/dom-engine.test.js`、`package.json`
- **核心改动与踩坑原因**：新增 `strictBareCommandSlugs` 守卫，严格保护不带 `/` 前缀的裸指令标识符（如 `goal`、`grill-me`、`teamwork`），仅翻译斜杠类型提示菜单中的描述文本。

## v1.0.0 (2026-11-20) · `cbe24bb`

- **核心里程碑**：项目首个正式版发布，确立整体无依赖安全架构：
  - `tools/asar-lite.js`：纯原生 ASAR 4 字节对齐 Pickle 解析与分块 SHA-256 校验；
  - `tools/patcher.js`：独立 `.nawe-backups` 防覆写原版备份、第三方补丁防污染检测、两段式热换包与无损还原；
  - `src/main-hook.js`：主进程无侵入菜单/托盘/弹窗代理；
  - `src/dom-engine.js`：渲染层两级物理免疫沙盒、右下角 Shadow DOM 语言切换器与异常自动熔断机制。
