# not-a-word-of-english（一点英语都不会）项目维护规范

本文件为 **Google Antigravity 桌面客户端** 汉化项目（`not-a-word-of-english`）的常驻工程记忆。每次开启新对话或触发上下文压缩后，请严格遵守以下架构约束、安全铁律与防回归经验。

---

## 一、项目定位与核心约束

- **定位**：安全、轻量、纯原生 **Node.js ≥ 18** 离线运行的 Antigravity（Windows Electron）中文本地化工具。
- **零外部依赖铁律**：`package.json` 中 `dependencies` 必须保持 `{}`。**严禁引入任何第三方 npm 包**，所有 ASAR 读写、SHA-256 校验、Electron 代理、DOM 翻译与测试均基于 Node.js 内置模块与原生 Web API 实现。
- **运行模式**：右下角独立 Shadow DOM 可拖动悬浮按钮，支持免重启切换 `标准中文 (zh)` / `中英对照 (bilingual)` / `英文原版 (en)`。

### 核心目录与常用命令

| 路径 | 职责 |
| :--- | :--- |
| `cli.js` | 统一 CLI 与交互菜单入口（`status` / `check` / `install` / `apply` / `restore` / `verify`） |
| `src/main-hook.js` | Electron 主进程原生菜单、动态右键菜单、托盘、系统弹窗与 `plugin://` 注入代理 |
| `src/dom-engine.js` | 渲染层安全翻译引擎、物理免疫沙盒、抗漂移归一化与右下角 Shadow DOM 语言切换器 |
| `dict/native-menu.json` | Electron 顶部原生菜单、托盘、右键菜单及系统弹窗（含 `dialogs.bilingualConfirm`）词库 |
| `dict/ui-static.json` | 主界面常规静态文案词库（`exact`） |
| `dict/ui-patterns.json` | 动态参数模板词库（`patterns`，带 `keywords` 分桶索引） |
| `dict/high-risk-bilingual.json` | **高风险操作与终端命令授权强制双语词库**（译文必须保留英文原文） |
| `dict/sandbox-rules.json` | 物理免疫区选择器、斜杠指令白名单、代码特征防误伤与高风险关键词规则 |
| `tools/asar-lite.js` | 零依赖原生 ASAR 4 字节对齐读写、分块 SHA-256 完整性校验与虚拟补丁引擎 |
| `tools/build-payload.js` | 词典安全审计与主进程/渲染层自包含注入载荷构建器 |
| `tools/patcher.js` | 客户端路径探测、SHA-256 防覆写备份、两段式原子换包与一键无损还原 |
| `tools/auto-heal.js` | 客户端更新自愈守护（`--post-update-watch` + `~/.gemini/config/hooks.json` 钩子） |
| `tests/*.test.js` | 基于 Node.js 原生 `node:test` 的全量安全与功能回归测试 |

**必跑验证命令**：
- 离线词典安检与脚本语法审计：`node cli.js check`
- 全量单元测试：`npm test`（等价于 `node --test tests/*.test.js`）

---

## 二、四重安全铁律（任何改动严禁突破）

1. **斜杠指令与代码标识符原样保护**
   - `dict/sandbox-rules.json` 中的 `preservedSlashCommands`（如 `/goal`、`/grill-me`、`/teamwork`、`/plan`、`/compact`、`/swarm` 等）及 `strictBareCommandSlugs` 绝不可翻译；`dict/ui-static.json` 严禁直接收录受保护的斜杠指令（`build-payload.js` 会拦截报错）。
   - 斜杠补全菜单仅翻译描述文案；路径（Windows/Unix）、URL、邮箱、CLI 参数（`--flag`）、环境变量（`$VAR` / `%VAR%`）、PowerShell Cmdlet、驼峰/下划线/点号标识符、缩写词（`API`/`MCP`/`AST`/`WSL` 等）必须严格屏蔽。
2. **高风险操作与终端命令授权强制双语对照**
   - 所有涉及命令审批、沙盒外执行、权限提升、删除、覆盖、退出的提示与按钮，必须放入 `dict/high-risk-bilingual.json`（或 `native-menu.json` 的 `dialogs.bilingualConfirm`），且译文**必须包含英文原文**（如 `允许执行 (Allow)`，`build-payload.js` 会强制校验 `/[A-Za-z]/`）。
   - `ui-static.json.exact` 与 `high-risk-bilingual.json.exact` 必须保持**零键名重叠**。常规界面按钮（如普通 `Cancel`）译为纯中文，高风险弹窗内自动切换双语对照（如 `取消 (Cancel)`）。
3. **两级物理免疫沙盒 + Origin 隔离 + Preload 纯净性**
   - **Origin 隔离**：仅在 Antigravity 本地 Hub UI / 引导页 / `plugin:` / `127.0.0.1` / `localhost` 生效，严禁污染内置浏览器打开的外部网页。
   - **两级沙盒**：硬免疫区（Monaco 编辑器、Diff、xterm 终端、`pre`/`code`、`contenteditable`、路径面包屑、命令行预览）100% 锁定；正文免疫区（AI 消息正文、流式逐词 `<span>` 片段、文件查看器代码区、文件树、Git 日志）锁定正文，仅穿透明确的 UI 控件（`button`、`[role="menuitem"]` 等）。
   - **DOM 与 Preload 安全**：绝不增删宿主 React DOM 节点结构，只改文本值与白名单属性（悬浮切换器独立挂载于带 `data-nawe-skip="true"` 的 Shadow DOM）；注入 `preload.js` / `nawe-frame-preload.js` 的载荷**严禁出现 `require()` 调用**（兼容 sandboxed preload）；异常累计达 15 次自动熔断恢复官方英文原版。
4. **原版备份不可覆写与防第三方污染**
   - `resources/.nawe-backups/` 按 SHA-256 指纹独立归档官方纯净 `app.asar`。检测到 `.nawe-meta.json`（`patched-by-nawe`）时，重打补丁必须复用已校验的原版备份作基底，绝不拿补丁版覆写原版备份；检测到第三方汉化痕迹则立即拒绝并中止。

---

## 三、历史踩坑与防回归铁律（v1.0.0 ~ v1.0.9 实战总结）

- **Electron 44+ 冻结模块导出**：主进程必须同时使用 `installModuleLoadHook(require('module'))` + `createElectronProxy` 为不可配置的 `electron` 导出（`Menu`、`ipcMain`、`dialog`、`Tray`、`protocol`）提供符合 ES6 Proxy 不变量的透明代理，不能仅依赖属性覆写。
- **原生菜单双轨映射**：`Menu.setApplicationMenu` 克隆汉化菜单给系统绘制，但 `Menu.getApplicationMenu` 必须返回原始英文菜单对象，否则会破坏官方异步插入 WSL 菜单、View 缩放及 macOS `check-for-updates` 按英文 label 触发的回调与动态 label 同步。
- **右键菜单双链路与防递归**：同时代理主进程 `ipcMain.handle('window:show-context-menu')`（保持项 `id` 不变）、渲染层 preload `invoke('window:show-context-menu', ...)` 预翻译，以及 `Menu.buildFromTemplate` / `Menu.prototype.popup`（用 `WeakSet` 标记已汉化菜单防止递归重建）。
- **`plugin://` 扩展面板（如 Swarm Board）三通道子帧注入与模式同步**：
  1. `defaultSession.registerPreloadScript({ type: 'frame' })` 注册 `dist/nawe-frame-preload.js`；
  2. `protocol.handle('plugin')` 拦截 `/preload.js` 注入载荷并删除旧 `content-length` 响应头，避免外部字体阻塞导致首屏漏译；
  3. `web-contents-created` 监听子帧 `dom-ready` / `did-frame-finish-load` 兜底（跳过 `webview`）。子帧通过 `window.parent.postMessage` 握手同步主窗口 `zh`/`bilingual`/`en` 状态。
- **拆分文本节点合并与复杂审批防死循环**：合并 JSX 拆分的相邻文本节点时必须严格校验控件边界，防止误伤 `Use` + `Voice` 等独立标签；审批选项含内部单引号、中文路径、换行符及 `$env` 变量时，正则替换严禁触发二次匹配死循环。
- **三层更新自愈守护（Update Auto-Heal）**：官方 NSIS 更新会覆盖 `app.asar` 并清空 `.nawe-backups`。自愈依赖 `~/.gemini/config/`（`hooks.json` 的 `SessionStart` + `PreInvocation` 钩子与 `.nawe-auto-heal.json`）配合主进程拦截 `updater:quit-and-install` / `updater:apply` 在 `os.tmpdir()` 拉起 `--post-update-watch`。修改 `tools/auto-heal.js` 时**必须非破坏性合并读写 `hooks.json`**，严禁覆盖用户原有其他钩子。
- **多 Preload 入口覆盖**：`tools/build-payload.js` 除修补 `dist/main.js`、`dist/preload.js` 外，须同步修补 `dist/ideInstall/wizardPreload.js` 与 `dist/remote/sshPromptPreload.js`（如存在）。

---

## 四、防上下文压缩与日常维护协作铁律

1. **按需查阅与技能触发**：详细历史改动背景请按需查阅根目录 `CHANGELOG.md`。当任务涉及**适配新版 Antigravity 客户端、增删改词典词条、修复漏译/误译、修改核心注入逻辑或发版**时，**必须先阅读 `.agents/skills/nawe-maintenance/SKILL.md`** 按标准 SOP 执行。
2. **多对话分流与 SemVer 版本号规范（方案 A：一版一对话，发版即归档）**：
   - 按任务类型与版本开启独立新对话，发版提交后即归档该对话，避免常驻对话堆积历史截图爆上下文：
     - **`[词条补全]`（漏译补充与译文润色）**：递增修订号 `Patch (1.0.x)`，仅改 `dict/*.json` 与测试；
     - **`[问题修复]`（Bug、防误伤与自愈热修）**：递增修订号 `Patch (1.0.x)`，局部改 `src/`、`tools/` 或 `dict/sandbox-rules.json`；
     - **`[上游适配]`（跟进 Antigravity 客户端新版本 UI）**：递增次版本号 `Minor (1.x.0)`，全量排查新面板、新 `plugin://` 子帧、新 Preload 入口与词库；
     - **`[架构升级]`（重大新特性或底层重构）**：递增主/次版本号 `Major/Minor (2.0.0 / 1.x.0)`。
3. **同工作区串行闭环防冲突**：同一工作区所有分对话共享本地磁盘文件。**每次在新对话动手改文件前，必须先检查 `git status`**：若发现存在其他对话遗留的未提交改动，先向用户确认处理方式，严禁直接混改覆盖。
4. **阶段性落盘与收尾闭环**：每次完成功能改动、Bug 修复或版本适配后，收尾前必须完成：
   - 运行 `node cli.js check` 与 `npm test`，确保全部审计与测试 100% 通过；
   - 将**改动原因、适配客户端版本、涉及文件及新发现的踩坑边界**同步追加至 `CHANGELOG.md`（发版时一并更新 `package.json` 版本号与 `README.md`；若属全局防回归规则，精简补充至本文件），绝不把关键设计决策仅留在对话上下文中；
   - 提交完成后提醒用户可将当前对话归档（Archive）；若单次对话轮次过多，先将阶段性结论与待办落盘至文档，再提醒执行 `/compact` 或新开对话。
