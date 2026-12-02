// `unportable check`: files → units → findings.
import { discover, unitsForFile, displayPath } from './sources.js';
import { analyzeSnippet } from './engine.js';
import { getProbe } from './probes.js';
import { support } from './matrix.js';
import { profileLabel, PROFILE_IDS } from './profiles.js';
import { META } from './rules.js';

const ORDER = { error: 0, warning: 1, info: 2 };

export async function checkPaths(paths, { targets, infer = true, minSeverity = 'warning', cwd = process.cwd() } = {}) {
  const files = await discover(paths);
  const findings = [];
  const scanned = [];
  for (const f of files) {
    if (!f.kind) continue;
    let units;
    try { units = await unitsForFile(f.path, f.kind); } catch (e) { scanned.push({ file: displayPath(f.path, cwd), kind: f.kind, error: e.message }); continue; }
    scanned.push({ file: displayPath(f.path, cwd), kind: f.kind, snippets: units.length });
    if (units[0] && fileDisabled(units[0].lineText)) continue;
    const fromPath = infer ? pathPlatform(f.path, cwd) : null;
    if (fromPath?.skip) continue;
    for (const u of units) {
      let unitTargets = infer && u.targets ? u.targets : targets;
      let platformNote = null;
      if (fromPath && !(infer && u.targets)) {
        unitTargets = unitTargets.filter((t) => fromPath.profiles.includes(t));
        platformNote = fromPath.note;
        if (!unitTargets.length) continue;
      }
      const ctx = { shell: u.shell, targets: unitTargets, file: displayPath(u.file, cwd), source: u.kind, label: u.label, map: u.map, lineText: u.lineText, platformNote, inferPlatform: infer && !u.targets };
      const found = await analyzeSnippet(u.src, ctx);
      for (const fp of u.fileProbes || []) {
        const ff = fileFinding(fp, ctx);
        if (ff) found.push(ff);
      }
      for (const x of found) {
        x.inferred = !!(infer && u.targets);
        if (!suppressed(x, u.lineText)) findings.push(x);
      }
    }
  }
  const visible = findings.filter((f) => ORDER[f.severity] <= ORDER[minSeverity]);
  visible.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
  return { findings: visible, hidden: findings.length - visible.length, scanned };
}

// Files under macos/, linux/, ... or named *-darwin.sh only run on that OS.
const PATH_RULES = [
  { re: /^(macos|mac|darwin|osx|ios)$/i, profiles: ['macos'], note: 'macOS-only (path)' },
  { re: /^(linux|debian|ubuntu|deb|rpm|fedora|rhel|centos|alpine|flatpak|snap|appimage|systemd)$/i, profiles: ['gnu', 'uutils', 'busybox', 'fedora'], note: 'Linux-only (path)' },
  { re: /^(windows|win|win32|win64|cygwin|msys|mingw)$/i, profiles: ['gitbash'], note: 'Windows-only (path)' },
  { re: /^(freebsd|openbsd|netbsd|bsd|solaris|illumos|aix)$/i, skip: true },
];
export function pathPlatform(file, cwd = process.cwd()) {
  const rel = displayPath(file, cwd).split(/[\\/]/);
  const tokens = [...rel.slice(0, -1), ...rel[rel.length - 1].replace(/\.[^.]+$/, '').split(/[-_.]/)];
  for (const r of PATH_RULES) if (tokens.some((t) => r.re.test(t))) return r;
  return null;
}

// `# unportable: ignore` (or ignore=rule-a,rule-b) on the line or the line
// above silences a finding; `# unportable: disable` in the first 10 lines
// skips the file.
const IGNORE = /#\s*unportable:\s*ignore(?:=([\w,-]+))?/;
function suppressed(f, lineText) {
  if (!lineText) return false;
  const match = (line) => {
    const m = IGNORE.exec(line || '');
    return !!m && (!m[1] || m[1].split(',').includes(f.rule));
  };
  return match(lineText(f.line)) || (f.line > 1 && /^\s*#/.test(lineText(f.line - 1)) && match(lineText(f.line - 1)));
}

function fileDisabled(lineText) {
  for (let n = 1; n <= 10; n++) if (/#\s*unportable:\s*disable\b/.test(lineText(n) || '')) return true;
  return false;
}

// Findings that belong to the file rather than a command (e.g. a bash shebang
// when Alpine is a target).
function fileFinding({ probe: id, index, length }, ctx) {
  const probe = getProbe(id);
  if (id === 'cmd-bash' && !ctx.targets.includes('busybox')) return null;
  const broken = ctx.targets.filter((t) => (id === 'cmd-bash' ? t === 'busybox' : true)).map((t) => ({ t, s: support(id, t) })).filter((x) => x.s.ok === false);
  if (!broken.length) return null;
  const start = ctx.map(index);
  const end = ctx.map(index + length);
  const meta = META[id] || {};
  return {
    rule: id, title: probe.title, severity: meta.severity || 'error', file: ctx.file, line: start.line, column: start.column, endLine: end.line, endColumn: end.column,
    source: ctx.source, shell: ctx.shell, context: ctx.label, snippet: ctx.lineText(start.line),
    broken: broken.map((x) => ({ target: x.t, profile: x.t, label: profileLabel(x.t), verified: x.s.verified, err: x.s.err || undefined })),
    works: ctx.targets.filter((t) => !broken.some((b) => b.t === t)), fix: meta.fix, note: probe.note,
    fixWorks: meta.fixProbe ? PROFILE_IDS.filter((p) => support(meta.fixProbe, p).ok === true) : null,
  };
}

export async function checkCommand(command, { targets, shell = 'unknown', resolveHere, available } = {}) {
  const lines = command.split('\n');
  const starts = [0];
  for (const l of lines) starts.push(starts[starts.length - 1] + l.length + 1);
  const map = (i) => {
    let ln = 0;
    while (ln + 1 < starts.length - 1 && starts[ln + 1] <= i) ln++;
    return { line: ln + 1, column: i - starts[ln] + 1 };
  };
  return analyzeSnippet(command, { shell, targets, file: '<command>', source: 'command', map, lineText: (n) => lines[n - 1] ?? '', resolveHere, available });
}
