'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nativeDict = require('../dict/native-menu.json');
const {
  createNativeTranslator,
  createElectronProxy,
  installModuleLoadHook,
  installMainHook,
} = require('../src/main-hook');

/**
 * 极简 Mock Electron 环境（精准模拟 Antigravity 的 Menu / Tray / dialog 行为）。
 */
function createMockElectron() {
  let activeOsMenu = null;
  const popupCalls = [];
  const closePopupCalls = [];
  const dialogCalls = [];
  const trayMenus = [];

  class MockMenuItem {
    constructor(opts) {
      Object.assign(this, {
        enabled: true,
        visible: true,
        type: opts.submenu ? 'submenu' : opts.type || 'normal',
      }, opts);
      if (Array.isArray(opts.submenu)) {
        this.submenu = MockMenu.buildFromTemplate(opts.submenu);
      }
    }
  }

  class MockMenu {
    constructor(items = []) {
      this.items = items;
    }
    insert(pos, item) {
      this.items.splice(pos, 0, item);
    }
    getMenuItemById(id) {
      for (const item of this.items) {
        if (item.id === id) return item;
        if (item.submenu) {
          const nested = item.submenu.getMenuItemById(id);
          if (nested) return nested;
        }
      }
      return null;
    }
    popup(options) {
      popupCalls.push({ menu: this, options });
    }
    closePopup(browserWindow) {
      closePopupCalls.push({ menu: this, browserWindow });
    }
    static buildFromTemplate(template) {
      return new MockMenu(template.map((t) => new MockMenuItem(t)));
    }
    static setApplicationMenu(menu) {
      activeOsMenu = menu;
    }
    static getApplicationMenu() {
      return activeOsMenu;
    }
  }

  class MockTray {
    setContextMenu(menu) {
      trayMenus.push(menu);
    }
  }

  const dialog = {
    showMessageBox(arg1, arg2) {
      const opts = arg2 !== undefined ? arg2 : arg1;
      dialogCalls.push({ kind: 'async', hasWin: arg2 !== undefined, opts });
      return Promise.resolve({ response: 0, checkboxChecked: false });
    },
    showMessageBoxSync(arg1, arg2) {
      const opts = arg2 !== undefined ? arg2 : arg1;
      dialogCalls.push({ kind: 'sync', hasWin: arg2 !== undefined, opts });
      return 0;
    },
    showOpenDialog(arg1, arg2) {
      const opts = arg2 !== undefined ? arg2 : arg1;
      dialogCalls.push({ kind: 'open', hasWin: arg2 !== undefined, opts });
      return Promise.resolve({ canceled: false, filePaths: ['C:\\demo'] });
    },
  };

  return {
    electron: { Menu: MockMenu, MenuItem: MockMenuItem, Tray: MockTray, dialog },
    getActiveOsMenu: () => activeOsMenu,
    popupCalls,
    closePopupCalls,
    dialogCalls,
    trayMenus,
  };
}

test('Translator translates standard labels, Windows mnemonics (&File), and patterns while preserving unknown names', () => {
  const t = createNativeTranslator(nativeDict);
  assert.equal(t.translateMenuLabel('&File'), '文件');
  assert.equal(t.translateMenuLabel('New Window'), '新建窗口');
  assert.equal(t.translateMenuLabel('3 agents running'), '3 个智能体运行中');
  assert.equal(t.translateMenuLabel('1 agent running'), '1 个智能体运行中');
  assert.equal(t.translateMenuLabel('Open Antigravity'), '打开 Antigravity');
  // 专有 WSL 发行版名称必须原样保留
  assert.equal(t.translateMenuLabel('Ubuntu-22.04'), 'Ubuntu-22.04');
});

test('Application menu hook keeps English lookups working for async WSL insertion and View zoom, while displaying Chinese to OS', () => {
  const env = createMockElectron();
  const { Menu, MenuItem } = env.electron;

  // 先建立 Electron 默认英文菜单
  const defaultMenu = Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Quit', role: 'quit' }] },
    { label: 'Edit', submenu: [{ label: 'Copy', role: 'copy' }, { label: 'Paste', role: 'paste' }] },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', role: 'reload' },
        { label: 'Actual Size', role: 'resetzoom' },
        { label: 'Zoom In', role: 'zoomin' },
      ],
    },
    { label: 'Help', submenu: [] },
  ]);
  Menu.setApplicationMenu(defaultMenu);

  // 安装我们的无侵入主进程钩子
  installMainHook(env.electron, nativeDict);

  // 模拟 Antigravity 的 setupApplicationMenu()
  const appMenu = Menu.getApplicationMenu();
  const fileMenu = appMenu.items.find((i) => i.label === 'File');
  assert.ok(fileMenu, 'File menu lookup must still succeed in English');
  fileMenu.submenu.insert(0, new MenuItem({ label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N' }));

  const helpMenu = appMenu.items.find((i) => i.label === 'Help');
  helpMenu.submenu.insert(0, new MenuItem({ label: 'Docs' }));
  Menu.setApplicationMenu(appMenu);

  // 验证提交给操作系统的菜单是全中文的，且保留了原生 role
  let osMenu = env.getActiveOsMenu();
  assert.deepEqual(
    osMenu.items.map((i) => i.label),
    ['文件', '编辑', '视图', '帮助']
  );
  assert.deepEqual(
    osMenu.items[0].submenu.items.map((i) => i.label),
    ['新建窗口', '退出']
  );
  assert.equal(osMenu.items[1].submenu.items[0].role, 'copy');
  assert.equal(osMenu.items[1].submenu.items[0].label, '复制');

  // 模拟 500ms 后异步插入 WSL 菜单（依赖原 appMenu 上的 label === 'File'！）
  const fileMenuLater = appMenu.items.find((i) => i.label === 'File');
  assert.ok(fileMenuLater, 'Async addWslConnectMenu lookup must still find File');
  fileMenuLater.submenu.insert(
    1,
    new MenuItem({
      label: 'Connect to WSL',
      submenu: [{ label: 'Ubuntu-22.04', type: 'checkbox', checked: false }],
    })
  );
  Menu.setApplicationMenu(appMenu);

  osMenu = env.getActiveOsMenu();
  assert.equal(osMenu.items[0].submenu.items[1].label, '连接到 WSL');
  assert.equal(osMenu.items[0].submenu.items[1].submenu.items[0].label, 'Ubuntu-22.04');
});

test('macOS check-for-updates click handler still receives original English label and syncs dynamic updates', () => {
  const env = createMockElectron();
  const { Menu, MenuItem } = env.electron;
  installMainHook(env.electron, nativeDict);

  let clickedLabel = null;
  const appMenu = Menu.buildFromTemplate([
    {
      label: 'Antigravity',
      submenu: [
        {
          id: 'check-for-updates',
          label: 'Check for Updates',
          click(menuItem) {
            clickedLabel = menuItem.label;
          },
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(appMenu);

  const osItem = env.getActiveOsMenu().getMenuItemById('check-for-updates');
  assert.equal(osItem.label, '检查更新');
  // 触发点击，验证回调拿到的是原英文 'Check for Updates'
  osItem.click(osItem);
  assert.equal(clickedLabel, 'Check for Updates');

  // 模拟 updater.js 动态改写原菜单 label
  const rawItem = Menu.getApplicationMenu().getMenuItemById('check-for-updates');
  rawItem.label = 'Downloading Update...';
  assert.equal(osItem.label, '正在下载更新...');
});

test('Tray hook translates initial menu, dynamic agent count updates, and async WSL items', () => {
  const env = createMockElectron();
  const { Menu, Tray } = env.electron;
  installMainHook(env.electron, nativeDict);

  const tray = new Tray();
  const ctxMenu = Menu.buildFromTemplate([
    { id: 'running-agents', label: 'No agents running', enabled: false },
    { type: 'separator' },
    { label: 'Open Antigravity' },
    { label: 'Quit' },
  ]);
  tray.setContextMenu(ctxMenu);

  assert.deepEqual(
    env.trayMenus[0].items.map((i) => i.label || i.type),
    ['暂无智能体运行', 'separator', '打开 Antigravity', '退出']
  );

  // 模拟 updateTrayAgentCount(4)
  ctxMenu.items[0].label = '4 agents running';
  tray.setContextMenu(ctxMenu);
  assert.equal(env.trayMenus[1].items[0].label, '4 个智能体运行中');
});

test('Dynamic context menu popup translates cleanly without infinite recursion', () => {
  const env = createMockElectron();
  const { Menu } = env.electron;
  installMainHook(env.electron, nativeDict);

  const ctx = Menu.buildFromTemplate([
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'selectAll' },
    { label: 'Quote' },
    { label: 'Side Question' },
    { label: 'Connection info…' },
    { label: 'Inspect Element' },
  ]);
  ctx.popup({ x: 10, y: 20 });

  assert.equal(env.popupCalls.length, 1);
  assert.deepEqual(
    env.popupCalls[0].menu.items.map((i) => i.label),
    ['剪切', '复制', '粘贴', '全选', '引用', '旁白追问', '连接信息…', '检查元素']
  );

  // closePopup 转发到实际弹出的汉化菜单实例
  ctx.closePopup({ id: 'win-1' });
  assert.equal(env.closePopupCalls.length, 1);
  assert.equal(env.closePopupCalls[0].menu, env.popupCalls[0].menu);
});

test('Dialog hook translates info dialogs, enforces bilingual safety on Confirm Quit, and preserves button count & order', async () => {
  const env = createMockElectron();
  const { dialog } = env.electron;
  installMainHook(env.electron, nativeDict);

  // 1) 普通信息提示框（1 参数签名）
  const infoOpts = {
    title: 'Check for Updates',
    message: 'No updates available',
    buttons: ['OK'],
  };
  await dialog.showMessageBox(infoOpts);
  // 确认未篡改调用方原始对象
  assert.equal(infoOpts.title, 'Check for Updates');
  assert.equal(env.dialogCalls[0].opts.title, '检查更新');
  assert.equal(env.dialogCalls[0].opts.message, '当前已是最新版本，暂无可用更新。');
  assert.deepEqual(env.dialogCalls[0].opts.buttons, ['确定']);

  // 2) 退出确认弹窗（2 参数签名，纯中文展示 + 按钮顺序严格 1:1）
  const quitOpts = {
    title: 'Confirm Quit',
    message: 'Are you sure you want to quit?',
    detail: 'There may be agents or background tasks running.',
    buttons: ['Cancel', 'Quit'],
  };
  dialog.showMessageBoxSync({ mockWindow: true }, quitOpts);
  assert.equal(env.dialogCalls[1].hasWin, true);
  assert.equal(env.dialogCalls[1].opts.title, '确认退出');
  assert.equal(env.dialogCalls[1].opts.message, '确定要退出 Antigravity 吗？');
  assert.equal(env.dialogCalls[1].opts.detail, '当前可能仍有智能体或后台任务正在运行。');
  assert.deepEqual(env.dialogCalls[1].opts.buttons, ['取消', '退出']);

  // 3) 文件选择弹窗仅翻译 title/buttonLabel，绝不触碰 defaultPath
  await dialog.showOpenDialog({
    title: 'Select Workspace Folder',
    buttonLabel: 'Open',
    defaultPath: 'C:\\Users\\Demo\\Projects',
  });
  assert.equal(env.dialogCalls[2].opts.title, '选择工作区文件夹');
  assert.equal(env.dialogCalls[2].opts.buttonLabel, '打开');
  assert.equal(env.dialogCalls[2].opts.defaultPath, 'C:\\Users\\Demo\\Projects');
});

test('In-app pending-swap watcher pops up native restart confirmation once, deletes signal file, and triggers swap', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-watcher-test-'));
  try {
    const stagedFile = path.join(tmpDir, 'app.asar.staged');
    const pendingSwapPath = path.join(tmpDir, 'pending-swap.json');
    fs.writeFileSync(stagedFile, 'mock-asar', 'utf8');
    fs.writeFileSync(
      pendingSwapPath,
      JSON.stringify({
        id: 'swap-req-1',
        mode: 'prompt',
        patchVersion: '1.0.5',
        actionLabel: '汉化补丁替换',
        stagedFile,
        createdAt: new Date().toISOString(),
      }),
      'utf8'
    );

    const env = createMockElectron();
    const triggered = [];
    const hookRes = installMainHook(env.electron, nativeDict, {
      pendingSwapPath,
      pollIntervalMs: 60000,
      triggerSwapFn: (info) => triggered.push(info),
    });

    assert.equal(hookRes.installed, true);
    assert.equal(hookRes.swapWatcher.active, true);

    await hookRes.swapWatcher.checkOnce();
    hookRes.swapWatcher.stop();

    assert.equal(fs.existsSync(pendingSwapPath), false, '信号文件应立即消费并删除');
    assert.equal(env.dialogCalls.length, 1);
    assert.deepEqual(env.dialogCalls[0].opts.buttons, ['立即重启生效', '稍后手动重启']);
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0].id, 'swap-req-1');

    // 二次轮询应为无操作，绝不重复弹窗
    await hookRes.swapWatcher.checkOnce();
    assert.equal(env.dialogCalls.length, 1);
    assert.equal(triggered.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Native menu and dialog translator tolerates ellipsis, curly quotes, casing, and trailing punctuation drift', () => {
  const t = createNativeTranslator(nativeDict);
  assert.equal(t.translateMenuLabel('New Window...'), '新建窗口...');
  assert.equal(t.translateMenuLabel('Downloading Update\u2026'), '正在下载更新...');
  assert.equal(t.translateMenuLabel('check for updates:'), '检查更新：');
  assert.equal(
    t.translateDialogText('There may be agents\u00a0or\nbackground tasks running.'),
    '当前可能仍有智能体或后台任务正在运行。'
  );
  const translatedQuit = t.translateDialogOptions({
    title: 'CONFIRM QUIT',
    message: 'Are you sure you want to quit?',
    buttons: ['cancel', 'Quit'],
  });
  assert.equal(translatedQuit.title, '确认退出');
  assert.deepEqual(translatedQuit.buttons, ['取消', '退出']);
});

test('Native Electron right-click context menus translate submenus and keep bilingual safety items', () => {
  const env = createMockElectron();
  installMainHook(env.electron, nativeDict);

  const ctxMenu = env.electron.Menu.buildFromTemplate([
    { label: 'Open In', submenu: [{ label: 'Open in Side Panel' }, { label: 'Side Panel (Default)' }] },
    { label: 'Close Tabs to the Right' },
    { label: 'Fork', submenu: [{ label: 'Fork in Current Workspace' }, { label: 'Fork in New Workspace' }] },
    { label: 'Undo to Here' },
    { label: 'Delete Project' },
    { label: 'Delete Permanently' },
  ]);
  ctxMenu.popup({});

  assert.equal(env.popupCalls.length, 1);
  assert.equal(ctxMenu.items[0].label, '打开方式');
  const shown = env.popupCalls[0].menu;
  assert.equal(shown, ctxMenu);
  assert.equal(shown.items[0].label, '打开方式');
  assert.equal(shown.items[0].submenu.items[0].label, '在侧边面板中打开');
  assert.equal(shown.items[0].submenu.items[1].label, '侧边面板（默认）');
  assert.equal(shown.items[1].label, '关闭右侧标签页');
  assert.equal(shown.items[2].label, '分支对话');
  assert.equal(shown.items[2].submenu.items[0].label, '在当前工作区中派生');
  assert.equal(shown.items[2].submenu.items[1].label, '在新工作区中派生');
  assert.equal(shown.items[3].label, '回滚到此处');
  assert.equal(shown.items[4].label, '删除项目');
  assert.equal(shown.items[5].label, '永久删除');
});

test('IPC window:show-context-menu translates nested menus while preserving ids, and skips duplicate popup rebuilds', async () => {
  const handlers = new Map();
  const appListeners = new Map();
  const env = createMockElectron();
  env.electron.ipcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  };
  env.electron.app = {
    on(event, fn) {
      if (!appListeners.has(event)) appListeners.set(event, []);
      appListeners.get(event).push(fn);
    },
  };

  installMainHook(env.electron, nativeDict, {
    sidecarPayloadSource: '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweInjected=1;/* [NAWE-PRELOAD-ENGINE-END] */',
  });

  let receivedItems = null;
  env.electron.ipcMain.handle('window:show-context-menu', async (_event, items) => {
    receivedItems = items;
    const menu = env.electron.Menu.buildFromTemplate(items);
    menu.popup({});
    return 'conv-rename';
  });

  const handler = handlers.get('window:show-context-menu');
  const rawConvItems = [
    { id: 'conv-rename', label: 'Rename' },
    { id: 'conv-pin', label: 'Pin' },
    { id: 'conv-unread', label: 'Mark Unread' },
    {
      id: 'conv-copy',
      type: 'submenu',
      label: 'Copy',
      submenu: [
        { id: 'copy-0', label: 'Conversation Name' },
        { id: 'copy-1', label: 'Conversation ID' },
        { id: 'copy-2', label: 'Workspace Name' },
        { id: 'copy-3', label: 'Project Name' },
      ],
    },
    {
      id: 'conv-split',
      type: 'submenu',
      label: 'Split',
      submenu: [
        { id: 'split-0', label: 'Split Right' },
        { id: 'split-1', label: 'Split Down' },
        { id: 'split-2', label: 'Replace with New' },
        { id: 'split-3', label: 'Remove from Split' },
      ],
    },
    { id: 'conv-archive', label: 'Archive' },
    { id: 'conv-delete', label: 'Delete' },
    { id: 'proj-copy', label: 'Copy Project Name' },
    { id: 'proj-settings', label: 'Project Settings' },
    { id: 'proj-delete', label: 'Delete Project' },
  ];

  const retId = await handler({}, rawConvItems);
  assert.equal(retId, 'conv-rename');
  assert.equal(rawConvItems[0].label, 'Rename');
  assert.equal(receivedItems[0].id, 'conv-rename');
  assert.equal(receivedItems[0].label, '重命名');
  assert.equal(receivedItems[1].label, '置顶');
  assert.equal(receivedItems[2].label, '标为未读');
  assert.equal(receivedItems[3].label, '复制');
  assert.deepEqual(
    receivedItems[3].submenu.map((i) => [i.id, i.label]),
    [
      ['copy-0', '对话名称'],
      ['copy-1', '对话 ID'],
      ['copy-2', '工作区名称'],
      ['copy-3', '项目名称'],
    ]
  );
  assert.equal(receivedItems[4].label, '拆分视图');
  assert.deepEqual(
    receivedItems[4].submenu.map((i) => [i.id, i.label]),
    [
      ['split-0', '向右拆分'],
      ['split-1', '向下拆分'],
      ['split-2', '替换为新对话'],
      ['split-3', '移出拆分视图'],
    ]
  );
  assert.equal(receivedItems[5].label, '归档');
  assert.equal(receivedItems[6].label, '删除');
  assert.equal(receivedItems[7].label, '复制项目名称');
  assert.equal(receivedItems[8].label, '项目设置');
  assert.equal(receivedItems[9].label, '删除项目');

  // 已经通过 IPC 翻译好的菜单在 popup 时保持原实例（不重复克隆），维持 activeContextMenu 身份一致
  assert.equal(env.popupCalls.length, 1);
  assert.equal(env.popupCalls[0].menu.items[0].label, '重命名');

  // plugin:// sidecar 注入严格隔离非 plugin:// 页面
  const wcListeners = new Map();
  const mockContents = {
    on(ev, fn) {
      wcListeners.set(ev, fn);
    },
  };
  for (const fn of appListeners.get('web-contents-created') || []) {
    fn({}, mockContents);
  }
  const executed = [];
  const finishLoad = wcListeners.get('did-frame-finish-load');
  assert.ok(finishLoad);

  finishLoad({
    frame: {
      url: 'plugin://swarm-board/index.html',
      executeJavaScript(code) {
        executed.push(code);
        return Promise.resolve();
      },
    },
  });
  finishLoad({
    frame: {
      url: 'https://example.com/',
      executeJavaScript(code) {
        executed.push(code);
        return Promise.resolve();
      },
    },
  });
  finishLoad({
    frame: {
      url: 'http://127.0.0.1:9999/',
      executeJavaScript(code) {
        executed.push(code);
        return Promise.resolve();
      },
    },
  });

  assert.equal(executed.length, 2);
  assert.match(executed[0], /__naweInjected=1/);
  // plugin:// 无门控直接注入，而未登记的 127.0.0.1 回环子帧必带 window.sidecar 正向特征门控
  assert.doesNotMatch(executed[0], /window\.sidecar/);
  assert.match(executed[1], /window\.sidecar/);
});

test('Menu.buildFromTemplate translates context menus and isolates frozen Menu.prototype.popup / ipcMain.handle', async () => {
  const handlers = new Map();
  const appListeners = new Map();
  const env = createMockElectron();
  Object.defineProperty(env.electron.Menu.prototype, 'popup', {
    value: env.electron.Menu.prototype.popup,
    writable: false,
    configurable: false,
  });
  env.electron.ipcMain = {};
  Object.defineProperty(env.electron.ipcMain, 'handle', {
    value(channel, fn) {
      handlers.set(channel, fn);
    },
    writable: false,
    configurable: false,
  });
  env.electron.app = {
    on(event, fn) {
      if (!appListeners.has(event)) appListeners.set(event, []);
      appListeners.get(event).push(fn);
    },
  };

  const res = installMainHook(env.electron, nativeDict, {
    sidecarPayloadSource: '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweIsolated=1;/* [NAWE-PRELOAD-ENGINE-END] */',
  });
  assert.equal(res.installed, true);

  const built = env.electron.Menu.buildFromTemplate([
    { id: 'rename', label: 'Rename' },
    { id: 'unpin', label: 'Unpin' },
    { id: 'mark-read', label: 'Mark Unread' },
    {
      id: 'copy',
      type: 'submenu',
      label: 'Copy',
      submenu: [
        { id: 'copy-0', label: 'Conversation Name' },
        { id: 'copy-1', label: 'Conversation ID' },
        { id: 'copy-2', label: 'Workspace Name' },
        { id: 'copy-3', label: 'Project Name' },
      ],
    },
    {
      id: 'split',
      type: 'submenu',
      label: 'Split',
      submenu: [
        { id: 'split-0', label: 'Split Right' },
        { id: 'split-1', label: 'Split Down' },
        { id: 'split-2', label: 'Replace with New' },
        { id: 'split-3', label: 'Remove from Split' },
      ],
    },
    { id: 'archive', label: 'Archive' },
    { id: 'delete', label: 'Delete' },
    { id: 'copy-proj', label: 'Copy Project Name' },
    { id: 'proj-settings', label: 'Project Settings' },
    { id: 'proj-delete', label: 'Delete Project' },
  ]);

  built.popup({});
  assert.equal(env.popupCalls.length, 1);
  const shown = env.popupCalls[0].menu;
  assert.equal(shown, built);
  assert.deepEqual(
    shown.items.map((i) => [i.id, i.label]),
    [
      ['rename', '重命名'],
      ['unpin', '取消置顶'],
      ['mark-read', '标为未读'],
      ['copy', '复制'],
      ['split', '拆分视图'],
      ['archive', '归档'],
      ['delete', '删除'],
      ['copy-proj', '复制项目名称'],
      ['proj-settings', '项目设置'],
      ['proj-delete', '删除项目'],
    ]
  );
  assert.deepEqual(
    shown.items[3].submenu.items.map((i) => i.label),
    ['对话名称', '对话 ID', '工作区名称', '项目名称']
  );
  assert.deepEqual(
    shown.items[4].submenu.items.map((i) => i.label),
    ['向右拆分', '向下拆分', '替换为新对话', '移出拆分视图']
  );

  // dialog 与 plugin:// 注入在 Menu.prototype.popup 不可写时依然全部可用
  await env.electron.dialog.showMessageBox({ title: 'Check for Updates', buttons: ['OK'] });
  assert.equal(env.dialogCalls[0].opts.title, '检查更新');
  assert.equal((appListeners.get('web-contents-created') || []).length, 1);
});

test('installModuleLoadHook + createElectronProxy handles completely frozen non-configurable Electron exports', async () => {
  const env = createMockElectron();
  const handlers = new Map();
  const frozenMenu = env.electron.Menu;
  Object.defineProperty(frozenMenu, 'buildFromTemplate', {
    value: frozenMenu.buildFromTemplate,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(frozenMenu.prototype, 'popup', {
    value: frozenMenu.prototype.popup,
    writable: false,
    configurable: false,
  });
  Object.freeze(frozenMenu);

  const frozenIpc = Object.freeze({
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  });
  const frozenDialog = Object.freeze(env.electron.dialog);
  const frozenTray = Object.freeze(env.electron.Tray);
  const frozenApp = Object.freeze({ on() {} });

  const realElectron = {};
  Object.defineProperties(realElectron, {
    Menu: { get: () => frozenMenu, enumerable: true, configurable: false },
    ipcMain: { get: () => frozenIpc, enumerable: true, configurable: false },
    dialog: { get: () => frozenDialog, enumerable: true, configurable: false },
    Tray: { get: () => frozenTray, enumerable: true, configurable: false },
    app: { get: () => frozenApp, enumerable: true, configurable: false },
  });
  Object.freeze(realElectron);

  const mockModule = {
    _load(request) {
      if (request === 'electron') return realElectron;
      return null;
    },
  };
  const hookRes = installModuleLoadHook(mockModule, nativeDict);
  assert.equal(hookRes.installed, true);

  // 模拟 dist/ipcHandlers.js 与 dist/main.js 的 require('electron') 及 __importStar 解构
  const proxiedElectron = mockModule._load('electron');
  assert.doesNotThrow(() => {
    for (const k of Object.keys(proxiedElectron)) void proxiedElectron[k];
  });

  proxiedElectron.ipcMain.handle('window:show-context-menu', async (_event, items) => {
    const template = items.map((i) => ({ ...i }));
    const m = proxiedElectron.Menu.buildFromTemplate(template);
    m.popup({});
    return items[0].id;
  });

  const handler = handlers.get('window:show-context-menu');
  const resId = await handler({}, [
    { id: 'sort-lbl', label: 'Sort By' },
    { id: 'sort-upd', label: 'Last Updated' },
    { id: 'sort-prm', label: 'Last Prompt' },
    { id: 'sort-cst', label: 'Custom Order' },
    { id: 'proj-exp', label: 'Show in File Explorer' },
    { id: 'proj-del', label: 'Delete Project' },
    { id: 'conv-unpin', label: 'Unpin' },
    { id: 'msg-good', label: 'Good Response' },
  ]);
  assert.equal(resId, 'sort-lbl');
  assert.deepEqual(
    env.popupCalls[0].menu.items.map((i) => i.label),
    [
      '排序方式',
      '最近更新',
      '最近提问',
      '自定义顺序',
      '在文件资源管理器中显示',
      '删除项目',
      '取消置顶',
      '回答不错',
    ]
  );

  // Tray 通过构造器代理也能拦截动态智能体计数，且保持 instanceof 原型链兼容
  const tray = new proxiedElectron.Tray();
  assert.equal(tray instanceof proxiedElectron.Tray, true);
  assert.equal(tray instanceof frozenTray, true);
  const trayMenu = proxiedElectron.Menu.buildFromTemplate([{ label: 'No agents running' }]);
  trayMenu.items[0].label = '2 agents running';
  tray.setContextMenu(trayMenu);
  assert.equal(env.trayMenus[0].items[0].label, '2 个智能体运行中');

  // 对话框也能在冻结对象下正常工作
  await proxiedElectron.dialog.showMessageBox({ title: 'Check for Updates', buttons: ['OK'] });
  assert.equal(env.dialogCalls[0].opts.title, '检查更新');
  assert.equal(createElectronProxy(realElectron, nativeDict), proxiedElectron);
});

test('plugin:// sidecar injects /preload.js safely when CSP has no script hash/nonce, keeps registerPreloadScript(frame), and runs idempotent executeJavaScript fallback without touching localhost', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const payloadSource = '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweSidecar=1;/* [NAWE-PRELOAD-ENGINE-END] */';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-frame-preload-'));
  const framePreloadFile = path.join(tmpDir, 'nawe-frame-preload.js');
  fs.writeFileSync(framePreloadFile, '// frame preload\n', 'utf8');

  async function verifyPrimaryChannel(setupFn) {
    const protoHandlers = new Map();
    const appListeners = new Map();
    const wcListeners = new Map();
    const registeredPreloads = [];
    const executed = [];

    const env = createMockElectron();
    env.electron.protocol = {
      handle(scheme, fn) {
        protoHandlers.set(scheme, fn);
      },
    };
    env.electron.session = {
      defaultSession: {
        registerPreloadScript(spec) {
          registeredPreloads.push(spec);
        },
      },
    };
    env.electron.app = {
      isReady: () => false,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    };

    const api = setupFn(env.electron);
    await new Promise((r) => setImmediate(r));
    assert.equal(registeredPreloads.length, 1);
    assert.deepEqual(registeredPreloads[0], {
      id: 'nawe-frame-preload',
      type: 'frame',
      filePath: framePreloadFile,
    });

    // 1) 无严格 hash/nonce CSP 时，/preload.js 自动追加引擎载荷并移除旧 content-length；其他路径原样放行
    api.protocol.handle('plugin', async (req) => {
      if (String(req.url).endsWith('/app.js')) {
        return new Response('console.log("app");', {
          status: 200,
          headers: { 'content-type': 'application/javascript', 'content-length': '19' },
        });
      }
      if (String(req.url).includes('strict-csp')) {
        return new Response('console.log("strict");', {
          status: 200,
          headers: {
            'content-type': 'application/javascript',
            'content-length': '22',
            'content-security-policy': "script-src 'self' 'sha256-xyz123'",
          },
        });
      }
      return new Response('console.log("sidecar-preload");', {
        status: 200,
        headers: { 'content-type': 'application/javascript', 'content-length': '29' },
      });
    });

    const injectedPreloadRes = await protoHandlers.get('plugin')({ url: 'plugin://swarm-board/preload.js' });
    const injectedBody = await injectedPreloadRes.text();
    assert.match(injectedBody, /console\.log\("sidecar-preload"\);/);
    assert.match(injectedBody, /window\.__naweSidecar=1;/);
    assert.equal(injectedPreloadRes.headers.get('content-length'), null);

    const strictCspRes = await protoHandlers.get('plugin')({ url: 'plugin://strict-csp/preload.js' });
    assert.equal(await strictCspRes.text(), 'console.log("strict");');
    assert.equal(strictCspRes.headers.get('content-length'), '22');

    const appRes = await protoHandlers.get('plugin')({ url: 'plugin://swarm-board/app.js' });
    assert.equal(await appRes.text(), 'console.log("app");');
    assert.equal(appRes.headers.get('content-length'), '19');

    // 2) 即使 registerPreloadScript 已注册，沙盒 plugin:// 子帧仍执行带守卫的幂等 executeJavaScript，且不触碰 127.0.0.1
    const mainFrame = {
      url: 'http://127.0.0.1:41234/',
      framesInSubtree: [],
      executeJavaScript(code) {
        executed.push(['main', code]);
        return Promise.resolve();
      },
    };
    const pluginSubframe = {
      url: 'plugin://swarm-board/index.html',
      executeJavaScript(code) {
        executed.push(['plugin', code]);
        return Promise.resolve();
      },
    };
    const loopbackSubframe = {
      url: 'http://127.0.0.1:51234/index.html',
      executeJavaScript(code) {
        executed.push(['loopback', code]);
        return Promise.resolve();
      },
    };
    mainFrame.framesInSubtree = [mainFrame, pluginSubframe, loopbackSubframe];
    for (const fn of appListeners.get('web-contents-created') || []) {
      fn({}, {
        mainFrame,
        on(ev, l) {
          wcListeners.set(ev, l);
        },
      });
    }
    wcListeners.get('dom-ready')();
    assert.deepEqual(executed.map((x) => x[0]), ['plugin', 'loopback']);
    assert.match(executed[0][1], /if \(!window\.__naweDomEngineController__\b/);
    assert.match(executed[0][1], /__naweSidecar=1/);
    assert.doesNotMatch(executed[0][1], /window\.sidecar/);
    assert.match(executed[1][1], /window\.sidecar/);
  }

  async function verifyFallbackWithoutRegisterApi(setupFn) {
    const appListeners = new Map();
    const wcListeners = new Map();
    const executed = [];
    const env = createMockElectron();
    env.electron.app = {
      isReady: () => true,
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    };
    setupFn(env.electron);

    const mainFrame = {
      url: 'http://127.0.0.1:41234/',
      framesInSubtree: [],
      executeJavaScript(code) {
        executed.push(['main', code]);
        return Promise.resolve();
      },
    };
    const pluginSubframe = {
      url: 'plugin://swarm-board/index.html',
      executeJavaScript(code) {
        executed.push(['plugin', code]);
        return Promise.resolve();
      },
    };
    const loopbackSubframe = {
      url: 'http://127.0.0.1:51234/index.html',
      executeJavaScript(code) {
        executed.push(['loopback', code]);
        return Promise.resolve();
      },
    };
    mainFrame.framesInSubtree = [mainFrame, pluginSubframe, loopbackSubframe];

    for (const fn of appListeners.get('web-contents-created') || []) {
      fn({}, {
        mainFrame,
        on(ev, l) {
          wcListeners.set(ev, l);
        },
      });
    }
    wcListeners.get('dom-ready')();
    assert.deepEqual(executed.map((x) => x[0]), ['plugin', 'loopback']);
    assert.match(executed[0][1], /__naweSidecar=1/);
    assert.match(executed[1][1], /window\.sidecar/);
  }

  try {
    await verifyPrimaryChannel((electron) => {
      installMainHook(electron, nativeDict, {
        sidecarPayloadSource: payloadSource,
        framePreloadPath: framePreloadFile,
      });
      return electron;
    });

    await verifyPrimaryChannel((electron) =>
      createElectronProxy(electron, nativeDict, {
        noCache: true,
        sidecarPayloadSource: payloadSource,
        framePreloadPath: framePreloadFile,
      })
    );

    await verifyFallbackWithoutRegisterApi((electron) => {
      installMainHook(electron, nativeDict, {
        sidecarPayloadSource: payloadSource,
        framePreloadPath: framePreloadFile,
      });
      return electron;
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createElectronProxy resolves protocol.handle lazily, injects via frame-created dom-ready, tracks extensions:send-authorities, and sets cache-control no-store', async () => {
  const protoHandlers = new Map();
  const ipcHandlers = new Map();
  const appListeners = new Map();
  const frameListeners = new Map();
  const executed = [];

  const env = createMockElectron();
  const realElectron = {
    Menu: env.electron.Menu,
    dialog: env.electron.dialog,
    Tray: env.electron.Tray,
    ipcMain: {
      handle(channel, fn) {
        ipcHandlers.set(channel, fn);
      },
    },
    app: {
      isReady: () => false,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    },
  };

  // 创建代理时 realElectron.protocol 尚未挂载（模拟 app.whenReady 前）
  const proxied = createElectronProxy(realElectron, nativeDict, {
    noCache: true,
    sidecarPayloadSource: '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweLazy=1;/* [NAWE-PRELOAD-ENGINE-END] */',
  });

  // 随后在 app ready 阶段才挂载 protocol.handle
  realElectron.protocol = {
    handle(scheme, fn) {
      protoHandlers.set(scheme, fn);
    },
  };

  proxied.protocol.handle('plugin', async () => {
    return new Response('console.log("lazy");', {
      status: 200,
      headers: { 'content-type': 'application/javascript', 'content-length': '20', etag: '"v1"' },
    });
  });

  const preloadRes = await protoHandlers.get('plugin')({ url: 'plugin://swarm-board/preload.js' });
  const body = await preloadRes.text();
  assert.match(body, /window\.__naweLazy=1;/);
  assert.equal(preloadRes.headers.get('cache-control'), 'no-store');
  assert.equal(preloadRes.headers.get('etag'), null);
  assert.equal(preloadRes.headers.get('content-length'), null);

  // 通过 extensions:send-authorities 记录官方 Sidecar 回环地址
  proxied.ipcMain.handle('extensions:send-authorities', async (_ev, list) => list);
  await ipcHandlers.get('extensions:send-authorities')({}, [{ baseUrl: 'http://127.0.0.1:48999/swarm' }]);

  // frame-created -> frame.on('dom-ready') 无需等待 did-frame-finish-load 即可注入
  const mainFrame = { url: 'http://127.0.0.1:41000/', framesInSubtree: [] };
  const pluginFrame = {
    url: 'plugin://swarm-board/index.html',
    on(ev, fn) {
      frameListeners.set(`plugin:${ev}`, fn);
    },
    executeJavaScript(code) {
      executed.push(['plugin', code]);
      return Promise.resolve();
    },
  };
  const knownLoopbackFrame = {
    url: 'http://127.0.0.1:48999/index.html',
    on(ev, fn) {
      frameListeners.set(`sidecar:${ev}`, fn);
    },
    executeJavaScript(code) {
      executed.push(['sidecar', code]);
      return Promise.resolve();
    },
  };
  const devPreviewFrame = {
    url: 'http://localhost:3000/',
    on(ev, fn) {
      frameListeners.set(`dev:${ev}`, fn);
    },
    executeJavaScript(code) {
      executed.push(['dev', code]);
      return Promise.resolve();
    },
  };

  const wcHandlers = new Map();
  for (const fn of appListeners.get('web-contents-created') || []) {
    fn({}, {
      mainFrame,
      on(ev, l) {
        wcHandlers.set(ev, l);
      },
    });
  }
  const onFrameCreated = wcHandlers.get('frame-created');
  assert.ok(onFrameCreated);
  onFrameCreated({}, { frame: pluginFrame });
  onFrameCreated({}, { frame: knownLoopbackFrame });
  onFrameCreated({}, { frame: devPreviewFrame });

  frameListeners.get('plugin:dom-ready')();
  frameListeners.get('sidecar:dom-ready')();
  frameListeners.get('dev:dom-ready')();

  assert.equal(executed.length, 3);
  assert.equal(executed[0][0], 'plugin');
  assert.equal(executed[1][0], 'sidecar');
  assert.equal(executed[2][0], 'dev');
  // devPreviewFrame 必须携带 window.sidecar / script[src="/preload.js"] / [data-testid^="swarm-"] 正向特征门控
  assert.match(executed[2][1], /window\.sidecar/);
  assert.doesNotMatch(executed[1][1], /window\.sidecar/);
});

test('wrapPluginProtocolHandler strips transfer-encoding/connection headers, electronProxy getOwnPropertyDescriptors defers lazy C++ getters, and did-frame-navigate injects OOPIF plugin:// frames', async () => {
  const protoHandlers = new Map();
  const appListeners = new Map();
  const executed = [];
  let sessionAccessed = false;

  const env = createMockElectron();
  const realElectron = {
    Menu: env.electron.Menu,
    dialog: env.electron.dialog,
    Tray: env.electron.Tray,
    ipcMain: { handle() {} },
    protocol: {
      handle(scheme, fn) {
        protoHandlers.set(scheme, fn);
      },
    },
    app: {
      isReady: () => false,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    },
  };
  Object.defineProperty(realElectron, 'session', {
    enumerable: true,
    configurable: true,
    get() {
      sessionAccessed = true;
      throw new Error('Session can only be received when app is ready');
    },
  });

  const proxied = createElectronProxy(realElectron, nativeDict, {
    noCache: true,
    sidecarPayloadSource: '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweNav=1;/* [NAWE-PRELOAD-ENGINE-END] */',
  });

  // 1) Object.getOwnPropertyDescriptors(__importStar 语义) 绝不提前求值抛错的 C++ getter
  assert.doesNotThrow(() => Object.getOwnPropertyDescriptors(proxied));
  assert.equal(sessionAccessed, false);

  // 2) wrapPluginProtocolHandler 清理 transfer-encoding: chunked / connection / content-encoding
  proxied.protocol.handle('plugin', async () => {
    return new Response('window.sidecar = {};', {
      status: 200,
      headers: {
        'content-type': 'application/javascript',
        'transfer-encoding': 'chunked',
        'content-encoding': 'gzip',
        connection: 'keep-alive',
        'keep-alive': 'timeout=5',
      },
    });
  });

  const res = await protoHandlers.get('plugin')({ url: 'plugin://swarm-board/preload.js' });
  assert.equal(res.headers.get('transfer-encoding'), null);
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(res.headers.get('connection'), null);
  assert.equal(res.headers.get('keep-alive'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /window\.__naweNav=1;/);

  // 3) did-frame-navigate 在 did-frame-finish-load 永不触发（如外网字体卡死）时仍立即注入新 OOPIF 子帧
  const wcHandlers = new Map();
  for (const fn of appListeners.get('web-contents-created') || []) {
    fn({}, {
      mainFrame: { url: 'http://127.0.0.1:41000/', framesInSubtree: [] },
      on(ev, l) {
        wcHandlers.set(ev, l);
      },
    });
  }
  const onDidFrameNavigate = wcHandlers.get('did-frame-navigate');
  assert.ok(onDidFrameNavigate);
  onDidFrameNavigate(
    {
      frame: {
        url: 'plugin://swarm-board/',
        isDestroyed: () => false,
        executeJavaScript(code) {
          executed.push(code);
          return Promise.resolve();
        },
      },
    },
    'plugin://swarm-board/',
    200,
    'OK',
    false,
    1,
    2
  );

  assert.equal(executed.length, 1);
  assert.match(executed[0], /data-nawe-subframe-active/);
  assert.match(executed[0], /window\.__naweNav=1;/);
});

test('session-created skips registerPreloadScript for SSH remote partitions while wrapping plugin:// protocol handler', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-ssh-session-'));
  const framePreloadFile = path.join(tmpDir, 'nawe-frame-preload.js');
  fs.writeFileSync(framePreloadFile, '// frame preload', 'utf8');

  const appListeners = new Map();
  const env = createMockElectron();
  const realElectron = {
    Menu: env.electron.Menu,
    dialog: env.electron.dialog,
    Tray: env.electron.Tray,
    ipcMain: { handle() {} },
    session: {
      defaultSession: {
        registerPreloadScript() {},
        protocol: { handle() {} },
      },
    },
    app: {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    },
  };

  installMainHook(realElectron, nativeDict, {
    framePreloadPath: framePreloadFile,
    sidecarPayloadSource: '/* [NAWE-PRELOAD-ENGINE-BEGIN] */window.__naweSsh=1;/* [NAWE-PRELOAD-ENGINE-END] */',
  });

  const onSessionCreated = (appListeners.get('session-created') || [])[0];
  assert.ok(onSessionCreated);

  try {
    // 1) SSH 远程分区 (persist:ssh-<hostId> -> .../Partitions/ssh-<hostId>) 不得注册 session 级 preload
    const sshPreloadCalls = [];
    const sshProtoHandlers = new Map();
    const sshSession = {
      getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\ssh-abc123',
      registerPreloadScript(opts) {
        sshPreloadCalls.push(opts);
      },
      protocol: {
        handle(scheme, fn) {
          sshProtoHandlers.set(scheme, fn);
        },
      },
    };
    onSessionCreated(sshSession);
    assert.equal(sshPreloadCalls.length, 0);

    sshSession.protocol.handle('plugin', async () => {
      return new Response('window.sidecar = {};', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      });
    });
    const sshRes = await sshProtoHandlers.get('plugin')({ url: 'plugin://swarm-board/preload.js' });
    assert.match(await sshRes.text(), /window\.__naweSsh=1;/);

    // 2) 非 SSH 持久分区照常注册 frame preload 并包装 plugin:// 协议
    const normalPreloadCalls = [];
    const normalSession = {
      getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\custom-panel',
      registerPreloadScript(opts) {
        normalPreloadCalls.push(opts);
      },
      protocol: { handle() {} },
    };
    onSessionCreated(normalSession);
    assert.equal(normalPreloadCalls.length, 1);
    assert.equal(normalPreloadCalls[0].type, 'frame');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Antigravity 2.37.0 native SSH, device chooser, and WSL dialogs translate cleanly while preserving button counts', async () => {
  const env = createMockElectron();
  installMainHook(env.electron, nativeDict);

  // 1) Stop SSH server
  await env.electron.dialog.showMessageBox(
    {},
    {
      type: 'warning',
      buttons: ['Stop Server', 'Cancel'],
      title: 'Stop SSH server',
      message: 'Stop the Antigravity server on prod-box?',
      detail: 'Agents running on this host will stop and its window will close. The server starts again the next time you connect.',
    }
  );
  assert.equal(env.dialogCalls[0].opts.title, '停止 SSH 服务器');
  assert.equal(env.dialogCalls[0].opts.message, '要停止 prod-box 上的 Antigravity 服务器吗？');
  assert.match(env.dialogCalls[0].opts.detail, /此主机上正在运行的智能体将停止/);
  assert.deepEqual(env.dialogCalls[0].opts.buttons, ['停止服务器', '取消']);

  // 2) Restart SSH server
  await env.electron.dialog.showMessageBox(
    {},
    {
      type: 'question',
      buttons: ['Restart', 'Later'],
      title: 'Restart SSH server',
      message: 'dev-host is running server 2.36.0; this app is 2.37.0. Restart the server now?',
      detail: 'Any agent, task or terminal still running on it stops. The server starts again with this app\'s version.',
    }
  );
  assert.equal(env.dialogCalls[1].opts.title, '重启 SSH 服务器');
  assert.equal(env.dialogCalls[1].opts.message, 'dev-host 正在运行服务器 2.36.0，而当前客户端版本为 2.37.0。立即重启服务器？');
  assert.match(env.dialogCalls[1].opts.detail, /智能体、任务或终端/);
  assert.deepEqual(env.dialogCalls[1].opts.buttons, ['重启', '稍后']);

  // 3) Microphone access
  await env.electron.dialog.showMessageBox(
    {},
    {
      type: 'question',
      buttons: ['Allow', "Don't Allow"],
      title: 'Microphone access',
      message: 'Allow remote-dev to use your microphone?',
      detail:
        "The page in this window comes from remote-dev. If you allow it, that host can use this computer's microphone for voice whenever one of its windows is open. Antigravity asks again after you quit it.",
    }
  );
  assert.equal(env.dialogCalls[2].opts.title, '麦克风访问权限');
  assert.equal(env.dialogCalls[2].opts.message, '允许 remote-dev 使用你的麦克风吗？');
  assert.match(env.dialogCalls[2].opts.detail, /本机麦克风进行语音输入/);
  assert.deepEqual(env.dialogCalls[2].opts.buttons, ['允许', '不允许']);

  // 4) Connect a device & WSL Windows filesystem warning
  await env.electron.dialog.showMessageBox(
    {},
    {
      title: 'Connect a device',
      message: 'https://example.com wants to connect to a USB device',
      buttons: ['USB Serial (1234:5678)', 'Cancel'],
    }
  );
  assert.equal(env.dialogCalls[3].opts.title, '连接设备');
  assert.equal(env.dialogCalls[3].opts.message, 'https://example.com 请求连接设备（USB device）');
  assert.deepEqual(env.dialogCalls[3].opts.buttons, ['USB Serial (1234:5678)', '取消']);

  await env.electron.dialog.showMessageBox({
    message: 'Folder is on the Windows filesystem',
    buttons: ['Continue', 'Cancel'],
  });
  assert.equal(env.dialogCalls[4].opts.message, '文件夹位于 Windows 文件系统中');
  assert.deepEqual(env.dialogCalls[4].opts.buttons, ['继续', '取消']);
});

test('startPendingSwapWatcher prefers windowless wscript.exe with swapVbsPath on win32 when confirmed', async () => {
  if (process.platform !== 'win32') return;
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const childProcess = require('node:child_process');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-vbs-watcher-'));
  const origSpawn = childProcess.spawn;
  const spawnCalls = [];
  childProcess.spawn = function mockSpawn(cmd, args, opts) {
    spawnCalls.push({ cmd, args, opts });
    return { unref() {} };
  };

  try {
    const stagedFile = path.join(tmpDir, 'app.asar.staged');
    const swapScriptPath = path.join(tmpDir, 'apply-nawe-swap.cmd');
    const swapVbsPath = path.join(tmpDir, 'apply-nawe-swap.vbs');
    const pendingSwapPath = path.join(tmpDir, 'pending-swap.json');
    fs.writeFileSync(stagedFile, 'mock-asar', 'utf8');
    fs.writeFileSync(swapScriptPath, '@echo off\r\n', 'utf8');
    fs.writeFileSync(swapVbsPath, 'Option Explicit\r\n', 'utf8');
    fs.writeFileSync(
      pendingSwapPath,
      JSON.stringify({
        id: 'swap-vbs-1',
        mode: 'prompt',
        patchVersion: '2.1.0',
        actionLabel: '汉化补丁替换',
        stagedFile,
        swapScriptPath,
        swapVbsPath,
        createdAt: new Date().toISOString(),
      }),
      'utf8'
    );

    const env = createMockElectron();
    env.electron.app = {
      whenReady: () => Promise.resolve(),
      exit() {},
    };
    const hookRes = installMainHook(env.electron, nativeDict, {
      pendingSwapPath,
      pollIntervalMs: 60000,
    });
    await hookRes.swapWatcher.checkOnce();
    hookRes.swapWatcher.stop();

    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].cmd, 'wscript.exe');
    assert.deepEqual(spawnCalls[0].args, ['//B', '//NoLogo', swapVbsPath]);
    assert.equal(spawnCalls[0].opts.windowsHide, true);
  } finally {
    childProcess.spawn = origSpawn;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Antigravity 2.38.0 Notification proxy, showErrorBox, Computer Use tray, Passkey/Connection dialogs, and MCP App session isolation work cleanly', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  // 1) 通过 createElectronProxy 测试冻结 Electron 模块下的 Notification、showErrorBox 与 Tray 菜单
  const notifConstructed = [];
  const errorBoxCalls = [];
  class MockNotification {
    constructor(opts) {
      this.opts = opts;
      notifConstructed.push(opts);
    }
    static isSupported() {
      return true;
    }
    show() {}
  }

  const baseEnv = createMockElectron();
  const realElectron = {
    Menu: baseEnv.electron.Menu,
    Tray: baseEnv.electron.Tray,
    ipcMain: { handle() {} },
    dialog: {
      ...baseEnv.electron.dialog,
      showErrorBox(title, content) {
        errorBoxCalls.push({ title, content });
      },
    },
    Notification: MockNotification,
  };
  Object.freeze(realElectron);

  const proxyElectron = createElectronProxy(realElectron, nativeDict, { noCache: true });

  // Notification 静态方法与 instanceof 保留，且 title/body 被汉化
  assert.equal(proxyElectron.Notification.isSupported(), true);
  const notif = new proxyElectron.Notification({
    title: 'An agent needs your confirmation',
    body: 'Worker 1 — Chrome',
  });
  assert.equal(notif instanceof MockNotification, true);
  assert.equal(notifConstructed[0].title, '有智能体需要你的确认');
  assert.equal(notifConstructed[0].body, 'Worker 1 — Chrome');

  const permNotif = new proxyElectron.Notification({
    title: 'An agent needs your permission',
    body: 'Agent',
  });
  assert.equal(permNotif instanceof MockNotification, true);
  assert.equal(notifConstructed[1].title, '有智能体需要你的授权');

  // showErrorBox 翻译
  proxyElectron.dialog.showErrorBox('Binary not found', 'Missing language_server.exe');
  proxyElectron.dialog.showErrorBox('Cannot open folder', 'Path invalid');
  assert.equal(errorBoxCalls[0].title, '未找到可执行文件');
  assert.equal(errorBoxCalls[0].content, 'Missing language_server.exe');
  assert.equal(errorBoxCalls[1].title, '无法打开文件夹');

  // Computer Use 托盘菜单（静态 + 动态行 + && 助记符）
  const tray = new proxyElectron.Tray('icon.png');
  const trayMenu = proxyElectron.Menu.buildFromTemplate([
    { id: 'computer-stop-all', label: 'Stop all agents' },
    { type: 'separator' },
    { label: 'Worker 1 — Chrome · Needs confirmation', enabled: false },
    { label: 'Review in Hub' },
    { label: 'Deny && Stop' },
    { label: 'Agent · Working', enabled: false },
  ]);
  tray.setContextMenu(trayMenu);
  const renderedTray = baseEnv.trayMenus[baseEnv.trayMenus.length - 1];
  assert.equal(renderedTray.items[0].label, '停止所有智能体');
  assert.equal(renderedTray.items[2].label, 'Worker 1 — Chrome · 需要确认');
  assert.equal(renderedTray.items[3].label, '在主窗口中查看');
  assert.equal(renderedTray.items[4].label, '拒绝并停止');
  assert.equal(renderedTray.items[5].label, 'Agent · 运行中');

  // Passkey、WSL 新版提示与多行 Connection info 弹窗
  await proxyElectron.dialog.showMessageBox(
    {},
    {
      title: 'Choose a Passkey',
      message: 'Sign in to github.com',
      detail: 'Select a passkey account to continue:',
      buttons: ['alice@example.com', 'Cancel'],
    }
  );
  assert.equal(baseEnv.dialogCalls[0].opts.title, '选择通行密钥');
  assert.equal(baseEnv.dialogCalls[0].opts.message, '登录到 github.com');
  assert.equal(baseEnv.dialogCalls[0].opts.detail, '选择一个通行密钥账号以继续：');
  assert.deepEqual(baseEnv.dialogCalls[0].opts.buttons, ['alice@example.com', '取消']);

  await proxyElectron.dialog.showMessageBox({
    title: 'WSL distro not found',
    message: 'The WSL distro "Ubuntu-24.04" is no longer installed.',
    detail: 'Antigravity opened on Windows instead.',
  });
  assert.equal(baseEnv.dialogCalls[1].opts.title, '未找到指定的 WSL 发行版');
  assert.equal(baseEnv.dialogCalls[1].opts.message, 'WSL 发行版 "Ubuntu-24.04" 已不再安装。');
  assert.equal(baseEnv.dialogCalls[1].opts.detail, 'Antigravity 已改为在 Windows 本地模式打开。');

  await proxyElectron.dialog.showMessageBox(
    {},
    {
      title: 'Connection info',
      message: 'https://example.com',
      detail: [
        'Connection is secure',
        'Your information (for example, passwords or credit card numbers) is private when it is sent to this site.',
        '',
        'Certificate is valid',
        'Issued to: example.com',
        'Issued by: Example CA',
        'Valid from: 2026-01-01',
        'Valid until: 2027-01-01',
        'Protocol: TLS 1.3',
      ].join('\n'),
      buttons: ['OK'],
    }
  );
  const connDetailLines = baseEnv.dialogCalls[2].opts.detail.split('\n');
  assert.equal(connDetailLines[0], '连接安全');
  assert.match(connDetailLines[1], /发送到此网站时会受到隐私保护/);
  assert.equal(connDetailLines[3], '证书有效');
  assert.equal(connDetailLines[4], '颁发给：example.com');
  assert.equal(connDetailLines[5], '颁发者：Example CA');
  assert.equal(connDetailLines[6], '生效日期：2026-01-01');
  assert.equal(connDetailLines[7], '失效日期：2027-01-01');
  assert.equal(connDetailLines[8], '协议：TLS 1.3');
  assert.deepEqual(baseEnv.dialogCalls[2].opts.buttons, ['确定']);

  // 2) session-created 必须跳过 MCP App 独立持久分区 (Partitions/agy-mcp-app-*)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-mcp-session-'));
  const framePreloadFile = path.join(tmpDir, 'nawe-frame-preload.js');
  fs.writeFileSync(framePreloadFile, '// frame preload', 'utf8');
  const appListeners = new Map();
  const nonFrozenEnv = createMockElectron();
  const hookElectron = {
    Menu: nonFrozenEnv.electron.Menu,
    dialog: nonFrozenEnv.electron.dialog,
    Tray: nonFrozenEnv.electron.Tray,
    Notification: MockNotification,
    ipcMain: { handle() {} },
    session: {
      defaultSession: {
        registerPreloadScript() {},
        protocol: { handle() {} },
      },
    },
    app: {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    },
  };
  installMainHook(hookElectron, nativeDict, { framePreloadPath: framePreloadFile });
  const onSessionCreated = (appListeners.get('session-created') || [])[0];
  assert.ok(onSessionCreated);

  try {
    const mcpPreloadCalls = [];
    let mcpProtoWrapped = false;
    const mcpSession = {
      getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\agy-mcp-app-0123456789abcdef',
      registerPreloadScript(opts) {
        mcpPreloadCalls.push(opts);
      },
      protocol: {
        handle() {
          mcpProtoWrapped = true;
        },
      },
    };
    onSessionCreated(mcpSession);
    assert.equal(mcpPreloadCalls.length, 0);
    assert.equal(mcpProtoWrapped, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Antigravity 2.40.0: hub-browser-* partition isolation, Stop all desktop agents tray label, and new SSH/workspace dialogs', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { isHubBrowserSession } = require('../src/main-hook');

  // 1) isHubBrowserSession 识别 hub-browser-* / agy-browser-stream-* / agy-script-jail-*
  assert.equal(
    isHubBrowserSession({ getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\hub-browser-tab1' }),
    true
  );
  assert.equal(
    isHubBrowserSession({ getStoragePath: () => '/home/demo/.config/Antigravity/Partitions/agy-browser-stream-abc' }),
    true
  );
  assert.equal(
    isHubBrowserSession({ getStoragePath: () => '/home/demo/.config/Antigravity/Partitions/agy-script-jail-xyz' }),
    true
  );
  assert.equal(
    isHubBrowserSession({ getStoragePath: () => '/home/demo/.config/Antigravity/Partitions/default' }),
    false
  );

  // 2) session-created 跳过 hub-browser-* 零注册
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-hub-browser-'));
  const framePreloadFile = path.join(tmpDir, 'nawe-frame-preload.js');
  fs.writeFileSync(framePreloadFile, '// frame preload', 'utf8');
  const appListeners = new Map();
  const env = createMockElectron();
  const hookElectron = {
    Menu: env.electron.Menu,
    dialog: env.electron.dialog,
    Tray: env.electron.Tray,
    ipcMain: { handle() {} },
    session: {
      defaultSession: { registerPreloadScript() {}, protocol: { handle() {} } },
    },
    app: {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!appListeners.has(ev)) appListeners.set(ev, []);
        appListeners.get(ev).push(fn);
      },
    },
  };
  installMainHook(hookElectron, nativeDict, { framePreloadPath: framePreloadFile });
  const onSessionCreated = (appListeners.get('session-created') || [])[0];
  assert.ok(onSessionCreated);
  try {
    const preloadCalls = [];
    let protoWrapped = false;
    onSessionCreated({
      getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\hub-browser-123',
      registerPreloadScript(opts) { preloadCalls.push(opts); },
      protocol: { handle() { protoWrapped = true; } },
    });
    assert.equal(preloadCalls.length, 0);
    assert.equal(protoWrapped, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) Stop all desktop agents 与新增原生弹窗文案
  const tr = createNativeTranslator(nativeDict);
  assert.equal(tr.translateMenuLabel('Stop all desktop agents'), '停止所有桌面智能体');
  assert.equal(tr.translateDialogText('Open workspace'), '打开工作区');
  assert.equal(tr.translateDialogText('Open workspaces'), '打开多个工作区');
  assert.equal(tr.translateDialogText('Select Download Folder'), '选择下载文件夹');
  assert.equal(tr.translateDialogText('Finish this sign-in on prod-box?'), '要在 prod-box 上完成此次登录吗？');
  assert.equal(
    tr.translateDialogText('Error code: ECONNREFUSED\nLogs: C:\\Users\\demo\\main.log'),
    '错误代码：ECONNREFUSED\n日志：C:\\Users\\demo\\main.log'
  );
});




