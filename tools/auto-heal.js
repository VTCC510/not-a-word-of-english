'use strict';

/**
 * tools/auto-heal.js
 * v2.0.0 已移除后台更新自愈守护；本模块仅保留「旧版残留钩子 Fail-Closed 安全清理桩」
 * 以及旧版 `--session-start` 空操作兼容出口。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const HOOK_GROUP_KEY = 'not-a-word-of-english';
const STATE_FILE_NAME = '.nawe-auto-heal.json';
const HOOKS_FILE_NAME = 'hooks.json';

function resolveConfigDir(customConfigDir) {
  return customConfigDir || path.join(os.homedir(), '.gemini', 'config');
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * 零依赖 JSONC 安全解析器：跳过字符串字面量，仅剥离注释与尾随逗号。
 */
function parseJsoncSafe(raw) {
  if (typeof raw !== 'string') return null;
  let stripped = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        stripped += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      } else if (ch === '\n' || ch === '\r') {
        stripped += ch;
      }
      continue;
    }

    if (inString) {
      stripped += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }

    stripped += ch;
  }

  // 仅剥离字符串外部的尾随逗号（状态机已安全移除注释，但保留字符串字面量内逗号不动）
  let noTrailing = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inString) {
      noTrailing += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noTrailing += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < stripped.length && /\s/.test(stripped[j])) j++;
      if (stripped[j] === '}' || stripped[j] === ']') {
        continue;
      }
    }
    noTrailing += ch;
  }

  try {
    return JSON.parse(noTrailing);
  } catch (_) {
    return null;
  }
}

/**
 * 安全清理旧版（v1.x）写入的 .nawe-auto-heal.json 与 ~/.gemini/config/hooks.json 中的残留键。
 * Fail-Closed 铁律：解析失败或不含目标键时绝不覆盖或修改用户的 hooks.json！
 */
function cleanupLegacyAutoHeal({ configDir } = {}) {
  const resolvedConfigDir = resolveConfigDir(configDir);
  const stateFile = path.join(resolvedConfigDir, STATE_FILE_NAME);
  const hooksFile = path.join(resolvedConfigDir, HOOKS_FILE_NAME);

  let stateRemoved = false;
  if (fs.existsSync(stateFile)) {
    try {
      fs.unlinkSync(stateFile);
      stateRemoved = true;
    } catch (_) {}
  }

  if (!fs.existsSync(hooksFile)) {
    return { cleaned: false, reason: 'no-hooks-file', stateRemoved, stateFile, hooksFile };
  }

  let raw;
  try {
    raw = fs.readFileSync(hooksFile, 'utf8');
  } catch (_) {
    return { cleaned: false, reason: 'read-failed-untouched', stateRemoved, stateFile, hooksFile };
  }

  if (!raw.includes(`"${HOOK_GROUP_KEY}"`)) {
    return { cleaned: false, reason: 'not-present', stateRemoved, stateFile, hooksFile };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    parsed = parseJsoncSafe(raw);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { cleaned: false, reason: 'parse-failed-untouched', stateRemoved, stateFile, hooksFile };
  }

  if (!Object.prototype.hasOwnProperty.call(parsed, HOOK_GROUP_KEY)) {
    return { cleaned: false, reason: 'not-present', stateRemoved, stateFile, hooksFile };
  }

  delete parsed[HOOK_GROUP_KEY];
  if (Object.keys(parsed).length === 0) {
    try {
      fs.unlinkSync(hooksFile);
    } catch (_) {
      return { cleaned: false, reason: 'unlink-failed', stateRemoved, stateFile, hooksFile };
    }
  } else {
    writeJsonAtomic(hooksFile, parsed);
  }

  return { cleaned: true, reason: 'removed', stateRemoved, stateFile, hooksFile };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--session-start')) {
    try {
      if (process.stdin && typeof process.stdin.resume === 'function') {
        process.stdin.resume();
        process.stdin.pause();
      }
    } catch (_) {}
    try {
      cleanupLegacyAutoHeal();
    } catch (_) {}
    process.stdout.write('{}\n');
  }
}

module.exports = {
  HOOK_GROUP_KEY,
  STATE_FILE_NAME,
  HOOKS_FILE_NAME,
  resolveConfigDir,
  parseJsoncSafe,
  cleanupLegacyAutoHeal,
  disableAutoHeal: cleanupLegacyAutoHeal,
};
