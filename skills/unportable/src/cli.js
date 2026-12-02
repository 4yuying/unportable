import { readFileSync, writeFileSync } from 'node:fs';
import { VERSION } from './version.js';
import { expandTargets, PROFILE_IDS, PROFILES, profileLabel, DEFAULT_TARGETS } from './profiles.js';
import { checkPaths, checkCommand } from './lint.js';
import { formatText, formatJson, formatSarif, formatGithub, c, evidenceLine } from './report.js';
import { loadProbes, getProbe } from './probes.js';
import { support, saveProfileResults, expectationDrift, profileVerification } from './matrix.js';
import { META, AVAILABILITY } from './rules.js';
import { emitRunner, parseRunnerOutput } from './probe/emit.js';
import { runProbes } from './probe/run.js';

const HELP = `unportable ${VERSION} — catch shell commands that only work on your machine

Usage
  unportable [check] [PATH...]        lint scripts, Makefiles, package.json, GitHub Actions, Dockerfiles
  unportable cmd [--here] -- COMMAND  check one command line
  unportable explain ID|COMMAND       show the matrix, evidence and fix (e.g. sed-i-nosuffix, sed)
  unportable matrix [--format md|json] [--family NAME]
  unportable probe [--stock] [--json] [--save PROFILE] [--emit] [--import PROFILE FILE]
  unportable hook claude|codex|cursor|gemini|antigravity   agent hook (reads the tool call on stdin)
  unportable hook install AGENT [--project] [--dry-run]

Options
  --targets LIST     platforms to check: ${PROFILE_IDS.join(', ')}, or aliases linux, ubuntu,
                     alpine, all; prefix with + to add to the default (${DEFAULT_TARGETS.join(',')})
  --no-infer         ignore runs-on / container / FROM and use --targets everywhere
  --format FMT       text (default), json, sarif, github
  --severity LEVEL   lowest severity to report: error, warning (default), info
  --fail-on LEVEL    exit 1 when a finding at or above LEVEL exists (default: warning; none)
  --here             (cmd) check against the tools installed on this machine
  -q, --quiet        one line per finding

Exit codes: 0 clean, 1 findings, 2 usage or internal error.`;

function parseArgv(argv) {
  const opts = { _: [] };
  const takes = new Set(['targets', 'format', 'severity', 'fail-on', 'family', 'save', 'import', 'shell', 'source']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { opts['--'] = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) opts[key] = a.slice(eq + 1);
      else if (takes.has(key)) opts[key] = argv[++i];
      else opts[key] = true;
    } else if (a === '-q') opts.quiet = true;
    else if (a === '-h') opts.help = true;
    else if (a === '-V') opts.version = true;
    else opts._.push(a);
  }
  return opts;
}

const SEV_RANK = { error: 0, warning: 1, info: 2, none: 99 };

function exitFor(findings, failOn) {
  if (failOn === 'none') return 0;
  return findings.some((f) => SEV_RANK[f.severity] <= SEV_RANK[failOn]) ? 1 : 0;
}

function output(result, opts, targets) {
  const fmt = opts.format || 'text';
  if (fmt === 'json') return formatJson(result, { targets });
  if (fmt === 'sarif') return formatSarif(result);
  if (fmt === 'github') return formatGithub(result);
  if (fmt === 'text') return formatText(result, { targets, quiet: opts.quiet });
  throw new Error(`unknown format "${fmt}"`);
}

async function cmdCheck(opts) {
  const targets = expandTargets(opts.targets);
  const paths = opts._.length ? opts._ : ['.'];
  const severity = opts.severity || 'warning';
  if (!(severity in SEV_RANK)) throw new Error(`unknown severity "${severity}"`);
  const result = await checkPaths(paths, { targets, infer: !opts['no-infer'], minSeverity: severity });
  const text = output(result, opts, targets);
  if (text) process.stdout.write(text + '\n');
  return exitFor(result.findings, opts['fail-on'] || 'warning');
}

async function cmdCommand(opts) {
  const command = (opts['--'] || opts._).join(' ');
  if (!command.trim()) throw new Error('usage: unportable cmd [--here] -- COMMAND');
  let targets;
  let resolveHere;
  let available;
  if (opts.here) {
    const { detectHere } = await import('./hook/detect.js');
    const here = detectHere();
    resolveHere = here.resolve;
    available = here.available;
    targets = ['here'];
  } else targets = expandTargets(opts.targets);
  const findings = await checkCommand(command, { targets, shell: opts.shell || 'unknown', resolveHere, available });
  const result = { findings: findings.filter((f) => SEV_RANK[f.severity] <= SEV_RANK[opts.severity || 'warning']) };
  process.stdout.write(output(result, opts, targets) + '\n');
  return exitFor(result.findings, opts['fail-on'] || 'warning');
}

function cell(ok, verified) {
  if (ok === null) return 'n/a';
  const mark = ok ? '✓' : '✗';
  return verified ? mark : `${mark}?`;
}

function cmdExplain(opts) {
  const q = opts._[0];
  if (!q) throw new Error('usage: unportable explain ID|COMMAND');
  const { list, byId } = loadProbes();
  let probes = byId.has(q) ? [byId.get(q)] : list.filter((p) => p.id.startsWith(q + '-') || p.id === `cmd-${q}` || AVAILABILITY[q]?.probe === p.id);
  if (!probes.length) probes = list.filter((p) => p.id.includes(q) || p.title.includes(q));
  if (!probes.length) throw new Error(`nothing known about "${q}"`);
  const out = [];
  for (const p of probes) {
    const meta = META[p.id] || {};
    out.push(`${c.bold(p.title)}  ${c.cyan(p.id)}`);
    if (p.note) out.push(`  ${p.note}`);
    out.push(`  ${c.dim('probe:')} ${p.run.split('\n').join(c.dim(' ⏎ '))}`);
    for (const prof of PROFILE_IDS) {
      const s = support(p.id, prof);
      const mark = s.ok === null ? c.dim('n/a') : s.ok ? c.green('✓') : c.red('✗');
      const ev = s.verified ? c.dim(`verified${s.os ? ` on ${s.os}` : ''}${s.err ? ` — ${s.err.slice(0, 100)}` : ''}`) : c.dim('documented, not yet verified');
      out.push(`  ${mark} ${profileLabel(prof).padEnd(18)} ${ev}`);
    }
    if (meta.fix) out.push(`  ${c.green('fix')} ${meta.fix}${meta.fixProbe ? c.dim(` (fix probe ${meta.fixProbe})`) : ''}`);
    out.push('');
  }
  process.stdout.write(out.join('\n'));
  return 0;
}

function cmdMatrix(opts) {
  const fmt = opts.format || 'text';
  let { list } = loadProbes();
  if (opts.family) list = list.filter((p) => p.family === opts.family);
  if (fmt === 'json') {
    const rows = list.map((p) => ({ id: p.id, family: p.family, title: p.title, results: Object.fromEntries(PROFILE_IDS.map((t) => [t, support(p.id, t)])) }));
    process.stdout.write(JSON.stringify({ version: VERSION, profiles: Object.fromEntries(PROFILE_IDS.map((t) => [t, { ...PROFILES[t], ...profileVerification(t) }])), probes: rows }, null, 2) + '\n');
    return 0;
  }
  if (fmt === 'md' || fmt === 'markdown') {
    process.stdout.write(matrixMarkdown(list));
    return 0;
  }
  const out = [`${'probe'.padEnd(32)} ${PROFILE_IDS.map((t) => profileLabel(t).slice(0, 18).padEnd(19)).join('')}`];
  for (const p of list) out.push(`${p.id.padEnd(32)} ${PROFILE_IDS.map((t) => { const s = support(p.id, t); return cell(s.ok, s.verified).padEnd(19); }).join('')}`);
  out.push('', c.dim('✓ works  ✗ fails or differs  ? documented, not yet verified  n/a not applicable'));
  out.push(c.dim(`evidence: ${evidenceLine(PROFILE_IDS)}`));
  process.stdout.write(out.join('\n') + '\n');
  return 0;
}

export function matrixMarkdown(list = loadProbes().list) {
  const lines = [];
  lines.push('# Shell portability matrix', '');
  lines.push('Generated by `unportable matrix --format md`. Each row is a probe from [`data/probes.txt`](../data/probes.txt): a tiny shell test run on every platform.', '');
  lines.push('✓ works · ✗ fails or behaves differently · ✓? / ✗? documented, not yet verified · n/a not applicable', '');
  lines.push('| Platform | Userland | Evidence |', '| --- | --- | --- |');
  for (const t of PROFILE_IDS) {
    const v = profileVerification(t);
    lines.push(`| ${profileLabel(t)} | ${PROFILES[t].detail} | ${v.verified ? `verified ${String(v.date).slice(0, 10)}${v.os ? ` on ${v.os}` : ''}` : 'documented'} |`);
  }
  const families = [...new Set(list.map((p) => p.family))];
  const names = { sed: 'sed', grep: 'grep', find: 'find', xargs: 'xargs', coreutils: 'coreutils (date, stat, cp, ls, ...)', awk: 'awk', tar: 'tar', getopt: 'getopt', avail: 'Commands that may be missing', sh: '/bin/sh dialect (Makefiles, npm scripts, Dockerfile RUN)', bash: 'bash versions (macOS /bin/bash is 3.2)' };
  for (const fam of families) {
    lines.push('', `## ${names[fam] || fam}`, '');
    lines.push(`| Probe | ${PROFILE_IDS.map(profileLabel).join(' | ')} |`);
    lines.push(`| --- | ${PROFILE_IDS.map(() => ':---:').join(' | ')} |`);
    for (const p of list.filter((x) => x.family === fam)) {
      const cells = PROFILE_IDS.map((t) => { const s = support(p.id, t); return cell(s.ok, s.verified); });
      lines.push(`| <a id="${p.id}"></a>${p.title.replace(/\|/g, '\\|')} | ${cells.join(' | ')} |`);
    }
  }
  return lines.join('\n') + '\n';
}

async function cmdProbe(opts) {
  if (opts.emit) {
    process.stdout.write(emitRunner(loadProbes().list));
    return 0;
  }
  if (opts.import) {
    const profile = opts.import;
    const file = opts._[0];
    if (!file) throw new Error('usage: unportable probe --import PROFILE RESULTS.tsv');
    const run = parseRunnerOutput(readFileSync(file, 'utf8'));
    if (!run.complete) throw new Error(`${file}: runner output is incomplete`);
    const n = saveProfileResults(profile, run, { source: opts.source || 'ci' });
    process.stdout.write(`saved ${n} results for ${profileLabel(profile)} (${run.meta.os || 'unknown OS'})\n`);
    return 0;
  }
  const run = runProbes({ stock: !!opts.stock });
  if (!run.complete) throw new Error(`probe run incomplete:\n${run.stderr}`);
  if (opts.save) {
    const n = saveProfileResults(opts.save, run, { source: 'local' });
    process.stdout.write(`saved ${n} results for ${profileLabel(opts.save)}\n`);
  }
  if (opts.json) { process.stdout.write(JSON.stringify(run, null, 2) + '\n'); return 0; }
  const { list } = loadProbes();
  const failed = list.filter((p) => run.results[p.id]?.ok === false);
  process.stdout.write(`${run.meta.os || 'this machine'}: ${list.length - failed.length}/${list.length} probes behave as GNU-intended; ${failed.length} differ\n`);
  for (const p of failed) process.stdout.write(`  ${c.red('✗')} ${p.id.padEnd(30)} ${c.dim(run.results[p.id].err || run.results[p.id].out || '')}\n`);
  if (opts.save) {
    const drift = expectationDrift().filter((d) => d.profile === opts.save);
    if (drift.length) process.stdout.write(`\n${drift.length} result(s) differ from documented expectations in data/probes.txt:\n${drift.map((d) => `  ${d.id}: expected ${d.expected ? 'ok' : 'fail'}, got ${d.actual ? 'ok' : 'fail'}`).join('\n')}\n`);
  }
  return 0;
}

async function cmdHook(opts) {
  const sub = opts._[0];
  if (sub === 'install') {
    const { installHook } = await import('./hook/install.js');
    return installHook(opts._[1] || 'claude', { project: !!opts.project, dryRun: !!opts['dry-run'], yes: !!opts.yes });
  }
  const { runHook } = await import('./hook/hook.js');
  return runHook(sub || 'claude', opts);
}

export async function main(argv) {
  const opts = parseArgv(argv);
  if (opts.version) { process.stdout.write(`${VERSION}\n`); return 0; }
  if (opts.help) { process.stdout.write(HELP + '\n'); return 0; }
  const commands = { check: cmdCheck, cmd: cmdCommand, explain: cmdExplain, matrix: cmdMatrix, probe: cmdProbe, hook: cmdHook, help: () => { process.stdout.write(HELP + '\n'); return 0; } };
  const name = Object.hasOwn(commands, opts._[0]) ? opts._.shift() : 'check';
  return commands[name](opts);
}

export function writeFile(path, text) { writeFileSync(path, text); }
