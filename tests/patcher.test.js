'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const asar = require('../tools/asar-lite');
const patcher = require('../tools/patcher');

function createMockAntigravity(extraFiles = {}, version = '2.33.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-patcher-test-'));
  const resources = path.join(root, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(root, 'version'), '44.9.1', 'utf8');
  fs.writeFileSync(path.join(root, 'Antigravity.exe'), 'mock-exe', 'utf8');

  const asarPath = path.join(resources, 'app.asar');
  asar.createAsarFromMap(
    {
      'package.json': JSON.stringify({ name: 'antigravity', version }),
      'dist/main.js': 'const { app } = require("electron");\nconsole.log("main");',
      'dist/preload.js': 'console.log("preload");',
      'dist/menu.js': 'exports.setupApplicationMenu = () => {};',
      'dist/tray.js': 'exports.createTray = () => {};',
      ...extraFiles,
    },
    asarPath
  );

  return {
    root,
    asarPath,
    install: patcher.detectAntigravityInstall(root),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('Full lifecycle: clean backup -> patch -> idempotent re-patch -> lossless restore', () => {
  const mock = createMockAntigravity();
  try {
    const origHash = asar.sha256File(mock.asarPath);
    const noRunning = () => false;

    // 1. 首次打补丁
    const r1 = patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': 'console.log("preload");\n/* [NAWE-PRELOAD-ENGINE-BEGIN] */\n// nawe v1\n/* [NAWE-PRELOAD-ENGINE-END] */\n' },
      { patchVersion: '0.1.0', isProcessRunning: noRunning }
    );
    assert.equal(r1.ok, true);
    assert.equal(r1.mode, 'immediate');
    assert.equal(r1.backupCreated, true);
    assert.equal(r1.originalHash, origHash);
    assert.notEqual(asar.sha256File(mock.asarPath), origHash);
    assert.equal(patcher.inspectAsarState(mock.asarPath).state, 'patched-by-nawe');

    // 2. 重复运行补丁：绝不覆盖原版备份，始终基于干净原版重建
    const r2 = patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': 'console.log("preload");\n/* [NAWE-PRELOAD-ENGINE-BEGIN] */\n// nawe v2\n/* [NAWE-PRELOAD-ENGINE-END] */\n' },
      { patchVersion: '0.2.0', isProcessRunning: noRunning }
    );
    assert.equal(r2.backupCreated, false);
    assert.equal(r2.originalHash, origHash);
    const preloadAfterV2 = asar.readFileText(mock.asarPath, 'dist/preload.js');
    assert.ok(preloadAfterV2.includes('// nawe v2'));
    assert.ok(!preloadAfterV2.includes('// nawe v1'), '重复打补丁不应叠加旧补丁');

    // 3. 一键无损还原：字节级精确恢复到官方原版 SHA-256
    const rr = patcher.restoreOriginal(mock.install, { isProcessRunning: noRunning });
    assert.equal(rr.ok, true);
    assert.equal(rr.mode, 'immediate');
    assert.equal(asar.sha256File(mock.asarPath), origHash);
    assert.equal(patcher.inspectAsarState(mock.asarPath).state, 'clean-official');

    // 4. 再次还原应为无操作 no-op
    const rr2 = patcher.restoreOriginal(mock.install, { isProcessRunning: noRunning });
    assert.equal(rr2.alreadyOriginal, true);
  } finally {
    mock.cleanup();
  }
});

test('Official auto-update detection archives new clean version without destroying older backup', () => {
  const mock = createMockAntigravity();
  try {
    const noRunning = () => false;
    const v1Hash = asar.sha256File(mock.asarPath);

    patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': 'console.log("preload");\n// patched' },
      { isProcessRunning: noRunning }
    );

    // 模拟官方自动更新覆盖为新版干净英文 app.asar
    asar.createAsarFromMap(
      {
        'package.json': JSON.stringify({ name: 'antigravity', version: '2.34.0' }),
        'dist/main.js': 'console.log("new official v2.34.0");',
        'dist/preload.js': 'console.log("new preload");',
        'dist/menu.js': 'exports.setupApplicationMenu = () => {};',
        'dist/tray.js': 'exports.createTray = () => {};',
      },
      mock.asarPath
    );
    const v2Hash = asar.sha256File(mock.asarPath);
    assert.notEqual(v2Hash, v1Hash);

    const refreshedInstall = patcher.detectAntigravityInstall(mock.root);
    const r = patcher.applyPatch(
      refreshedInstall,
      { 'dist/preload.js': 'console.log("new preload");\n// nawe on 2.34' },
      { isProcessRunning: noRunning }
    );
    assert.equal(r.backupCreated, true);
    assert.equal(r.originalHash, v2Hash);

    // 验证两份官方原版备份均被保留且互不覆盖
    const bakFiles = fs.readdirSync(refreshedInstall.backupDir).filter((f) => f.endsWith('.orig.bak'));
    assert.equal(bakFiles.length, 2);
  } finally {
    mock.cleanup();
  }
});

test('Third-party modified app.asar defaults to compatible .base.bak overlay, while strictClean still refuses', () => {
  const mock = createMockAntigravity({
    'dist/preload.js': 'const DOM_TRANSLATOR_INJECTION = "局部汉化";\nconsole.log("other-plugin");',
  });
  try {
    const state = patcher.inspectAsarState(mock.asarPath);
    assert.equal(state.state, 'modified-by-other');
    assert.throws(
      () => patcher.ensureCleanBackup(mock.install, { strictClean: true }),
      /已被其他第三方工具修改/
    );

    const backupInfo = patcher.ensureCleanBackup(mock.install);
    assert.equal(backupInfo.coexistingWithOther, true);
    assert.ok(backupInfo.sourceAsarPath.endsWith('.base.bak'));
    assert.equal(backupInfo.manifest.cleanOriginal, false);

    const noRunning = () => false;
    const res = patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': asar.readFileText(mock.asarPath, 'dist/preload.js') + '\n/* [NAWE-PRELOAD-ENGINE-BEGIN] */\n// nawe\n/* [NAWE-PRELOAD-ENGINE-END] */\n' },
      { patchVersion: '2.0.0', isProcessRunning: noRunning, backupInfo }
    );
    assert.equal(res.ok, true);
    assert.equal(res.coexistingWithOther, true);
    assert.equal(patcher.inspectAsarState(mock.asarPath).state, 'patched-by-nawe');
  } finally {
    mock.cleanup();
  }
});

test('Post-patch third-party app.asar modifications survive upgrade and surgical restore, while --factory resets to clean original', () => {
  const mock = createMockAntigravity();
  const builder = require('../tools/build-payload');
  try {
    const noRunning = () => false;
    const cleanOrigHash = asar.sha256File(mock.asarPath);

    // 1. 在纯净客户端上安装本工具 v2.0.0
    const mods1 = builder.buildModifications(mock.asarPath, { version: '2.0.0' });
    const r1 = patcher.applyPatch(mock.install, mods1, {
      patchVersion: '2.0.0',
      isProcessRunning: noRunning,
    });
    assert.equal(r1.ok, true);

    // 2. 模拟用户在汉化后又安装了第三方功能插件（增量修改了 main.js / preload.js 并新增插件文件）
    const curMain = asar.readFileText(mock.asarPath, 'dist/main.js');
    const curPreload = asar.readFileText(mock.asarPath, 'dist/preload.js');
    asar.patchAsar(mock.asarPath, mock.asarPath + '.3p', {
      'dist/main.js': curMain + '\n// third-party-main-addon\n',
      'dist/preload.js': curPreload + '\n// third-party-preload-addon\n',
      'dist/third-party-addon.js': 'exports.addon = true;',
    });
    fs.renameSync(mock.asarPath + '.3p', mock.asarPath);

    // 3. 升级重装本汉化 -> 应走手术刀剥离再重注，完整保留第三方插件
    const backupUpgrade = patcher.ensureCleanBackup(mock.install);
    assert.equal(backupUpgrade.surgicalUpgrade, true);
    assert.equal(backupUpgrade.coexistingWithOther, true);
    const mods2 = builder.buildModifications(backupUpgrade.sourceAsarPath, { version: '2.0.1' });
    const r2 = patcher.applyPatch(mock.install, mods2, {
      patchVersion: '2.0.1',
      isProcessRunning: noRunning,
      backupInfo: backupUpgrade,
    });
    assert.equal(r2.surgicalUpgrade, true);
    assert.ok(asar.readFileText(mock.asarPath, 'dist/third-party-addon.js'));
    assert.ok(asar.readFileText(mock.asarPath, 'dist/main.js').includes('// third-party-main-addon'));
    assert.ok(asar.readFileText(mock.asarPath, 'dist/preload.js').includes('// third-party-preload-addon'));

    // 4. 默认 restore -> 还原回保留了第三方插件的兼容基底（或手术刀剥离），第三方插件完好保留
    const rrSurgical = patcher.restoreOriginal(mock.install, { isProcessRunning: noRunning });
    assert.equal(rrSurgical.ok, true);
    assert.equal(asar.readFileText(mock.asarPath, 'dist/nawe-main-hook.js'), null);
    assert.equal(asar.readFileText(mock.asarPath, '.nawe-meta.json'), null);
    assert.equal(asar.readFileText(mock.asarPath, 'dist/main.js').includes('NAWE-MAIN-HOOK-BEGIN'), false);
    assert.ok(asar.readFileText(mock.asarPath, 'dist/main.js').includes('// third-party-main-addon'));
    assert.ok(asar.readFileText(mock.asarPath, 'dist/third-party-addon.js'));

    // 5. --factory 强制整包恢复官方纯净原版
    const rrFactory = patcher.restoreOriginal(mock.install, {
      isProcessRunning: noRunning,
      factory: true,
    });
    assert.equal(rrFactory.ok, true);
    assert.equal(rrFactory.surgicalRestore, false);
    assert.equal(asar.sha256File(mock.asarPath), cleanOrigHash);
  } finally {
    mock.cleanup();
  }
});

test('Running/locked client triggers two-stage safe staging without mutating live app.asar', () => {
  const mock = createMockAntigravity();
  try {
    const origHash = asar.sha256File(mock.asarPath);
    const r = patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': 'console.log("staged");' },
      { simulateLocked: true, launchSwapOnLock: false }
    );
    assert.equal(r.ok, true);
    assert.equal(r.applied, false);
    assert.equal(r.mode, 'staged-pending-restart');
    // 正在运行的 app.asar 毫发无损
    assert.equal(asar.sha256File(mock.asarPath), origHash);
    // staged 包已完整通过 SHA-256 校验
    assert.equal(fs.existsSync(r.stagedFile), true);
    assert.equal(asar.verifyAsar(r.stagedFile, { checkIntegrity: true }).ok, true);
    if (process.platform === 'win32') {
      assert.equal(fs.existsSync(r.swapScriptPath), true);
      assert.equal(fs.existsSync(r.swapPs1Path), true);
      assert.equal(fs.existsSync(r.swapVbsPath), true);

      const cmdScript = fs.readFileSync(r.swapScriptPath, 'utf8');
      assert.ok(cmdScript.includes('--prompt'), '.cmd 入口应支持 --prompt 确认框模式');
      assert.equal(cmdScript.includes('timeout /t'), false, '.cmd 入口严禁再使用会在 stdio:ignore 下报错闪退的 timeout /t');
      assert.equal(cmdScript.includes('tasklist'), false, '.cmd 入口应委托给单进程 PowerShell，不应调用 tasklist');
      assert.equal(cmdScript.includes('pause'), false, '.cmd 入口绝不允许阻塞在 pause');
      assert.ok(cmdScript.includes('\r\n'), '.cmd 脚本必须使用 Windows CRLF 换行');
      assert.equal(/[^\x00-\x7f]/.test(cmdScript), false, '.cmd 入口必须保持纯 ASCII 以防 cmd.exe 乱码');

      const vbsScript = fs.readFileSync(r.swapVbsPath, 'utf8');
      assert.ok(vbsScript.includes('WScript.Shell') && vbsScript.includes('sh.Run cmd, 0, False'), '.vbs 应以窗口样式 0 隐藏启动 PowerShell');
      assert.ok(vbsScript.includes('\r\n'), '.vbs 脚本必须使用 Windows CRLF 换行');
      assert.equal(/[^\x00-\x7f]/.test(vbsScript), false, '.vbs 脚本必须保持纯 ASCII');

      const ps1Buf = fs.readFileSync(r.swapPs1Path);
      assert.equal(ps1Buf[0], 0xef);
      assert.equal(ps1Buf[1], 0xbb);
      assert.equal(ps1Buf[2], 0xbf);
      const ps1Script = ps1Buf.toString('utf8');
      assert.ok(ps1Script.includes('Stop-Process'), '.ps1 脚本应关闭残留 Antigravity 进程');
      assert.equal(ps1Script.includes('/T /IM'), false, '.ps1 脚本禁止使用 /T /IM 树杀');
      assert.ok(ps1Script.includes('Start-Sleep'), '.ps1 脚本应使用纯内存 Start-Sleep 等锁');
      assert.ok(ps1Script.includes('Move-Item'), '.ps1 脚本应执行原子替换');
      assert.ok(ps1Script.includes('Start-Process'), '.ps1 脚本应重启 Antigravity');
      assert.ok(ps1Script.includes('\r\n'), '.ps1 脚本必须使用 Windows CRLF 换行');
    }

    // swapLaunchMode: 'prompt' 在旧版/未注入环境下应写出 pending-swap.json 供批处理一步接力
    const promptRes = patcher.applyPendingStaged(mock.install, {
      simulateLocked: true,
      swapLaunchMode: 'prompt',
    });
    assert.equal(promptRes.applied, false);
    assert.equal(promptRes.deliveryMethod, 'bat-one-step');
    assert.equal(fs.existsSync(promptRes.pendingSwapPath), true);

    // hasInAppSwapWatcher 版本判断：1.0.4 为 false，1.0.5 为 true
    const v104Asar = path.join(mock.root, 'v104.asar');
    asar.createAsarFromMap({
      'dist/preload.js': '/* [NAWE-PRELOAD-ENGINE-BEGIN] */',
      '.nawe-meta.json': JSON.stringify({ project: 'not-a-word-of-english', patchVersion: '1.0.4' }),
    }, v104Asar);
    const v105Asar = path.join(mock.root, 'v105.asar');
    asar.createAsarFromMap({
      'dist/preload.js': '/* [NAWE-PRELOAD-ENGINE-BEGIN] */',
      '.nawe-meta.json': JSON.stringify({ project: 'not-a-word-of-english', patchVersion: '1.0.5' }),
    }, v105Asar);
    assert.equal(patcher.hasInAppSwapWatcher(v104Asar), false);
    assert.equal(patcher.hasInAppSwapWatcher(v105Asar), true);

    // applyPendingStaged 在仍处于模拟锁定时返回 pending 状态；解锁后立即完成原子替换
    const pendingRes = patcher.applyPendingStaged(mock.install, {
      simulateLocked: true,
      swapLaunchMode: 'none',
    });
    assert.equal(pendingRes.applied, false);
    assert.equal(pendingRes.mode, 'staged-pending-restart');

    const appliedRes = patcher.applyPendingStaged(mock.install, {
      isProcessRunning: () => false,
    });
    assert.equal(appliedRes.applied, true);
    assert.equal(appliedRes.mode, 'immediate');
    assert.ok(asar.readFileText(mock.asarPath, 'dist/preload.js').includes('staged'));
  } finally {
    mock.cleanup();
  }
});

test('Corrupted backup aborts restore and protects live app.asar', () => {
  const mock = createMockAntigravity();
  try {
    const noRunning = () => false;
    const r = patcher.applyPatch(
      mock.install,
      { 'dist/preload.js': 'console.log("patched");' },
      { isProcessRunning: noRunning }
    );
    const patchedHash = asar.sha256File(mock.asarPath);

    // 破坏原版备份文件
    fs.appendFileSync(r.backupFile, 'corrupted');

    assert.throws(
      () => patcher.restoreOriginal(mock.install, { isProcessRunning: noRunning }),
      /SHA-256 校验未通过/
    );
    assert.equal(asar.sha256File(mock.asarPath), patchedHash);
  } finally {
    mock.cleanup();
  }
});
