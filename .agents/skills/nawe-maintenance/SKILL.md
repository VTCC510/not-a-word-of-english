---
name: nawe-maintenance
description: >-
  Standard maintenance workflow for the not-a-word-of-english (一点英语都不会) Antigravity Chinese localization tool.
  Use this skill whenever adapting to a new Antigravity client version, adding or editing dictionary entries in dict/,
  fixing untranslated or mistranslated UI text, modifying src/main-hook.js, src/dom-engine.js, or tools/, or preparing a new release.
---

# 「一点英语都不会」日常维护与版本适配手册

本技能规定了在 **不破坏四重安全防线**、**不遗失上下文细节** 的前提下，维护 `not-a-word-of-english` 汉化项目的标准操作流程（SOP）。

---

## 一、词典分类与准入决策树

新增或修改翻译词条前，必须先判断目标文案所属层级与风险等级，**严禁放错文件**：

1. **Electron 原生层（顶部菜单 / 右键菜单 / 系统托盘 / 原生弹窗）** → `dict/native-menu.json`
   - 静态菜单项：`menuLabels`
   - 动态菜单模板（如 `3 agents running`）：`menuPatterns`
   - 普通系统弹窗：`dialogs.exact` / `dialogs.patterns`
   - 高风险退出/确认弹窗（强制双语）：`dialogs.bilingualConfirm`
2. **高风险操作与终端命令授权文案** → `dict/high-risk-bilingual.json`
   - 凡涉及命令审批（Allow / Always Allow / Deny）、沙盒外运行、删除、覆盖、权限提升的提示与按钮，**必须**放入此文件。
   - **硬性约束**：译文**必须保留英文原文**（如 `允许本次执行 (Yes, allow this time)`），且键名**严禁与 `dict/ui-static.json` 重复**。
3. **主界面动态参数模板** → `dict/ui-patterns.json`
   - 适用于含数字、时间、文件名、模型名、计数等变量的文案（如 `3 files changed`、`Updated 5m ago`）。
   - **性能要求**：每条正则模板应尽量填写 `keywords` 数组（小写英文关键词），使渲染引擎走分桶索引匹配，避免全表正则扫描卡顿。
4. **主界面常规静态文案** → `dict/ui-static.json`
   - 置于 `exact` 字段下。**严禁**收录 `sandbox-rules.json` 中定义的受保护斜杠指令（如 `/goal`、`/plan`、`/swarm` 等）。
5. **免疫区选择器与指令/代码防误伤规则** → `dict/sandbox-rules.json`
   - 若发现新版本 AI 代码区、终端或特定第三方容器被误翻，将对应 CSS 选择器加入 `hardImmuneSelectors` 或 `proseImmuneSelectors`；新增官方内置斜杠指令时同步补充到 `preservedSlashCommands`。

---

## 二、跟进上游 Antigravity 客户端新版本的标准流程

### 1. 检查工作区干净度与本机客户端状态
动手修改任何文件前，先运行 `git status` 检查工作区是否干净（防止与其他分对话未提交的半成品混改冲突），再运行只读状态命令确认当前安装路径、客户端版本及 `.nawe-backups` 原版备份健康度：
```bash
git status --short
node cli.js status
```

### 2. 排查新版变更点（只读分析，严禁提交官方文件）
- 查看新版 `app.asar` 中的 `package.json` 确认新版本号。
- 检查 `app.asar` 内的 preload / 主进程入口是否有新增（目前 `tools/build-payload.js` 已覆盖 `dist/main.js`、`dist/preload.js`、`dist/ideInstall/wizardPreload.js`、`dist/remote/sshPromptPreload.js`，以及 `plugin://` sidecar 注入）。若官方新增了独立子窗口 preload 或新协议面板，需同步扩展 `tools/build-payload.js` 或 `src/main-hook.js`。
- 收集漏译、错译或新增设置项/面板的原始英文文案（注意检查是否处于 `plugin://` iframe 或 Shadow DOM 中）。

### 3. 增补词条与引擎适配
- 按「一、词典分类决策树」将新词条录入对应 `dict/*.json`。
- 若遇到正文区新增 UI 控件无法穿透、或代码区被误穿，优先通过 `dict/sandbox-rules.json` 调整；确需修改 `src/dom-engine.js` 或 `src/main-hook.js` 时，必须保证：
  - 渲染层零 `require()` 调用；
  - 不增删宿主 React DOM 结构；
  - 主进程 Electron Proxy 保持 ES6 Proxy 不变量与熔断降级机制。

### 4. 补充自动化回归测试
- 渲染层词条、沙盒隔离、斜杠指令保护及高风险双语用例 → 追加至 `tests/dom-engine.test.js`。
- 主进程菜单、托盘、弹窗、`plugin://` 注入及 Electron Proxy 用例 → 追加至 `tests/main-hook.test.js`。
- 构建载荷或自愈钩子改动 → 追加至 `tests/build-payload.test.js` / `tests/auto-heal.test.js`。

---

## 三、本地安全验证与发版收尾清单

每次提交或结束当前维护对话前，**必须依次完成以下检查**：

1. **词典安检与脚本编译审计**：
   ```bash
   node cli.js check
   ```
   确认输出 `[校验通过] 全部词典、安全规则与注入脚本语法均正常！`（验证高风险双语含英文、无斜杠指令越界、无正则语法错误、`ui-static` 与 `high-risk-bilingual` 零重叠、preload 零 `require()`）。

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

4. **版本号与持久记忆同步落盘（防上下文压缩失忆）**：
   - 若准备发布新版本，按 SemVer 规则递增 `package.json` 的 `version`（词条补全/Bug 热修升 `1.0.x`；适配客户端新版本升 `1.x.0`；重大架构升级升 `2.0.0`），并同步更新 `README.md` 中的适配版本号说明。
   - **必须更新 `CHANGELOG.md`**：记录本次适配的 Antigravity 版本、改动文件列表、**为什么这样改**以及遇到的新边界/踩坑细节。
   - 若总结出新的跨版本通用铁律，精简补充到根目录 `AGENTS.md`（注意控制 `AGENTS.md` 总大小在 `24,000` 字节以内，且不要添加 YAML frontmatter）。
   - 完成 `git commit` 后，提醒用户可将当前版本对话归档（Archive），下次按新任务开干净的新对话。
