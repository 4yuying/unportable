// `unportable hook install claude|cursor|gemini [--project] [--dry-run] [--yes]`
// Adds the hook to the agent's settings file. Shows the change and asks
// before writing (or requires --yes when not interactive). Keeps a backup.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

function hookCommand(agent) {
  const bin = realpathSync(fileURLToPath(new URL('../../bin/unportable.js', import.meta.url)));
  return `node ${JSON.stringify(bin)} hook ${agent}`;
}

const TARGETS = {
  claude: (project) => (project ? join(process.cwd(), '.claude', 'settings.json') : join(homedir(), '.claude', 'settings.json')),
  cursor: (project) => (project ? join(process.cwd(), '.cursor', 'hooks.json') : join(homedir(), '.cursor', 'hooks.json')),
  gemini: (project) => (project ? join(process.cwd(), '.gemini', 'settings.json') : join(homedir(), '.gemini', 'settings.json')),
  codex: (project) => (project ? join(process.cwd(), '.codex', 'hooks.json') : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json')),
  // Antigravity reads hooks from the workspace's .agents/ folder.
  antigravity: () => join(process.cwd(), '.agents', 'hooks.json'),
};

function addMatcherHook(groups, matcher, command, timeout) {
  const installed = groups.some((group) => group?.matcher === matcher
    && Array.isArray(group.hooks)
    && group.hooks.some((hook) => hook?.type === 'command' && hook.command === command));
  if (installed) return false;
  groups.push({ matcher, hooks: [{ type: 'command', command, timeout }] });
  return true;
}

export function mergeHook(agent, settings, command) {
  const s = structuredClone(settings || {});
  let changed;
  if (agent === 'claude') {
    s.hooks ||= {};
    s.hooks.PreToolUse ||= [];
    changed = addMatcherHook(s.hooks.PreToolUse, 'Bash', command, 10);
  } else if (agent === 'cursor') {
    s.version ||= 1;
    s.hooks ||= {};
    s.hooks.beforeShellExecution ||= [];
    changed = !s.hooks.beforeShellExecution.some((hook) => hook?.command === command);
    if (changed) s.hooks.beforeShellExecution.push({ command });
  } else if (agent === 'gemini') {
    s.hooks ||= {};
    s.hooks.BeforeTool ||= [];
    changed = addMatcherHook(s.hooks.BeforeTool, 'run_shell_command', command, 10000);
  } else if (agent === 'codex') {
    s.hooks ||= {};
    s.hooks.PreToolUse ||= [];
    changed = addMatcherHook(s.hooks.PreToolUse, '^Bash$', command, 10);
  } else if (agent === 'antigravity') {
    s.unportable ||= {};
    s.unportable.PreToolUse ||= [];
    changed = addMatcherHook(s.unportable.PreToolUse, 'run_command|.*:run_command', command, 10);
  } else {
    throw new Error(`unknown agent "${agent}" (claude, codex, cursor, gemini, antigravity)`);
  }
  return { settings: s, changed };
}

export async function installHook(agent, { project = false, dryRun = false, yes = false } = {}) {
  if (!TARGETS[agent]) throw new Error(`unknown agent "${agent}" (claude, codex, cursor, gemini, antigravity)`);
  const file = TARGETS[agent](project);
  const current = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const { settings, changed } = mergeHook(agent, current, hookCommand(agent));
  if (!changed) { process.stdout.write(`unportable hook is already installed in ${file}\n`); return 0; }
  const text = JSON.stringify(settings, null, 2) + '\n';
  process.stdout.write(`${dryRun ? 'Would write' : 'Will write'} ${file}:\n\n${text}\n`);
  if (dryRun) return 0;
  if (!yes) {
    if (!process.stdin.isTTY) { process.stdout.write('Re-run with --yes to write the file.\n'); return 1; }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('Write this file? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (answer !== 'y' && answer !== 'yes') { process.stdout.write('Nothing written.\n'); return 1; }
  }
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) copyFileSync(file, `${file}.bak-unportable`);
  writeFileSync(file, text);
  process.stdout.write(`Installed. ${existsSync(`${file}.bak-unportable`) ? `Backup: ${file}.bak-unportable\n` : ''}`);
  if (agent === 'codex') process.stdout.write('\nCodex runs new hooks only after you trust them: open Codex and run /hooks.\n');
  if (agent === 'antigravity') process.stdout.write('\nAntigravity reads .agents/hooks.json from this workspace; reopen the folder to load it.\n');
  return 0;
}
