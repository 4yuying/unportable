import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeHook } from '../src/hook/install.js';
import { evaluateCommand, extractCommand } from '../src/hook/hook.js';

const BIN = fileURLToPath(new URL('../bin/unportable.js', import.meta.url));

function runHook(agent, payload, env = {}) {
  const cache = mkdtempSync(join(tmpdir(), 'unportable-cache-'));
  try {
    return spawnSync(process.execPath, [BIN, 'hook', agent], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, XDG_CACHE_HOME: cache, ...env } });
  } finally { rmSync(cache, { recursive: true, force: true }); }
}

// A fake machine: BSD userland (like stock macOS) regardless of where tests run.
const MAC = { families: { sed: 'macos', grep: 'macos', find: 'macos', xargs: 'macos', coreutils: 'macos', awk: 'macos', tar: 'macos', getopt: 'macos', bash: 'macos', sh: 'macos', avail: 'macos' }, platform: 'macos', resolve: () => 'macos', available: (c) => !['nproc', 'timeout', 'tac'].includes(c) };
const LINUX = { families: {}, platform: 'gnu', resolve: () => 'gnu', available: () => true };

test('hook logic: GNU sed is blocked on a BSD machine and allowed on GNU', async () => {
  const onMac = await evaluateCommand("sed -i 's/a/b/' f", { here: MAC });
  assert.deepEqual(onMac.findings.map((f) => f.rule), ['sed-i-nosuffix']);
  const onLinux = await evaluateCommand("sed -i 's/a/b/' f", { here: LINUX });
  assert.deepEqual(onLinux.findings, []);
  const bsdOnLinux = await evaluateCommand("sed -i '' 's/a/b/' f", { here: LINUX });
  assert.deepEqual(bsdOnLinux.findings.map((f) => f.rule), ['sed-i-empty-separate']);
});

test('hook logic: availability comes from PATH, not from containers', async () => {
  const r = await evaluateCommand('make -j$(nproc) && ip addr', { here: { ...MAC, available: (c) => c !== 'nproc' } });
  assert.deepEqual(r.findings.map((f) => f.rule), ['cmd-nproc']);
});

test('hook checks an explicit executable path directly', async () => {
  const here = { ...MAC, available: (c) => c === '/opt/bin/nproc' || c === 'bash' };
  assert.deepEqual((await evaluateCommand('/opt/bin/nproc', { here })).findings, []);
  const [{ rule, broken }] = (await evaluateCommand('/missing/bash -c true', { here })).findings;
  assert.equal(rule, 'cmd-bash');
  assert.equal(broken[0].err, '/missing/bash: command not found');
});

test('hook checks unavailable utilities with plain, quoted, and escaped names', () => {
  for (const command of ['plutil -help', "plu'til' -help", 'plu\\til -help']) {
    const r = runHook('codex', { tool_input: { command } }, { PATH: '' });
    assert.equal(r.status, 0);
    const { hookSpecificOutput } = JSON.parse(r.stdout);
    assert.equal(hookSpecificOutput.permissionDecision, 'deny');
    assert.match(hookSpecificOutput.permissionDecisionReason, /plutil: command not found/);
  }
});

test('claude hook prints a deny decision Claude Code understands (or stays silent)', () => {
  const quiet = runHook('claude', { tool_name: 'Bash', tool_input: { command: 'git status' } });
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, '');
  const garbage = runHook('claude', 'not json');
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, '');
  if (process.platform === 'darwin') {
    const r = runHook('claude', { tool_name: 'Bash', tool_input: { command: "sed -i 's/a/b/' f" } });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /sed -i\.bak/);
  }
});

test('extractCommand reads the common payload shapes', () => {
  assert.equal(extractCommand({ tool_input: { command: 'a' } }), 'a');
  assert.equal(extractCommand({ command: 'b' }), 'b');
  assert.equal(extractCommand({ tool_input: {} }), null);
});

test('installer merges into existing settings and is idempotent', () => {
  const existing = { model: 'x', hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fmt' }] }] } };
  const { settings, changed } = mergeHook('claude', existing, 'node "/x/bin/unportable.js" hook claude');
  assert.equal(changed, true);
  assert.equal(settings.model, 'x');
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.deepEqual(settings.hooks.PreToolUse[1], { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/x/bin/unportable.js" hook claude', timeout: 10 }] });
  assert.equal(mergeHook('claude', settings, 'node "/x/bin/unportable.js" hook claude').changed, false);
  assert.equal(existing.hooks.PreToolUse.length, 1, 'input is not mutated');
  const cursor = mergeHook('cursor', {}, 'node u hook cursor').settings;
  assert.deepEqual(cursor, { version: 1, hooks: { beforeShellExecution: [{ command: 'node u hook cursor' }] } });
  const gemini = mergeHook('gemini', {}, 'node u hook gemini').settings;
  assert.equal(gemini.hooks.BeforeTool[0].matcher, 'run_shell_command');
});

test('installer distinguishes shell hooks from unrelated settings and matchers', () => {
  const command = 'node "/x/bin/unportable.js" hook codex';
  const existing = { hooks: { PreToolUse: [
    { matcher: 'Write', hooks: [{ type: 'command', command }] },
    { matcher: '^Bash$', hooks: [{ type: 'command', command: 'node /tools/unportable-label hook report' }] },
  ] } };
  const { settings, changed } = mergeHook('codex', existing, command);
  assert.equal(changed, true);
  assert.deepEqual(settings.hooks.PreToolUse.slice(0, 2), existing.hooks.PreToolUse);
  assert.equal(settings.hooks.PreToolUse[2].hooks[0].command, command);
  assert.equal(mergeHook('codex', settings, command).changed, false);

  const otherEvent = [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'log-result' }] }];
  const antigravity = mergeHook('antigravity', { unportable: { PreToolUse: [], PostToolUse: otherEvent } }, 'node u hook antigravity');
  assert.equal(antigravity.changed, true);
  assert.equal(antigravity.settings.unportable.PreToolUse.length, 1);
  assert.deepEqual(antigravity.settings.unportable.PostToolUse, otherEvent);
});

test('unknown hook agent warns and never blocks', () => {
  const r = runHook('bogus', { tool_input: { command: "sed -i 's/a/b/' f" } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /unknown hook agent/);
});

test('codex and antigravity hooks', () => {
  if (process.platform === 'darwin') {
    const codex = JSON.parse(runHook('codex', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: "sed -i 's/a/b/' f" } }).stdout);
    assert.equal(codex.hookSpecificOutput.permissionDecision, 'deny');
    const ag = runHook('antigravity', { toolCall: { name: 'run_command', args: { CommandLine: "sed -i 's/a/b/' f" } } });
    assert.equal(ag.status, 0);
    const out = JSON.parse(ag.stdout);
    assert.equal(out.decision, 'deny');
    assert.match(out.reason, /sed -i\.bak/);
  }
  assert.equal(runHook('antigravity', { toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }).stdout, '');
  assert.equal(extractCommand({ toolCall: { args: { CommandLine: 'x' } } }), 'x');
  const c = mergeHook('codex', {}, 'node u hook codex').settings;
  assert.deepEqual(c, { hooks: { PreToolUse: [{ matcher: '^Bash$', hooks: [{ type: 'command', command: 'node u hook codex', timeout: 10 }] }] } });
  const a = mergeHook('antigravity', { other: {} }, 'node u hook antigravity').settings;
  assert.equal(a.unportable.PreToolUse[0].matcher, 'run_command|.*:run_command');
  assert.ok(a.other);
  assert.equal(mergeHook('antigravity', a, 'node u hook antigravity').changed, false);
});
