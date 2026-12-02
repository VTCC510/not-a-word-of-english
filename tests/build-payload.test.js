'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const asar = require('../tools/asar-lite');
const patcher = require('../tools/patcher');
const builder = require('../tools/build-payload');

test('All modular dictionaries pass strict security and regex audit', () => {
  const audit = builder.runFullAudit();
  assert.equal(audit.ok, true);
  assert.ok(audit.counts.nativeMenuLabels > 40);
  assert.ok(audit.counts.uiStaticExact > 500);
  assert.ok(audit.counts.uiPatterns >= 50);
});

test('Generated main-hook and self-contained preload payloads parse cleanly without require() in preload', () => {
  const dicts = builder.loadAndValidateDictionaries();
  const mainHookSrc = builder.buildMainHookModuleSource(dicts);
  const preloadSrc = builder.buildPreloadInjectionSource(dicts, { version: '2.0.0' });
  const framePreloadSrc = builder.buildFramePreloadSource(preloadSrc);

  assert.doesNotThrow(() => new vm.Script(mainHookSrc, { filename: 'dist/nawe-main-hook.js' }));
  assert.doesNotThrow(() => new vm.Script(preloadSrc, { filename: 'dist/preload.js' }));
  assert.doesNotThrow(() => new vm.Script(framePreloadSrc, { filename: 'dist/nawe-frame-preload.js' }));
  assert.ok(!/\brequire\s*\(/.test(preloadSrc), 'Preload injection must not call require()');
  assert.ok(!/\brequire\s*\(/.test(framePreloadSrc), 'Frame preload must not call require()');
  const frameGuardOnly = framePreloadSrc.slice(0, framePreloadSrc.indexOf('/* [NAWE-PRELOAD-ENGINE-BEGIN] */'));
  assert.match(frameGuardOnly, /window\.top !== window/);
  assert.match(frameGuardOnly, /proto === "plugin:"/);
  assert.equal(frameGuardOnly.includes('127.0.0.1'), false, 'Frame preload guard must not allow arbitrary localhost ports');
  assert.match(mainHookSrc, /installModuleLoadHook/);

  const rawPreload = 'showContextMenu: (items) => electron_1.ipcRenderer.invoke(\'window:show-context-menu\', items),';
  const patchedPreload = builder.patchPreloadJsSource(rawPreload, '\n// payload\n');
  assert.match(patchedPreload, /__naweTranslateContextMenuItems\(items\)/);
  assert.doesNotThrow(() => new vm.Script('const e = { showContextMenu: (items) => Promise.resolve(items) };'));

  // 可逆剥离测试（含后装插件在末尾追加代码时的保留）
  const rawMain = '"use strict";\nconst electron = require("electron");\n';
  const patchedMain = builder.patchMainJsSource(rawMain) + '// third-party-main\n';
  assert.equal(builder.stripMainJsSource(patchedMain), rawMain + '// third-party-main\n');

  const payload = '\n/* [NAWE-PRELOAD-ENGINE-BEGIN] */\nwindow.__nawe = 1;\n/* [NAWE-PRELOAD-ENGINE-END] */\n';
  const patchedPreloadWithOther = builder.patchPreloadJsSource(rawPreload, payload) + '// third-party-preload\n';
  assert.equal(builder.stripPreloadJsSource(patchedPreloadWithOther), rawPreload + '\n// third-party-preload\n');

  assert.throws(
    () => builder.stripPreloadJsSource('/* [NAWE-PRELOAD-ENGINE-BEGIN] */ broken'),
    /边界标记不完整/
  );
});

test('End-to-end buildModifications + patcher dry-run packs and verifies cleanly on mock Antigravity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-e2e-build-'));
  try {
    const resources = path.join(root, 'resources');
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(root, 'version'), '44.9.1', 'utf8');
    const asarPath = path.join(resources, 'app.asar');

    asar.createAsarFromMap(
      {
        'package.json': JSON.stringify({ name: 'antigravity', version: '2.33.0' }),
        'dist/main.js': '"use strict";\nconst electron = require("electron");\n',
        'dist/preload.js': '"use strict";\n// original preload\n',
        'dist/ideInstall/wizardPreload.js': '"use strict";\n// original wizard preload\n',
      },
      asarPath
    );

    const install = patcher.detectAntigravityInstall(root);
    const origHash = asar.sha256File(asarPath);
    const backup = patcher.ensureCleanBackup(install);
    const mods = builder.buildModifications(backup.sourceAsarPath, { version: '1.0.0' });

    const res = patcher.applyPatch(install, mods, { patchVersion: '1.0.0', dryRun: true });
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(asar.sha256File(asarPath), origHash, 'dry-run must never modify live app.asar');
    assert.equal(asar.verifyAsar(res.stagedFile, { checkIntegrity: true }).ok, true);
    assert.ok(asar.readFileText(res.stagedFile, 'dist/nawe-main-hook.js'));
    assert.match(asar.readFileText(res.stagedFile, 'dist/main.js'), /NAWE-MAIN-HOOK-BEGIN/);
    assert.match(asar.readFileText(res.stagedFile, 'dist/preload.js'), /NAWE-PRELOAD-ENGINE-BEGIN/);
    const framePreload = asar.readFileText(res.stagedFile, 'dist/nawe-frame-preload.js');
    assert.match(framePreload, /NAWE-FRAME-PRELOAD-BEGIN/);
    assert.match(framePreload, /NAWE-PRELOAD-ENGINE-BEGIN/);
    assert.match(
      asar.readFileText(res.stagedFile, 'dist/ideInstall/wizardPreload.js'),
      /NAWE-PRELOAD-ENGINE-BEGIN/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildFramePreloadSource allows plugin:, guards 127.0.0.1 sidecar with positive markers, excludes localhost:3000 dev servers, and uses zero require()', () => {
  const vm = require('node:vm');
  const { buildFramePreloadSource } = require('../tools/build-payload');
  const frameSrc = buildFramePreloadSource('globalThis.__naweRanCount = (globalThis.__naweRanCount || 0) + 1;');
  assert.equal(/\brequire\s*\(/.test(frameSrc), false);

  // 1) plugin:// 子帧立即执行
  const pluginCtx = {
    window: {
      top: { isTop: true },
      location: { protocol: 'plugin:', hostname: 'swarm-board' },
    },
    globalThis: {},
  };
  vm.runInNewContext(frameSrc, pluginCtx);
  assert.equal(pluginCtx.globalThis.__naweRanCount, 1);

  // 2) 普通 localhost:3000 开发预览页面（无 sidecar 特征）严格跳过
  const devCtx = {
    window: {
      top: { isTop: true },
      location: { protocol: 'http:', hostname: 'localhost', port: '3000' },
      document: {
        readyState: 'complete',
        querySelector: () => null,
      },
    },
    globalThis: {},
  };
  vm.runInNewContext(frameSrc, devCtx);
  assert.equal(devCtx.globalThis.__naweRanCount, undefined);

  // 3) 带 window.sidecar 或 [data-testid^="swarm-"] 特征的 127.0.0.1 Sidecar 子帧正常激活
  const sidecarCtx = {
    window: {
      top: { isTop: true },
      sidecar: {},
      location: { protocol: 'http:', hostname: '127.0.0.1', port: '48999' },
      document: {
        readyState: 'complete',
        querySelector: () => null,
      },
    },
    globalThis: {},
  };
  vm.runInNewContext(frameSrc, sidecarCtx);
  assert.equal(sidecarCtx.globalThis.__naweRanCount, 1);
});

test('buildMainHookModuleSource exports boot() on module.exports and injects plugin:// /preload.js without duplicate listeners', async () => {
  const dicts = builder.loadAndValidateDictionaries();
  const mainSrc = builder.buildMainHookModuleSource(dicts);

  const EventEmitter = require('node:events');
  const appEmitter = new EventEmitter();
  let registeredPluginHandler = null;
  const mockRealElectron = {
    app: appEmitter,
    Menu: {
      buildFromTemplate: (tpl) => ({ items: tpl }),
      setApplicationMenu: () => {},
      getApplicationMenu: () => null,
    },
    ipcMain: { handle: () => {} },
    dialog: {
      showMessageBox: async () => ({ response: 0 }),
      showMessageBoxSync: () => 0,
    },
    protocol: {
      handle(scheme, handler) {
        if (scheme === 'plugin') registeredPluginHandler = handler;
      },
    },
  };

  const mockModule = {
    _load(request) {
      if (request === 'electron') return mockRealElectron;
      throw new Error('unexpected module: ' + request);
    },
  };
  const customRequire = (id) => {
    if (id === 'module') return mockModule;
    return require(id);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-boot-hook-'));
  try {
    const preloadSrc = builder.buildPreloadInjectionSource(dicts, { version: '2.0.0' });
    const framePreloadSrc = builder.buildFramePreloadSource(preloadSrc);
    fs.writeFileSync(path.join(tmpDir, 'preload.js'), preloadSrc, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'nawe-frame-preload.js'), framePreloadSrc, 'utf8');

    const compiledModule = { exports: {} };
    const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', mainSrc);
    fn(compiledModule.exports, customRequire, compiledModule, path.join(tmpDir, 'nawe-main-hook.js'), tmpDir);

    assert.equal(typeof compiledModule.exports.boot, 'function');
    const bootRes = compiledModule.exports.boot(mockRealElectron);
    assert.equal(bootRes.installed, true);
    assert.equal(appEmitter.listenerCount('web-contents-created'), 1);

    const proxiedElectron = mockModule._load('electron');
    assert.equal(appEmitter.listenerCount('web-contents-created'), 1);

    proxiedElectron.protocol.handle('plugin', async (req) => {
      assert.ok(req.url.endsWith('/preload.js'));
      return new Response('console.log("orig-preload");', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      });
    });

    assert.equal(typeof registeredPluginHandler, 'function');
    const res = await registeredPluginHandler({ url: 'plugin://swarm/preload.js' });
    const body = await res.text();
    assert.ok(body.includes('console.log("orig-preload");'));
    assert.ok(body.includes('__naweDomEngineController__'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
