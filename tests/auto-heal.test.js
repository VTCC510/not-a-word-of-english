'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const autoHeal = require('../tools/auto-heal');

test('cleanupLegacyAutoHeal removes legacy hooks key and state file while preserving other user hooks', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-ah-clean-'));
  try {
    const hooksFile = path.join(configDir, autoHeal.HOOKS_FILE_NAME);
    const stateFile = path.join(configDir, autoHeal.STATE_FILE_NAME);
    fs.writeFileSync(stateFile, JSON.stringify({ enabled: true }), 'utf8');
    fs.writeFileSync(
      hooksFile,
      JSON.stringify(
        {
          'user-custom-hook': { SessionStart: [{ type: 'command', command: 'echo hi' }] },
          'not-a-word-of-english': { SessionStart: [{ type: 'command', command: 'node old.js' }] },
        },
        null,
        2
      ),
      'utf8'
    );

    const res = autoHeal.cleanupLegacyAutoHeal({ configDir });
    assert.equal(res.cleaned, true);
    assert.equal(res.stateRemoved, true);
    assert.equal(fs.existsSync(stateFile), false);
    const remaining = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    assert.deepEqual(remaining, {
      'user-custom-hook': { SessionStart: [{ type: 'command', command: 'echo hi' }] },
    });
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('cleanupLegacyAutoHeal supports JSONC comments and trailing commas without clobbering user hooks', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-ah-jsonc-'));
  try {
    const hooksFile = path.join(configDir, autoHeal.HOOKS_FILE_NAME);
    const jsonc = `{
      // 用户自定义注释
      "my-linter": {
        /* 块注释 // 内含 url: https://example.com */
        "PostToolUse": [{ "matcher": "run_command", "hooks": [{ "command": "echo ok" }], }],
      },
      "not-a-word-of-english": {
        "SessionStart": [{ "type": "command", "command": "node old.js" }],
      },
    }`;
    fs.writeFileSync(hooksFile, jsonc, 'utf8');

    const res = autoHeal.cleanupLegacyAutoHeal({ configDir });
    assert.equal(res.cleaned, true);
    const remaining = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    assert.ok(remaining['my-linter']);
    assert.equal(remaining['not-a-word-of-english'], undefined);
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('cleanupLegacyAutoHeal is Fail-Closed: leaves files untouched when key is absent or hooks.json is malformed', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nawe-ah-failclosed-'));
  try {
    const hooksFile = path.join(configDir, autoHeal.HOOKS_FILE_NAME);

    // 1) 不含旧键 -> 100% 保留原始注释与字节内容
    const untouchedRaw = '// user comment\n{\n  "other-plugin": {}\n}\n';
    fs.writeFileSync(hooksFile, untouchedRaw, 'utf8');
    const res1 = autoHeal.cleanupLegacyAutoHeal({ configDir });
    assert.equal(res1.cleaned, false);
    assert.equal(res1.reason, 'not-present');
    assert.equal(fs.readFileSync(hooksFile, 'utf8'), untouchedRaw);

    // 2) 含旧键但 JSON 语法彻底损坏 -> Fail-Closed 绝不覆盖清空
    const brokenRaw = '{ "other": 1, "not-a-word-of-english": { broken syntax !!! }';
    fs.writeFileSync(hooksFile, brokenRaw, 'utf8');
    const res2 = autoHeal.cleanupLegacyAutoHeal({ configDir });
    assert.equal(res2.cleaned, false);
    assert.equal(res2.reason, 'parse-failed-untouched');
    assert.equal(fs.readFileSync(hooksFile, 'utf8'), brokenRaw);
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('CLI --session-start compatibility stub returns {} cleanly', () => {
  const autoHealPath = path.resolve(__dirname, '../tools/auto-heal.js');
  const out = execFileSync(process.execPath, [autoHealPath, '--session-start'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), {});
});
