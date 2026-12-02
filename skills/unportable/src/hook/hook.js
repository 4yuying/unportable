// Agent hooks: inspect the shell command an agent is about to run and block
// it, with the portable rewrite, when it will fail or misbehave on THIS
// machine. Fail-open: any internal problem lets the command through.
import { checkCommand } from '../lint.js';
import { detectHere } from './detect.js';
import { profileLabel } from '../profiles.js';

// Cheap pre-filter so most commands never load the parser.
const INTERESTING = /\b(sed|grep|egrep|fgrep|find|xargs|date|stat|readlink|realpath|base64|mktemp|sort|head|tail|ls|cp|mv|ln|install|chmod|chown|touch|wc|cut|split|awk|gawk|tar|getopt|timeout|tac|shuf|numfmt|nproc|stdbuf|sha\d*sum|md5sum|md5|shasum|setsid|flock|getent|free|pidof|ip|ss|xdg-open|watch|wget|ldd|pbcopy|pbpaste|open|ditto|jot|python|bash|sh|rm|mkdir|cat|echo|source|sw_vers|defaults|launchctl|osascript|g(?:sed|date|timeout|readlink|stat|find|xargs|sort|head|tail|cp|mv|ln|ls|mktemp|base64|realpath|nproc|shuf|tac|numfmt|du|touch|cut|wc|split|grep|tar|stdbuf|sha256sum|md5sum))\b/;

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    if (process.stdin.isTTY) { resolve(''); return; }
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

export function extractCommand(data) {
  const ti = data.tool_input || data.toolInput || data.input || {};
  // Antigravity sends {"toolCall": {"name": "run_command", "args": {"CommandLine": "..."}}}
  const ag = data.toolCall?.args || {};
  const cmd = ti.command ?? ti.cmd ?? ag.CommandLine ?? ag.command ?? data.CommandLine ?? data.command;
  return typeof cmd === 'string' ? cmd : null;
}

export function describeMachine(here) {
  const f = here.families;
  const bits = [];
  if (f.sed) bits.push(`sed=${f.sed === 'macos' ? 'BSD' : f.sed}`);
  if (f.coreutils) bits.push(`coreutils=${f.coreutils === 'macos' ? 'BSD' : f.coreutils}`);
  if (f.awk) bits.push(`awk=${{ macos: 'BWK awk', gnu: 'mawk', fedora: 'gawk', busybox: 'BusyBox' }[f.awk] || f.awk}`);
  if (f.bash) bits.push(`bash=${f.bash === 'macos' ? '3.2' : '≥4.4'}`);
  return `${here.platform ? profileLabel(here.platform) : process.platform} (${bits.join(', ')})`;
}

export function formatReason(findings, here) {
  const lines = [`unportable: this command will not work as intended on this machine — ${describeMachine(here)}.`];
  for (const f of findings.slice(0, 5)) {
    const ev = f.broken[0]?.err ? ` (verified here: ${f.broken[0].err.slice(0, 120)})` : '';
    lines.push(`• ${f.title}${ev}.`);
    if (f.fix) lines.push(`  Portable fix: ${f.fix}`);
  }
  if (findings.length > 5) lines.push(`• …and ${findings.length - 5} more.`);
  lines.push('Rewrite the command for this machine (or use the portable form) and run it again.');
  return lines.join('\n');
}

export async function evaluateCommand(command, { here = detectHere() } = {}) {
  const findings = await checkCommand(command, { targets: ['here'], shell: 'unknown', resolveHere: here.resolve, available: here.available });
  return { findings: findings.filter((f) => f.severity !== 'info'), here };
}

const AGENTS = new Set(['claude', 'codex', 'cursor', 'gemini', 'antigravity', 'generic']);

export async function runHook(agent, opts = {}) {
  // A misconfigured hook must never block the agent: warn and let commands run.
  if (!AGENTS.has(agent)) {
    process.stderr.write(`unportable: unknown hook agent "${agent}" (claude, codex, cursor, gemini, antigravity, generic); allowing the command\n`);
    return 0;
  }
  try {
    const raw = await readStdin();
    let data = {};
    try { data = JSON.parse(raw || '{}'); } catch { return 0; }
    const command = extractCommand(data);
    if (!command || !INTERESTING.test(command)) return 0;
    const { findings, here } = await evaluateCommand(command);
    if (!findings.length) return 0;
    const reason = formatReason(findings, here);
    const mode = opts.mode || process.env.UNPORTABLE_HOOK_MODE || 'deny';
    // Codex uses the same PreToolUse contract as Claude Code.
    if (agent === 'claude' || agent === 'codex') {
      const out = mode === 'warn'
        ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'unportable: allowed with a warning', additionalContext: reason } }
        : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: mode === 'ask' ? 'ask' : 'deny', permissionDecisionReason: reason } };
      process.stdout.write(JSON.stringify(out) + '\n');
      return 0;
    }
    if (agent === 'cursor') {
      // Cursor documents exit code 2 as "deny"; both key casings are sent
      // because published examples disagree.
      process.stdout.write(JSON.stringify({ permission: 'deny', agent_message: reason, agentMessage: reason, user_message: 'unportable blocked a command that would fail on this machine', userMessage: 'unportable blocked a command that would fail on this machine' }) + '\n');
      return 2;
    }
    if (agent === 'antigravity') {
      // allow_tool is kept for older Antigravity hook contracts.
      process.stdout.write(JSON.stringify({ decision: 'deny', reason, allow_tool: false }) + '\n');
      return 0;
    }
    if (agent === 'gemini') {
      process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\n');
      return 0;
    }
    // generic: print the reason, exit 2
    process.stderr.write(reason + '\n');
    return 2;
  } catch (err) {
    if (process.env.UNPORTABLE_DEBUG) process.stderr.write(`unportable hook error: ${err.stack}\n`);
    return 0;
  }
}
