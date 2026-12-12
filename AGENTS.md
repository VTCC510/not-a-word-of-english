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
| `src/main-hook.js` | Electron 主进程原生菜单、动态右键菜单、托盘、系统弹窗代理与 `plugin://` 帧注入 |
| `src/dom-engine.js` | 渲染层安全翻译引擎、物理免疫沙盒、多插件防冲突熔断与右下角 Shadow DOM 语言切换器 |
| `dict/native-menu.json` | Electron 顶部原生菜单、托盘、右键菜单及系统弹窗词库 |
| `dict/ui-static.json` | 主界面常规静态文案词库（`exact`） |
| `dict/ui-patterns.json` | 动态参数模板词库（`patterns`，带 `keywords` 分桶索引） |
| `dict/sandbox-rules.json` | 物理免疫区选择器、斜杠指令白名单与代码特征防误伤规则 |
| `tools/asar-lite.js` | 零依赖原生 ASAR 4 字节对齐读写、分块 SHA-256 完整性校验与虚拟补丁引擎 |
| `tools/build-payload.js` | 词典安全审计、主进程/渲染层注入载荷构建器与定界符可逆剥离器 |
| `tools/patcher.js` | 客户端路径探测、`.orig.bak`/`.base.bak` 分轨备份、兼容叠加与手术刀式无损还原 |
| `tools/auto-heal.js` | 旧版 `hooks.json` 残留 Fail-Closed 安全清理桩与 `--session-start` 空操作兼容出口 |
| `tests/*.test.js` | 基于 Node.js 原生 `node:test` 的全量安全与功能回归测试 |

**必跑验证命令**：
- 离线词典安检与脚本语法审计：`node cli.js check`
- 全量单元测试：`npm test`（等价于 `node --test tests/*.test.js`）

---

## 二、三重核心安全铁律（任何改动严禁突破）

1. **斜杠指令与代码标识符原样保护**
   - `dict/sandbox-rules.json` 中的 `preservedSlashCommands`（如 `/goal`、`/grill-me`、`/teamwork`、`/plan`、`/compact`、`/swarm` 等）及 `strictBareCommandSlugs` 绝不可翻译；`dict/ui-static.json` 严禁直接收录受保护的斜杠指令（`build-payload.js` 会拦截报错）。
   - 斜杠补全菜单仅翻译描述文案；路径（Windows/Unix）、URL、邮箱、CLI 参数（`--flag`）、环境变量（`$VAR` / `%VAR%`）、PowerShell Cmdlet、驼峰/下划线/点号标识符、缩写词（`API`/`MCP`/`AST`/`WSL` 等）必须严格屏蔽。
2. **两级物理免疫沙盒 + Origin/子帧隔离 + Preload 纯净性**
   - **Origin 与子帧隔离**：主引擎仅在 Antigravity 本地 Hub UI / 引导页 / `plugin:` / `127.0.0.1` / `localhost` 生效；`nawe-frame-preload.js` 仅允许 `plugin://` 子帧，严禁污染外部网页与用户本地 `localhost:*` 开发预览端口；同源 `<iframe>` 须经 `shouldPenetrateIframe` 五层守卫拦截 `srcdoc` / `sandbox` / `about:` / 异端口及 `prose-immune` 内的 Generative UI。
   - **两级沙盒与标准互通**：硬免疫区（Monaco、Diff、xterm、`pre`/`code`、`contenteditable`、路径面包屑、命令行预览、`[translate='no']`、`.notranslate`、`[data-notranslate]`）100% 锁定；正文免疫区（AI 消息正文、流式逐词 `<span>`、文件查看器、文件树、Git 日志）仅穿透明确 UI 控件；尊重 `closed` Shadow DOM 封闭边界。
   - **DOM 与 Preload 安全**：绝不增删宿主 React DOM 节点结构，只改文本值与白名单属性（悬浮切换器与 Toast 独立挂载且自带防翻译属性）；注入 `preload.js` / `nawe-frame-preload.js` 的载荷**严禁出现 `require()` 调用**；单节点高频乒乓改写自动熔断礼让，全局异常累计 15 次自动熔断恢复英文原版。
3. **分轨备份与多插件无损兼容共存**
   - `resources/.nawe-backups/` 将官方纯净包归档为 `.orig.bak`（`cleanOriginal: true`），将已含其他扩展修改的基底归档为 `.base.bak`（`cleanOriginal: false`）；绝不用补丁版覆写原版备份。
   - 安装默认兼容放行其他修改并增量叠加；升级或 `restore` 时若检测到第三方后装改动，通过 `[NAWE-...-BEGIN/END]` 定界符执行手术刀式剥离，完整保留其他扩展功能（`--factory` 可随时回滚官方纯净原版）。

---

## 三、历史踩坑与防回归铁律

- **Electron 44+ 冻结模块导出与 `Tray` 原型链**：主进程使用 `installModuleLoadHook(require('module'))` + `createElectronProxy` 提供符合 ES6 Proxy 不变量的透明代理；`wrapTrayInstance` 须使用 `Object.create(RealTray.prototype)` 与 `getPrototypeOf` trap 保持 `instanceof` 兼容。
- **原生菜单双轨映射与右键防递归**：`Menu.setApplicationMenu` 克隆汉化菜单给系统绘制，`Menu.getApplicationMenu` 返回原始英文菜单对象以兼容异步 WSL 菜单、View 缩放及 `check-for-updates`；右键菜单同时代理主进程 `ipcMain.handle('window:show-context-menu')`、preload `invoke` 预翻译与 `Menu.buildFromTemplate` / `Menu.prototype.popup`（`WeakSet` 防递归）。
- **`plugin://` 扩展面板安全注入与握手同步**：`protocol.handle('plugin')`（含 `createElectronProxy` 中的 `protocolProxy`）仅在无 `'sha256-'`/`'nonce-'` 严格 CSP 时为 `/preload.js` 追加幂等载荷；同步保留 `session.registerPreloadScript({ type: 'frame' })` 与 `web-contents-created` 面向 `plugin://` 沙盒 `<iframe>` 的 `!window.__naweDomEngineController__` 幂等兜底，严禁注入 `localhost:*` 或外部网页；主窗口仅向发来 `__naweQueryMode` 握手的子帧定向同步模式；对 SSH 远程 `persist:ssh-*`（`Partitions/ssh-*`）分区须跳过 `registerPreloadScript`、仅包装 `ses.protocol.handle('plugin')`，避免与 `remoteWindowSecurity.removeSessionPreloads` 冲突；对 `persist:agy-mcp-app-*`、`persist:hub-browser-*` 及 `agy-browser-stream-*`/`agy-script-jail-*` 隔离分区须在 `session-created` 阶段零注册跳过。
- **多插件防打架与 Fail-Closed 清理**：`processTextRun` 合并相邻文本节点须绑定 `group` 分组并在结构被打断时原子复位；命令授权模板优先于代码护盾中的 `;` 检测以保留换行命令；`tools/auto-heal.js` 清理旧版 `hooks.json` 必须使用 JSONC 词法扫描且解析失败时绝不覆写原文件。
- **多 Preload 入口覆盖**：`tools/build-payload.js` 同步修补 `dist/main.js`、`dist/preload.js`、`dist/ideInstall/wizardPreload.js` 与 `dist/remote/sshPromptPreload.js`（如存在）。

---

## 四、防上下文压缩与日常维护协作铁律

1. **按需查阅与技能触发**：详细历史改动背景请按需查阅根目录 `CHANGELOG.md`。当任务涉及**适配新版 Antigravity 客户端、增删改词典词条、修复漏译/误译、修改核心注入逻辑或发版**时，**必须先阅读 `.agents/skills/nawe-maintenance/SKILL.md`** 按标准 SOP 执行。
2. **多对话分流与 SemVer 版本号规范**：
   - **`[词条补全]`**：递增修订号 `Patch (2.0.x)`；
   - **`[问题修复]`**：递增修订号 `Patch (2.0.x)`；
   - **`[上游适配]`**：递增次版本号 `Minor (2.x.0)`；
   - **`[架构升级]`**：递增主/次版本号 `Major/Minor`。
3. **同工作区串行闭环防冲突**：动手改文件前先检查 `git status`，发现遗留未提交改动须先确认。
4. **阶段性落盘与收尾闭环**：改动完成后须跑通 `node cli.js check` 与 `npm test`，同步更新 `CHANGELOG.md`（发版时更新 `package.json` 与 `README.md`）。
