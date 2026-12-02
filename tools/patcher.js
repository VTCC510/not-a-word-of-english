'use strict';

/**
 * tools/patcher.js
 * Antigravity 路径探测、SHA-256 防误覆盖备份、两段式热换包与一键无损还原核心控制器。
 *
 * 安全铁律：
 * 1. 独立备份目录：resources/.nawe-backups/，绝不与第三方工具备份混用。
 * 2. 原版备份不可覆写：按 SHA-256 指纹归档官方原版；重复运行补丁时始终以已校验的原版为基底，
 *    绝不把已汉化版误当成原版覆盖备份。
 * 3. 防污染检测：若检测到 app.asar 已被其他第三方汉化修改过，拒绝将其视为官方原版并给出清晰提示。
 * 4. 两段式原子换包：先在备份目录生成 app.asar.staged 并全量校验，再原子替换；
 *    若 Antigravity 正在运行导致文件被锁定，生成独立可审计的脱离换包脚本，等软件退出后自动替换重启。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const asar = require('./asar-lite');
const builder = require('./build-payload');

const BACKUP_DIR_NAME = '.nawe-backups';
const MANIFEST_NAME = 'manifest.json';
const META_ENTRY_PATH = '.nawe-meta.json';
const STAGED_ASAR_NAME = 'app.asar.staged';
const SWAP_SCRIPT_NAME = 'apply-nawe-swap.cmd';
const SWAP_PS1_NAME = 'apply-nawe-swap.ps1';
const SWAP_VBS_NAME = 'apply-nawe-swap.vbs';
const PENDING_SWAP_NAME = 'pending-swap.json';

const THIRD_PARTY_MARKERS = [
  'DOM_TRANSLATOR_INJECTION',
  'CORE_WORDS_UNION_REGEX',
  'data-ag-localization-skip',
];

/**
 * 解析并定位 Antigravity 安装目录与关键文件路径。
 */
function resolveInstallFromInput(inputPath) {
  if (!inputPath) return null;
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) return null;

  const stat = fs.statSync(resolved);
  // 1) 直接传入 app.asar
  if (stat.isFile() && path.basename(resolved).toLowerCase() === 'app.asar') {
    const resourcesDir = path.dirname(resolved);
    const installDir = path.dirname(resourcesDir);
    return buildInstallInfo(installDir, resourcesDir, resolved);
  }
  // 2) 传入 Antigravity.exe
  if (stat.isFile() && path.basename(resolved).toLowerCase().endsWith('.exe')) {
    const installDir = path.dirname(resolved);
    const asarPath = path.join(installDir, 'resources', 'app.asar');
    if (fs.existsSync(asarPath)) {
      return buildInstallInfo(installDir, path.join(installDir, 'resources'), asarPath);
    }
  }
  // 3) 传入安装根目录或 resources 目录或 macOS .app 目录
  if (stat.isDirectory()) {
    const candidates = [
      path.join(resolved, 'resources', 'app.asar'),
      path.join(resolved, 'app.asar'),
      path.join(resolved, 'Contents', 'Resources', 'app.asar'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const resourcesDir = path.dirname(candidate);
        const installDir =
          path.basename(resourcesDir).toLowerCase() === 'resources'
            ? path.dirname(resourcesDir)
            : resolved;
        return buildInstallInfo(installDir, resourcesDir, candidate);
      }
    }
  }
  return null;
}

function buildInstallInfo(installDir, resourcesDir, asarPath) {
  const exePath =
    process.platform === 'win32'
      ? path.join(installDir, 'Antigravity.exe')
      : process.platform === 'darwin'
        ? path.join(installDir, 'MacOS', 'Antigravity')
        : path.join(installDir, 'antigravity');

  const versionFile = path.join(installDir, 'version');
  const runtimeVersion = fs.existsSync(versionFile)
    ? fs.readFileSync(versionFile, 'utf8').trim()
    : null;

  let appVersion = null;
  try {
    const pkgText = asar.readFileText(asarPath, 'package.json');
    if (pkgText) {
      appVersion = JSON.parse(pkgText).version || null;
    }
  } catch (_) {}

  return {
    platform: process.platform,
    installDir,
    resourcesDir,
    asarPath,
    exePath: fs.existsSync(exePath) ? exePath : null,
    backupDir: path.join(resourcesDir, BACKUP_DIR_NAME),
    manifestPath: path.join(resourcesDir, BACKUP_DIR_NAME, MANIFEST_NAME),
    runtimeVersion,
    appVersion,
  };
}

/**
 * 自动探测本机 Antigravity 安装位置（优先 Windows，预留 macOS 路径）。
 */
function detectAntigravityInstall(customPath) {
  if (customPath) {
    const found = resolveInstallFromInput(customPath);
    if (!found) {
      throw new Error(`在指定路径未找到有效的 Antigravity (resources/app.asar): ${customPath}`);
    }
    return found;
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidates.push(
      path.join(localAppData, 'Programs', 'antigravity'),
      path.join(localAppData, 'Programs', 'Antigravity'),
      path.join(programFiles, 'Antigravity'),
      path.join(programFilesX86, 'Antigravity')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Antigravity.app',
      path.join(os.homedir(), 'Applications', 'Antigravity.app')
    );
  } else {
    candidates.push('/opt/Antigravity', '/usr/lib/antigravity');
  }

  for (const dir of candidates) {
    const found = resolveInstallFromInput(dir);
    if (found) return found;
  }

  throw new Error(
    '未在默认安装目录探测到 Antigravity，请通过 --path 参数指定 Antigravity.exe 或安装目录路径。'
  );
}

/**
 * 深度体检当前 app.asar 的状态：官方纯净版 / 本项目汉化版 / 其他第三方修改版。
 */
function inspectAsarState(asarPath) {
  const hash = asar.sha256File(asarPath);
  const size = fs.statSync(asarPath).size;

  let naweMeta = null;
  let hasForeignMeta = false;
  const metaText = asar.readFileText(asarPath, META_ENTRY_PATH);
  if (metaText) {
    try {
      const parsedMeta = JSON.parse(metaText);
      if (parsedMeta && parsedMeta.project === 'not-a-word-of-english') {
        naweMeta = parsedMeta;
      } else {
        hasForeignMeta = true;
      }
    } catch (_) {
      hasForeignMeta = true;
    }
  }

  let hasNaweMarkers = false;
  if (naweMeta) {
    const mainTxt = asar.readFileText(asarPath, 'dist/main.js') || '';
    const preloadTxt = asar.readFileText(asarPath, 'dist/preload.js') || '';
    hasNaweMarkers =
      mainTxt.includes('/* [NAWE-MAIN-HOOK-BEGIN] */') ||
      preloadTxt.includes('/* [NAWE-PRELOAD-ENGINE-BEGIN] */') ||
      Boolean(asar.readFileText(asarPath, 'dist/nawe-main-hook.js'));
    if (!hasNaweMarkers) {
      naweMeta = null;
      hasForeignMeta = true;
    }
  }

  // 检查是否含有第三方修改痕迹（仅在非本工具补丁时检查）
  const thirdPartySignals = [];
  if (!naweMeta) {
    if (hasForeignMeta) {
      thirdPartySignals.push('.nawe-meta.json 非本工具生成');
    }
    const probeFiles = ['dist/preload.js', 'dist/main.js', 'dist/menu.js', 'dist/tray.js'];
    for (const rel of probeFiles) {
      const txt = asar.readFileText(asarPath, rel);
      if (!txt) continue;
      for (const marker of THIRD_PARTY_MARKERS) {
        if (txt.includes(marker)) {
          thirdPartySignals.push(`${rel} 包含第三方补丁特征 (${marker})`);
        }
      }
      if (/[\u4e00-\u9fa5]/.test(txt)) {
        thirdPartySignals.push(`${rel} 包含中文字符（疑似已有其他扩展修改）`);
      }
    }
  }

  let state = 'clean-official';
  if (naweMeta) {
    state = 'patched-by-nawe';
  } else if (thirdPartySignals.length > 0) {
    state = 'modified-by-other';
  }

  return {
    asarPath,
    hash,
    size,
    state,
    naweMeta,
    thirdPartySignals,
  };
}

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`备份清单文件损坏 (${manifestPath}): ${err.message}`);
  }
}

function writeManifest(manifestPath, data) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const tmp = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, manifestPath);
}

/**
 * 确保存在经 SHA-256 校验的官方原版备份，并返回本次打补丁应当使用的“纯净源 ASAR 路径”。
 *
 * 绝不允许用已汉化版覆盖原版备份！
 */
function ensureCleanBackup(installInfo, { strictClean = false, resetClean = false } = {}) {
  const current = inspectAsarState(installInfo.asarPath);
  const existingManifest = readManifest(installInfo.manifestPath);

  // 情况 1：当前 app.asar 是本项目已经汉化过的版本
  if (current.state === 'patched-by-nawe') {
    const hasValidOriginalBackup =
      existingManifest &&
      existingManifest.originalBackupFile &&
      fs.existsSync(existingManifest.originalBackupFile);

    if (resetClean && hasValidOriginalBackup) {
      const backupHash = asar.sha256File(existingManifest.originalBackupFile);
      if (backupHash !== existingManifest.originalHash) {
        throw new Error(
          `原版备份校验失败（SHA-256 不匹配）！为保障安全已中止操作。备份路径: ${existingManifest.originalBackupFile}`
        );
      }
      return {
        sourceAsarPath: existingManifest.originalBackupFile,
        originalHash: existingManifest.originalHash,
        manifest: existingManifest,
        backupCreated: false,
        currentState: current,
        coexistingWithOther: existingManifest.cleanOriginal === false,
      };
    }

    // 无人动过已汉化包 -> 直接复用已有原版/兼容基底备份重打
    if (
      hasValidOriginalBackup &&
      existingManifest.lastPatchedHash &&
      current.hash === existingManifest.lastPatchedHash
    ) {
      const backupHash = asar.sha256File(existingManifest.originalBackupFile);
      if (backupHash !== existingManifest.originalHash) {
        throw new Error(
          `原版备份校验失败（SHA-256 不匹配）！为保障安全已中止操作。备份路径: ${existingManifest.originalBackupFile}`
        );
      }
      return {
        sourceAsarPath: existingManifest.originalBackupFile,
        originalHash: existingManifest.originalHash,
        manifest: existingManifest,
        backupCreated: false,
        currentState: current,
        coexistingWithOther: existingManifest.cleanOriginal === false,
      };
    }

    // 汉化后又有第三方插件修改了 app.asar（或备份缺失）-> 手术刀式剥离旧版 NAWE 并保留第三方改动
    fs.mkdirSync(installInfo.backupDir, { recursive: true });
    const stripMods = builder.buildStripModifications(installInfo.asarPath);
    const tmpStripped = path.join(installInfo.backupDir, `app.asar.stripped.tmp.${process.pid}`);
    const strippedPack = asar.patchAsar(installInfo.asarPath, tmpStripped, stripMods);
    const strippedHash = strippedPack.sha256;
    const baseFilePath = path.join(installInfo.backupDir, `app.asar.${strippedHash.slice(0, 12)}.base.bak`);
    if (!fs.existsSync(baseFilePath)) {
      fs.renameSync(tmpStripped, baseFilePath);
    } else {
      try { fs.unlinkSync(tmpStripped); } catch (_) {}
    }

    return {
      sourceAsarPath: baseFilePath,
      originalHash: strippedHash,
      manifest: existingManifest,
      backupCreated: false,
      surgicalUpgrade: true,
      coexistingWithOther: true,
      currentState: current,
    };
  }

  // 情况 2：当前 app.asar 被其他第三方插件修改过（默认兼容放行，仅显式 strictClean 时拒绝）
  if (current.state === 'modified-by-other' && strictClean) {
    const details = current.thirdPartySignals.slice(0, 4).join('；');
    throw new Error(
      `检测到当前 app.asar 已被其他第三方工具修改，为避免覆盖原版或叠加冲突已中止操作。\n` +
        `检测依据: ${details}\n` +
        `建议：先用原工具还原为官方英文原版（或重新安装官方 Antigravity），再运行本工具。`
    );
  }

  // 情况 3：当前 app.asar 是纯净官方原版（.orig.bak），或含第三方插件的兼容基底（.base.bak）
  fs.mkdirSync(installInfo.backupDir, { recursive: true });
  const isCleanOfficial = current.state === 'clean-official';
  const shortHash = current.hash.slice(0, 12);
  const backupFileName = isCleanOfficial
    ? `app.asar.${shortHash}.orig.bak`
    : `app.asar.${shortHash}.base.bak`;
  const backupFilePath = path.join(installInfo.backupDir, backupFileName);

  let backupCreated = false;
  if (!fs.existsSync(backupFilePath)) {
    const tmpBak = `${backupFilePath}.tmp.${process.pid}`;
    fs.copyFileSync(installInfo.asarPath, tmpBak);
    const copiedHash = asar.sha256File(tmpBak);
    if (copiedHash !== current.hash) {
      try { fs.unlinkSync(tmpBak); } catch (_) {}
      throw new Error('复制原版备份时发生校验不一致，已自动中止。');
    }
    fs.renameSync(tmpBak, backupFilePath);
    backupCreated = true;
  } else {
    const verifiedHash = asar.sha256File(backupFilePath);
    if (verifiedHash !== current.hash) {
      throw new Error(`已有原版备份文件完整性异常: ${backupFilePath}`);
    }
  }

  const now = new Date().toISOString();
  const history = Array.isArray(existingManifest?.history) ? [...existingManifest.history] : [];
  if (backupCreated || !existingManifest || existingManifest.originalHash !== current.hash) {
    history.push({
      event: existingManifest ? 'official-update-backup' : 'initial-clean-backup',
      appVersion: installInfo.appVersion,
      runtimeVersion: installInfo.runtimeVersion,
      originalHash: current.hash,
      backupFile: backupFilePath,
      cleanOriginal: isCleanOfficial,
      at: now,
    });
  }

  const cleanOriginalBackupFile = isCleanOfficial
    ? backupFilePath
    : existingManifest?.cleanOriginalBackupFile || null;
  const cleanOriginalHash = isCleanOfficial
    ? current.hash
    : existingManifest?.cleanOriginalHash || null;

  const nextManifest = {
    schemaVersion: 2,
    project: 'not-a-word-of-english',
    asarPath: installInfo.asarPath,
    appVersion: installInfo.appVersion,
    runtimeVersion: installInfo.runtimeVersion,
    originalHash: current.hash,
    originalBackupFile: backupFilePath,
    cleanOriginal: isCleanOfficial,
    cleanOriginalBackupFile,
    cleanOriginalHash,
    updatedAt: now,
    history,
  };
  writeManifest(installInfo.manifestPath, nextManifest);

  return {
    sourceAsarPath: backupFilePath,
    originalHash: current.hash,
    manifest: nextManifest,
    backupCreated,
    coexistingWithOther: !isCleanOfficial,
    currentState: current,
  };
}

/**
 * 检测 Antigravity 客户端进程是否正在运行（Windows 使用原生 tasklist，无需 PowerShell）。
 * 返回值：true（运行中）/ false（未运行）/ null（当前受限环境无法查询系统进程列表）。
 */
function isAntigravityRunning() {
  if (process.platform === 'win32') {
    try {
      const output = execFileSync(
        'tasklist',
        ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      return /"Antigravity\.exe"/i.test(output);
    } catch (_) {
      return null;
    }
  }
  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      execFileSync('pgrep', ['-x', 'Antigravity'], { stdio: 'ignore' });
      return true;
    } catch (err) {
      return err && err.status === 1 ? false : null;
    }
  }
  return null;
}

/**
 * 探测目标 app.asar 当前是否可被独占写入（判断是否被运行中的进程锁住）。
 */
function isFileLocked(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      return true;
    }
    return false;
  }
}

function encodePowerShellScript(lines) {
  return Buffer.from(lines.join('\n'), 'utf16le').toString('base64');
}

function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .replace(/^v/i, '')
      .split('.')
      .slice(0, 3)
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
  }
  return 0;
}

/**
 * 判断当前正在运行的 app.asar 是否已内置 v1.0.5+ 主进程热更新监听器。
 */
function hasInAppSwapWatcher(asarPath) {
  try {
    const info = inspectAsarState(asarPath);
    if (info.state !== 'patched-by-nawe' || !info.naweMeta) return false;
    return compareSemver(info.naweMeta.patchVersion, '1.0.5') >= 0;
  } catch (_) {
    return false;
  }
}

function escapePsSingleQuoted(str) {
  return String(str || '').replace(/'/g, "''");
}

function resolveSwapHelperPaths(backupDir) {
  return {
    swapScriptPath: path.join(backupDir, SWAP_SCRIPT_NAME),
    swapPs1Path: path.join(backupDir, SWAP_PS1_NAME),
    swapVbsPath: path.join(backupDir, SWAP_VBS_NAME),
  };
}

function spawnWindowsSwapHelper(swapScriptPath, swapVbsPath) {
  if (swapVbsPath && fs.existsSync(swapVbsPath)) {
    const child = spawn('wscript.exe', ['//B', '//NoLogo', swapVbsPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return child;
  }
  const child = spawn('cmd.exe', ['/c', swapScriptPath, '--auto'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child;
}

/**
 * 在 Windows 上生成透明、可审计的独立脱离换包脚本集群：
 * 1. apply-nawe-swap.ps1：单进程纯内存执行关闭、等锁、原子替换、重启与清理（零外部控制台子进程）。
 * 2. apply-nawe-swap.cmd：纯 ASCII 启动入口（兼容旧版或手动调用）。
 * 3. apply-nawe-swap.vbs：GUI 子系统无窗启动器（彻底避免 Win11 Windows Terminal 闪烁弹窗）。
 */
function createWindowsSwapScript({
  scriptPath,
  stagedFile,
  targetAsar,
  backupFile,
  exePath,
  actionLabel,
  pendingSwapPath = null,
  autoRestart = true,
}) {
  const backupDir = path.dirname(scriptPath);
  const ps1Path = path.join(backupDir, SWAP_PS1_NAME);
  const vbsPath = path.join(backupDir, SWAP_VBS_NAME);
  const errorLogPath = path.join(backupDir, 'last-swap-error.log');
  const labelText = String(actionLabel || '汉化补丁替换');

  const ps1Lines = [
    'param(',
    '  [switch]$Prompt,',
    '  [switch]$Auto',
    ')',
    "$ErrorActionPreference = 'Stop'",
    `$staged = '${escapePsSingleQuoted(stagedFile)}'`,
    `$target = '${escapePsSingleQuoted(targetAsar)}'`,
    `$backup = '${escapePsSingleQuoted(backupFile || '')}'`,
    `$exePath = '${escapePsSingleQuoted(exePath || '')}'`,
    `$pendingPath = '${escapePsSingleQuoted(pendingSwapPath || '')}'`,
    `$actionLabel = '${escapePsSingleQuoted(labelText)}'`,
    `$cmdPath = '${escapePsSingleQuoted(scriptPath)}'`,
    `$ps1Path = '${escapePsSingleQuoted(ps1Path)}'`,
    `$vbsPath = '${escapePsSingleQuoted(vbsPath)}'`,
    `$errorLog = '${escapePsSingleQuoted(errorLogPath)}'`,
    `$autoRestart = ${autoRestart ? '$true' : '$false'}`,
    '',
    'function Show-ErrorPopup([string]$text) {',
    '  try {',
    '    $ws = New-Object -ComObject WScript.Shell',
    "    $title = 'Antigravity 汉化助手 - 操作未完成'",
    '    $null = $ws.Popup($text, 0, $title, 0x41030)',
    '  } catch {}',
    '}',
    '',
    'function Write-SwapError([string]$reason) {',
    '  try {',
    '    $line = ("[{0}] {1}" -f (Get-Date -Format "s"), $reason)',
    '    [System.IO.File]::WriteAllText($errorLog, $line + "`r`n", [System.Text.UTF8Encoding]::new($true))',
    '  } catch {}',
    '}',
    '',
    'if ($Prompt) {',
    '  $ws = New-Object -ComObject WScript.Shell',
    '  $nl = [Environment]::NewLine',
    '  $msg = "not-a-word-of-english 补丁包已通过 SHA-256 安全校验，准备执行${actionLabel}。$nl$nl点击【确定】将自动关闭所有前后台 Antigravity 进程、完成替换并立即重启客户端（全程约 3 秒）。$nl如需稍后操作，请点击【取消】。"',
    '  $title = "Antigravity 汉化助手 (${actionLabel})"',
    '  $r = $ws.Popup($msg, 0, $title, 0x41041)',
    '  if ($r -ne 1) { exit 0 }',
    '}',
    '',
    'if ($pendingPath -and (Test-Path -LiteralPath $pendingPath)) {',
    '  try { Remove-Item -LiteralPath $pendingPath -Force -ErrorAction SilentlyContinue } catch {}',
    '}',
    '',
    'Start-Sleep -Milliseconds 600',
    '',
    "$procs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)",
    'foreach ($p in $procs) {',
    '  try { $null = $p.CloseMainWindow() } catch {}',
    '}',
    'Start-Sleep -Milliseconds 800',
    "$procs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)",
    'foreach ($p in $procs) {',
    '  try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}',
    '}',
    '',
    '$ready = $false',
    'for ($i = 0; $i -lt 50; $i++) {',
    "  $alive = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)",
    '  if ($alive.Count -eq 0) {',
    '    if (-not (Test-Path -LiteralPath $target)) {',
    '      $ready = $true',
    '      break',
    '    }',
    '    $fs = $null',
    '    try {',
    '      $fs = [System.IO.File]::Open($target, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
    '      $fs.Close()',
    '      $ready = $true',
    '      break',
    '    } catch {',
    '      if ($fs) { try { $fs.Dispose() } catch {} }',
    '    }',
    '  } else {',
    '    foreach ($p in $alive) {',
    '      try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}',
    '    }',
    '  }',
    '  Start-Sleep -Milliseconds 500',
    '}',
    '',
    'if (-not $ready) {',
    '  $msg = "${actionLabel}未能完成：部分 Antigravity 进程未退出或文件仍被占用。已确保原文件未被破坏，请关闭所有相关窗口后重试。"',
    '  Write-SwapError $msg',
    '  Show-ErrorPopup $msg',
    '  exit 1',
    '}',
    '',
    'if (-not (Test-Path -LiteralPath $staged)) {',
    '  $msg = "${actionLabel}未能完成：未找到已校验的待替换包（app.asar.staged）。"',
    '  Write-SwapError $msg',
    '  Show-ErrorPopup $msg',
    '  exit 1',
    '}',
    '',
    '$moved = $false',
    '$lastErr = ""',
    'for ($j = 0; $j -lt 20; $j++) {',
    '  try {',
    '    Move-Item -LiteralPath $staged -Destination $target -Force -ErrorAction Stop',
    '    $moved = $true',
    '    break',
    '  } catch {',
    '    $lastErr = $_.Exception.Message',
    '    if ((-not (Test-Path -LiteralPath $target)) -and $backup -and (Test-Path -LiteralPath $backup)) {',
    '      try { Copy-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue } catch {}',
    '    }',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '}',
    '',
    'if (-not $moved) {',
    '  if ((-not (Test-Path -LiteralPath $target)) -and $backup -and (Test-Path -LiteralPath $backup)) {',
    '    try { Copy-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue } catch {}',
    '  }',
    '  $msg = "${actionLabel}未能完成（$lastErr），已确保 Antigravity 原文件未被破坏。请关闭所有相关窗口后重试。"',
    '  Write-SwapError $msg',
    '  Show-ErrorPopup $msg',
    '  exit 1',
    '}',
    '',
    'try { if (Test-Path -LiteralPath $errorLog) { Remove-Item -LiteralPath $errorLog -Force -ErrorAction SilentlyContinue } } catch {}',
    '',
    'if ($autoRestart -and $exePath -and (Test-Path -LiteralPath $exePath)) {',
    '  try { Start-Process -FilePath $exePath } catch {}',
    '}',
    '',
    'foreach ($tmp in @($cmdPath, $vbsPath, $ps1Path)) {',
    '  if ($tmp -and (Test-Path -LiteralPath $tmp)) {',
    '    try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {}',
    '  }',
    '}',
    'exit 0',
  ];

  const cmdLines = [
    '@echo off',
    'setlocal EnableExtensions',
    `set "PS1=%~dp0${SWAP_PS1_NAME}"`,
    'if /I "%~1"=="--prompt" (',
    '  powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS1%" -Prompt',
    ') else (',
    '  powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS1%" -Auto',
    ')',
    'set "RC=%ERRORLEVEL%"',
    'endlocal & exit /b %RC%',
  ];

  const vbsLines = [
    'Option Explicit',
    'Dim fso, sh, dir, ps1, cmd',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set sh = CreateObject("WScript.Shell")',
    'dir = fso.GetParentFolderName(WScript.ScriptFullName)',
    `ps1 = fso.BuildPath(dir, "${SWAP_PS1_NAME}")`,
    'cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """ -Auto"',
    'sh.Run cmd, 0, False',
  ];

  fs.writeFileSync(ps1Path, '\uFEFF' + ps1Lines.join('\r\n') + '\r\n', 'utf8');
  fs.writeFileSync(scriptPath, cmdLines.join('\r\n') + '\r\n', 'utf8');
  fs.writeFileSync(vbsPath, vbsLines.join('\r\n') + '\r\n', 'utf8');
  return scriptPath;
}

function writePendingSwapSignal(backupDir, payload) {
  fs.mkdirSync(backupDir, { recursive: true });
  const signalPath = path.join(backupDir, PENDING_SWAP_NAME);
  const tmpPath = `${signalPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, signalPath);
  return signalPath;
}

function normalizeSwapLaunchMode(swapLaunchMode, launchSwapOnLock) {
  if (swapLaunchMode === 'prompt' || swapLaunchMode === 'auto' || swapLaunchMode === 'none') {
    return swapLaunchMode;
  }
  return launchSwapOnLock ? 'auto' : 'none';
}

/**
 * 原子将准备好的 stagedFile 替换到 targetAsar；如果文件被锁定则进入两段式热换包。
 */
function commitAsarSwap(installInfo, stagedFile, {
  backupFile,
  actionLabel,
  patchVersion = null,
  launchSwapOnLock = false,
  swapLaunchMode,
  autoRestart = true,
  inAppWatcherActive = false,
  allowExternalSpawn = false,
  simulateLocked = false,
  isProcessRunning = isAntigravityRunning,
} = {}) {
  const effectiveLaunchMode = normalizeSwapLaunchMode(swapLaunchMode, launchSwapOnLock);
  const running = simulateLocked || isProcessRunning() === true || isFileLocked(installInfo.asarPath);

  if (!running) {
    const rollbackTmp = `${installInfo.asarPath}.prev.${process.pid}`;
    try {
      // 先把旧 app.asar 临时挪走，再把新 staged 原子挪入，失败时立刻回滚
      fs.renameSync(installInfo.asarPath, rollbackTmp);
      try {
        fs.renameSync(stagedFile, installInfo.asarPath);
      } catch (swapErr) {
        try { fs.renameSync(rollbackTmp, installInfo.asarPath); } catch (_) {}
        throw swapErr;
      }
      try { fs.unlinkSync(rollbackTmp); } catch (_) {}
      return {
        applied: true,
        mode: 'immediate',
        deliveryMethod: 'immediate',
        asarPath: installInfo.asarPath,
      };
    } catch (err) {
      if (!fs.existsSync(installInfo.asarPath) && backupFile && fs.existsSync(backupFile)) {
        fs.copyFileSync(backupFile, installInfo.asarPath);
      }
      throw err;
    }
  }

  // 软件正在运行（文件锁定）：保留 staged 文件并生成脱离换包脚本 + 写入应用内信号文件
  const { swapScriptPath, swapPs1Path, swapVbsPath } = resolveSwapHelperPaths(installInfo.backupDir);
  const pendingSwapPath = path.join(installInfo.backupDir, PENDING_SWAP_NAME);
  let deliveryMethod = effectiveLaunchMode === 'none' ? 'staged-only' : 'bat-one-step';
  let helperLaunched = false;

  if (process.platform === 'win32') {
    createWindowsSwapScript({
      scriptPath: swapScriptPath,
      stagedFile,
      targetAsar: installInfo.asarPath,
      backupFile,
      exePath: installInfo.exePath,
      actionLabel,
      pendingSwapPath,
      autoRestart,
    });
  }

  if (effectiveLaunchMode !== 'none') {
    writePendingSwapSignal(installInfo.backupDir, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      mode: effectiveLaunchMode,
      patchVersion,
      actionLabel,
      stagedFile,
      swapScriptPath: process.platform === 'win32' ? swapScriptPath : null,
      swapPs1Path: process.platform === 'win32' ? swapPs1Path : null,
      swapVbsPath: process.platform === 'win32' ? swapVbsPath : null,
      targetAsar: installInfo.asarPath,
      backupFile,
      exePath: installInfo.exePath,
      createdAt: new Date().toISOString(),
    });

    if (inAppWatcherActive) {
      deliveryMethod = 'in-app-dialog';
      helperLaunched = true;
    } else if (allowExternalSpawn && process.platform === 'win32') {
      spawnWindowsSwapHelper(swapScriptPath, swapVbsPath);
      deliveryMethod = 'external-auto';
      helperLaunched = true;
    } else {
      deliveryMethod = 'bat-one-step';
      helperLaunched = false;
    }
  }

  return {
    applied: false,
    mode: 'staged-pending-restart',
    stagedFile,
    pendingSwapPath,
    swapScriptPath: process.platform === 'win32' ? swapScriptPath : null,
    swapPs1Path: process.platform === 'win32' ? swapPs1Path : null,
    swapVbsPath: process.platform === 'win32' ? swapVbsPath : null,
    swapLaunchMode: effectiveLaunchMode,
    deliveryMethod,
    helperLaunched,
  };
}

/**
 * 执行补丁安装（接收外部生成的 modifications Map）。
 */
function applyPatch(installInfo, modifications, options = {}) {
  const {
    patchVersion = '2.1.0',
    dryRun = false,
    strictClean = false,
    resetClean = false,
    backupInfo: providedBackupInfo = null,
    launchSwapOnLock = false,
    swapLaunchMode,
    autoRestart = true,
    allowExternalSpawn = false,
    simulateLocked = false,
    isProcessRunning = isAntigravityRunning,
  } = options;

  const inAppWatcherActive = !simulateLocked && hasInAppSwapWatcher(installInfo.asarPath);
  const backupInfo =
    providedBackupInfo || ensureCleanBackup(installInfo, { strictClean, resetClean });

  const modMap = new Map(modifications instanceof Map ? modifications : Object.entries(modifications));
  const metaPayload = {
    project: 'not-a-word-of-english',
    patchVersion,
    baseOriginalHash: backupInfo.originalHash,
    appVersion: installInfo.appVersion,
    patchedAt: new Date().toISOString(),
    modifiedFiles: [...modMap.keys()].sort(),
  };
  modMap.set(META_ENTRY_PATH, JSON.stringify(metaPayload, null, 2) + '\n');

  const stagedPath = path.join(installInfo.backupDir, STAGED_ASAR_NAME);
  const packResult = asar.patchAsar(backupInfo.sourceAsarPath, stagedPath, modMap);

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      mode: 'dry-run',
      stagedFile: stagedPath,
      stagedHash: packResult.sha256,
      originalHash: backupInfo.originalHash,
      backupFile: backupInfo.sourceAsarPath,
      backupCreated: backupInfo.backupCreated,
      modifiedFiles: metaPayload.modifiedFiles,
    };
  }

  const swapResult = commitAsarSwap(installInfo, stagedPath, {
    backupFile: backupInfo.sourceAsarPath,
    actionLabel: '汉化补丁替换',
    patchVersion,
    launchSwapOnLock,
    swapLaunchMode,
    autoRestart,
    inAppWatcherActive,
    allowExternalSpawn,
    simulateLocked,
    isProcessRunning,
  });

  const manifest = readManifest(installInfo.manifestPath) || backupInfo.manifest || {
    schemaVersion: 2,
    project: 'not-a-word-of-english',
    asarPath: installInfo.asarPath,
    originalHash: backupInfo.originalHash,
    originalBackupFile: backupInfo.sourceAsarPath,
    cleanOriginal: false,
  };
  if (backupInfo.surgicalUpgrade) {
    manifest.originalBackupFile = backupInfo.sourceAsarPath;
    manifest.originalHash = backupInfo.originalHash;
    manifest.cleanOriginal = false;
  }
  manifest.lastPatchedHash = packResult.sha256;
  manifest.lastPatchedAt = metaPayload.patchedAt;
  manifest.patchVersion = patchVersion;
  writeManifest(installInfo.manifestPath, manifest);

  return {
    ok: true,
    dryRun: false,
    ...swapResult,
    stagedHash: packResult.sha256,
    originalHash: backupInfo.originalHash,
    backupFile: backupInfo.sourceAsarPath,
    backupCreated: backupInfo.backupCreated,
    surgicalUpgrade: Boolean(backupInfo.surgicalUpgrade),
    coexistingWithOther: Boolean(backupInfo.coexistingWithOther),
    modifiedFiles: metaPayload.modifiedFiles,
  };
}

/**
 * 校验并应用已经暂存就绪的 app.asar.staged（供 `node cli.js apply` 一键触发）。
 */
function applyPendingStaged(installInfo, options = {}) {
  const {
    swapLaunchMode = 'prompt',
    autoRestart = true,
    allowExternalSpawn = false,
    simulateLocked = false,
    isProcessRunning = isAntigravityRunning,
  } = options;

  const stagedPath = path.join(installInfo.backupDir, STAGED_ASAR_NAME);
  if (!fs.existsSync(stagedPath)) {
    throw new Error('未找到已暂存的补丁包（app.asar.staged），请先运行 node cli.js install --apply。');
  }

  asar.verifyAsar(stagedPath, { checkIntegrity: true });

  const inAppWatcherActive = !simulateLocked && hasInAppSwapWatcher(installInfo.asarPath);
  const manifest = readManifest(installInfo.manifestPath);
  const backupFile = manifest && manifest.originalBackupFile ? manifest.originalBackupFile : null;
  const metaText = asar.readFileText(stagedPath, META_ENTRY_PATH);
  let patchVersion = null;
  if (metaText) {
    try {
      patchVersion = JSON.parse(metaText).patchVersion || null;
    } catch (_) {}
  }
  const actionLabel = metaText ? '汉化补丁替换' : '官方原版还原';

  const swapResult = commitAsarSwap(installInfo, stagedPath, {
    backupFile,
    actionLabel,
    patchVersion,
    swapLaunchMode,
    autoRestart,
    inAppWatcherActive,
    allowExternalSpawn,
    simulateLocked,
    isProcessRunning,
  });

  return {
    ok: true,
    actionLabel,
    ...swapResult,
  };
}

/**
 * 由「启动汉化工具.bat」调用：消费刚刚暂存的 pending-swap.json 信号并一键完成退后台、换包与重启。
 */
function consumePendingSwapFromBat(customPath) {
  const install = detectAntigravityInstall(customPath);
  const pendingSwapPath = path.join(install.backupDir, PENDING_SWAP_NAME);
  const stagedPath = path.join(install.backupDir, STAGED_ASAR_NAME);
  if (!fs.existsSync(pendingSwapPath) || !fs.existsSync(stagedPath)) {
    return { consumed: false };
  }

  let info;
  try {
    info = JSON.parse(fs.readFileSync(pendingSwapPath, 'utf8'));
  } catch (_) {
    return { consumed: false };
  }

  const createdMs = info && info.createdAt ? Date.parse(info.createdAt) : NaN;
  const expired = !Number.isNaN(createdMs) && Date.now() - createdMs > 30 * 60 * 1000;
  if (!info || expired) {
    try { fs.unlinkSync(pendingSwapPath); } catch (_) {}
    return { consumed: false };
  }

  try {
    asar.verifyAsar(stagedPath, { checkIntegrity: true });
  } catch (_) {
    return { consumed: false };
  }

  try { fs.unlinkSync(pendingSwapPath); } catch (_) {}

  const manifest = readManifest(install.manifestPath);
  const backupFile = info.backupFile || (manifest && manifest.originalBackupFile) || null;
  const actionLabel = info.actionLabel || '汉化补丁替换';
  const { swapScriptPath, swapPs1Path, swapVbsPath } = resolveSwapHelperPaths(install.backupDir);

  const running = isAntigravityRunning() === true || isFileLocked(install.asarPath);
  if (!running) {
    const swapRes = commitAsarSwap(install, stagedPath, {
      backupFile,
      actionLabel,
      swapLaunchMode: 'none',
    });
    for (const f of [swapScriptPath, swapPs1Path, swapVbsPath]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) {}
    }
    if (swapRes.applied && info.exePath && fs.existsSync(info.exePath)) {
      const child = spawn(info.exePath, [], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
    return { consumed: true, immediate: Boolean(swapRes.applied), info };
  }

  if (process.platform === 'win32') {
    createWindowsSwapScript({
      scriptPath: swapScriptPath,
      stagedFile: stagedPath,
      targetAsar: install.asarPath,
      backupFile,
      exePath: install.exePath,
      actionLabel,
      pendingSwapPath,
      autoRestart: true,
    });
    spawnWindowsSwapHelper(swapScriptPath, swapVbsPath);
  }

  return { consumed: true, immediate: false, info };
}

/**
 * 一键无损还原为官方英文原版。
 */
function restoreOriginal(installInfo, options = {}) {
  const {
    launchSwapOnLock = false,
    swapLaunchMode,
    autoRestart = true,
    allowExternalSpawn = false,
    simulateLocked = false,
    factory = false,
    isProcessRunning = isAntigravityRunning,
  } = options;

  const inAppWatcherActive = !simulateLocked && hasInAppSwapWatcher(installInfo.asarPath);
  const current = inspectAsarState(installInfo.asarPath);
  const manifest = readManifest(installInfo.manifestPath);

  const hasValidOriginalBackup = Boolean(
    manifest && manifest.originalBackupFile && fs.existsSync(manifest.originalBackupFile)
  );
  const hasThirdPartyChangesAfterPatch =
    current.state === 'patched-by-nawe' &&
    (!manifest || !manifest.lastPatchedHash || current.hash !== manifest.lastPatchedHash || !hasValidOriginalBackup);

  // 若汉化后又安装了其他插件，默认执行手术刀式剥离还原（仅移除本汉化，保留其他插件）
  if (!factory && hasThirdPartyChangesAfterPatch) {
    fs.mkdirSync(installInfo.backupDir, { recursive: true });
    const stripMods = builder.buildStripModifications(installInfo.asarPath);
    const stagedRestorePath = path.join(installInfo.backupDir, STAGED_ASAR_NAME);
    const packRes = asar.patchAsar(installInfo.asarPath, stagedRestorePath, stripMods);

    const swapResult = commitAsarSwap(installInfo, stagedRestorePath, {
      backupFile: hasValidOriginalBackup ? manifest.originalBackupFile : null,
      actionLabel: '汉化补丁卸载',
      launchSwapOnLock,
      swapLaunchMode,
      autoRestart,
      inAppWatcherActive,
      allowExternalSpawn,
      simulateLocked,
      isProcessRunning,
    });

    if (manifest) {
      manifest.lastRestoredAt = new Date().toISOString();
      writeManifest(installInfo.manifestPath, manifest);
    }

    return {
      ok: true,
      alreadyOriginal: false,
      surgicalRestore: true,
      ...swapResult,
      originalHash: packRes.sha256,
      backupFile: null,
    };
  }

  const targetBackupFile =
    factory && manifest && manifest.cleanOriginalBackupFile && fs.existsSync(manifest.cleanOriginalBackupFile)
      ? manifest.cleanOriginalBackupFile
      : manifest && manifest.originalBackupFile;
  const targetExpectedHash =
    factory && manifest && manifest.cleanOriginalBackupFile && fs.existsSync(manifest.cleanOriginalBackupFile)
      ? manifest.cleanOriginalHash
      : manifest && manifest.originalHash;

  if (!manifest || !targetBackupFile || !fs.existsSync(targetBackupFile)) {
    throw new Error(
      `未找到本工具创建的原版备份清单（${installInfo.manifestPath}）。如果你尚未运行过本工具，当前可能已是原版。`
    );
  }

  const backupHash = asar.sha256File(targetBackupFile);
  if (backupHash !== targetExpectedHash) {
    throw new Error(
      `备份文件 SHA-256 校验未通过（期望 ${targetExpectedHash}，实际 ${backupHash}），已中止还原以防损坏！`
    );
  }

  // 对备份文件再做一次完整 ASAR 结构校验
  asar.verifyAsar(targetBackupFile, { checkIntegrity: true });

  const currentHash = asar.sha256File(installInfo.asarPath);
  if (currentHash === targetExpectedHash) {
    return {
      ok: true,
      alreadyOriginal: true,
      mode: 'no-op',
      originalHash: targetExpectedHash,
    };
  }

  // 先把已校验的原版复制到 staged 文件（永不移动/销毁原版备份文件本身！）
  const stagedRestorePath = path.join(installInfo.backupDir, STAGED_ASAR_NAME);
  fs.copyFileSync(targetBackupFile, stagedRestorePath);

  const swapResult = commitAsarSwap(installInfo, stagedRestorePath, {
    backupFile: targetBackupFile,
    actionLabel: '官方原版还原',
    launchSwapOnLock,
    swapLaunchMode,
    autoRestart,
    inAppWatcherActive,
    allowExternalSpawn,
    simulateLocked,
    isProcessRunning,
  });

  manifest.lastRestoredAt = new Date().toISOString();
  writeManifest(installInfo.manifestPath, manifest);

  return {
    ok: true,
    alreadyOriginal: false,
    surgicalRestore: false,
    ...swapResult,
    originalHash: targetExpectedHash,
    backupFile: targetBackupFile,
  };
}

/**
 * 汇总当前安装状态报告（纯只读）。
 */
function getStatusReport(customPath) {
  const install = detectAntigravityInstall(customPath);
  const current = inspectAsarState(install.asarPath);
  const manifest = readManifest(install.manifestPath);
  let backupHealthy = false;
  if (manifest && manifest.originalBackupFile && fs.existsSync(manifest.originalBackupFile)) {
    try {
      backupHealthy = asar.sha256File(manifest.originalBackupFile) === manifest.originalHash;
    } catch (_) {
      backupHealthy = false;
    }
  }

  return {
    install,
    current,
    manifest,
    backupHealthy,
    running: isAntigravityRunning(),
  };
}

module.exports = {
  BACKUP_DIR_NAME,
  MANIFEST_NAME,
  META_ENTRY_PATH,
  STAGED_ASAR_NAME,
  SWAP_SCRIPT_NAME,
  SWAP_PS1_NAME,
  SWAP_VBS_NAME,
  PENDING_SWAP_NAME,
  compareSemver,
  hasInAppSwapWatcher,
  consumePendingSwapFromBat,
  resolveInstallFromInput,
  detectAntigravityInstall,
  inspectAsarState,
  ensureCleanBackup,
  isAntigravityRunning,
  isFileLocked,
  applyPatch,
  applyPendingStaged,
  restoreOriginal,
  getStatusReport,
};
