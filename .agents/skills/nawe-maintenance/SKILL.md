---
name: nawe-maintenance
description: >-
  Standard maintenance workflow for the not-a-word-of-english (一点英语都不会) Antigravity Chinese localization tool.
  Use this skill whenever adapting to a new Antigravity client version, adding or editing dictionary entries in dict/,
  fixing untranslated or mistranslated UI text, modifying src/main-hook.js, src/dom-engine.js, or tools/, or preparing a new release.
---

# 「一点英语都不会」日常维护与版本适配手册

本技能规定了在 **不破坏安全防线**、**不遗失上下文细节** 的前提下，维护 `not-a-word-of-english` 汉化项目的标准操作流程（SOP）。

---

## 一、词典分类与准入决策树

新增或修改翻译词条前，必须先判断目标文案所属层级与风险等级，**严禁放错文件**：

1. **Electron 原生层（顶部菜单 / 右键菜单 / 系统托盘 / 原生弹窗）** → `dict/native-menu.json`
   - 静态菜单项：`menuLabels`
   - 动态菜单模板（如 `3 agents running`）：`menuPatterns`
   - 系统弹窗：`dialogs.exact` / `dialogs.patterns`
2. **主界面动态参数模板** → `dict/ui-patterns.json`
   - 适用于含数字、时间、文件名、模型名、命令授权或计数变量的文案（如 `3 files changed`、`Updated 5m ago`、`Requesting permission to run ...`）。
   - **性能要求**：每条正则模板应尽量填写 `keywords` 数组（小写英文关键词），使渲染引擎走分桶索引匹配，避免全表正则扫描卡顿。
3. **主界面常规静态文案** → `dict/ui-static.json`
   - 置于 `exact` 字段下（标准中文模式下统一采用简短明确的纯中文，仅极少数官方专名如 `极速模式 (Turbo)` 保留原名）。
   - **严禁**收录 `sandbox-rules.json` 中定义的受保护斜杠指令（如 `/goal`、`/plan`、`/swarm` 等）。
4. **免疫区选择器与指令/代码防误伤规则** → `dict/sandbox-rules.json`
   - 若发现新版本 AI 代码区、终端或特定第三方容器被误翻，将对应 CSS 选择器加入 `hardImmuneSelectors` 或 `proseImmuneSelectors`；新增官方内置斜杠指令时同步补充到 `preservedSlashCommands`。

---

## 二、跟进上游 Antigravity 客户端新版本的标准流程

### 1. 检查工作区干净度与本机客户端状态
动手修改任何文件前，先运行 `git status` 检查工作区是否干净，再运行只读状态命令确认当前安装路径、客户端版本及 `.nawe-backups` 原版备份健康度：
```bash
git status --short
node cli.js status
```

### 2. 排查新版变更点（只读分析，严禁提交官方文件）
- 查看新版 `app.asar` 中的 `package.json` 确认新版本号。
- 检查 `app.asar` 内的 preload / 主进程入口是否有新增（目前 `tools/build-payload.js` 已覆盖 `dist/main.js`、`dist/preload.js`、`dist/ideInstall/wizardPreload.js`、`dist/remote/sshPromptPreload.js`，以及 `plugin://` 帧级注入）。若官方新增了独立子窗口 preload 或新协议面板，需同步扩展 `tools/build-payload.js` 与 `stripPreloadJsSource`。
- 收集漏译、错译或新增设置项/面板的原始英文文案（注意检查是否处于 `plugin://` iframe 或 `open` Shadow DOM 中）。

### 3. 增补词条与引擎适配
- 按「一、词典分类决策树」将新词条录入对应 `dict/*.json`。
- 若遇到正文区新增 UI 控件无法穿透、或代码区被误穿，优先通过 `dict/sandbox-rules.json` 调整；确需修改 `src/dom-engine.js` 或 `src/main-hook.js` 时，必须保证：
  - 渲染层零 `require()` 调用；
  - 不增删宿主 React DOM 结构，不侵入 `closed` Shadow DOM 与 `localhost:*` 开发预览子帧；
  - 主进程 Electron Proxy 保持 ES6 Proxy 不变量与熔断降级机制。

### 4. 补充自动化回归测试
- 渲染层词条、沙盒隔离、斜杠指令保护与防冲突用例 → 追加至 `tests/dom-engine.test.js`。
- 主进程菜单、托盘、弹窗、`plugin://` 注入及 Electron Proxy 用例 → 追加至 `tests/main-hook.test.js`。
- 构建载荷、可逆剥离或兼容打包改动 → 追加至 `tests/build-payload.test.js` / `tests/patcher.test.js`。

---

## 三、本地安全验证与发版收尾清单

每次提交或结束当前维护对话前，**必须依次完成以下检查**：

1. **词典安检与脚本编译审计**：
   ```bash
   node cli.js check
   ```
   确认输出 `[校验通过] 全部词典、安全规则与注入脚本语法均正常！`。

2. **全量单元测试**：
   ```bash
   npm test
   ```
   确认 `tests/*.test.js` 全部通过（0 fail、0 skipped）。

3. **（可选）本机实装与完整性验证**：
   ```bash
   node cli.js install --yes --apply
   node cli.js verify
   ```

4. **版本号与持久记忆同步落盘**：
   - 若准备发布新版本，按 SemVer 规则递增 `package.json` 的 `version`，并同步更新 `README.md` 与 `CHANGELOG.md`。
   - 若总结出新的跨版本通用铁律，精简补充到根目录 `AGENTS.md`（注意控制 `AGENTS.md` 总大小在 `24,000` 字节以内，且不要添加 YAML frontmatter）。
   - 完成 `git commit` 后，提醒用户可将当前版本对话归档（Archive），下次按新任务开干净的新对话。
