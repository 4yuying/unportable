// Analyzes shell snippets for a set of target profiles and produces findings
// backed by the compatibility matrix.
import { getParser, extract } from './shell.js';
import { makeView } from './options.js';
import { matchCommand, META, appliesTo } from './rules.js';
import { getProbe } from './probes.js';
import { support } from './matrix.js';
import { PROFILE_IDS, profileLabel } from './profiles.js';

// Features that are about utilities, not the shell dialect.
const UTILITY_FEATURES = new Set(['wc-l-padding']);
// Profiles whose /bin/sh has no bash extensions at all.
const POSIX_SH = new Set(['gnu', 'uutils', 'busybox']);

function featureApplies(probe, shell) {
  if (UTILITY_FEATURES.has(probe.id)) return true;
  if (shell === 'sh') return probe.family === 'sh' || probe.family === 'bash';
  if (shell === 'bash') return probe.family === 'bash';
  return false;
}

// Support of one probe on one target. `target` is a profile id, or the
// special 'here' resolved through ctx.resolveHere(family).
function cell(probe, target, ctx, cmdName) {
  // On a real machine, "is this command installed?" is answered by PATH.
  if (target === 'here' && probe.family === 'avail' && ctx.available && cmdName) {
    const present = ctx.available(probe.id === 'cmd-bash' ? 'bash' : cmdName);
    return { ok: present, verified: true, profile: 'here', err: present ? undefined : `${cmdName}: command not found` };
  }
  const profile = target === 'here' ? ctx.resolveHere(probe.family) : target;
  if (!profile) return { ok: null, verified: false };
  // A bash feature used in /bin/sh: dash/ash simply do not have it.
  if (probe.family === 'bash' && ctx.shell === 'sh' && POSIX_SH.has(profile)) {
    return { ok: false, verified: false, profile, err: `${profile === 'busybox' ? 'ash' : 'dash'} (/bin/sh) has no bash extensions` };
  }
  return { ...support(probe.id, profile), profile };
}

function lineCol(map, index) {
  return map(index);
}

export function defaultSeverity(probeId) {
  return META[probeId]?.severity || 'error';
}

/**
 * ctx = {
 *   shell:   'sh' | 'bash' | 'zsh' | 'unknown',
 *   targets: ['macos', ...]  or ['here'],
 *   file, source, label,       (for reporting)
 *   map(index) → { line, column }  (snippet index → file position, 1-based)
 *   lineText(line) → string,
 *   resolveHere(family) → profile id   (hook mode)
 * }
 */
export async function analyzeSnippet(src, ctx) {
  const parser = await getParser();
  const tree = parser.parse(src);
  const findings = [];
  try {
    const { commands, features, nested, platformHints } = extract(tree.rootNode);
    if (ctx.inferPlatform && !ctx.platformNote) {
      const { mac, linux } = platformHints;
      if (mac.length && !linux.length) {
        ctx = { ...ctx, targets: ctx.targets.filter((t) => t === 'macos'), platformNote: `macOS-only: uses ${mac.slice(0, 3).join(', ')}` };
      } else if (linux.length && !mac.length) {
        ctx = { ...ctx, targets: ctx.targets.filter((t) => t !== 'macos' && t !== 'gitbash'), platformNote: `Linux-only: uses ${linux.slice(0, 3).join(', ')}` };
      }
      if (!ctx.targets.length) return [];
    }
    const raw = [];
    for (const cmd of commands) {
      for (const m of matchCommand(cmd, makeView(cmd))) raw.push({ ...m, cmdName: cmd.name, via: cmd.via, guard: cmd.guard });
    }
    for (const f of features) {
      const probe = getProbe(f.feature);
      if (featureApplies(probe, ctx.shell)) raw.push({ probe: f.feature, node: f.node, guard: f.guard });
    }
    for (const r of raw) {
      const f = evaluate(r, ctx);
      if (f) findings.push(f);
    }
    for (const n of nested) {
      const base = n.node.startIndex + (n.quoted ? 1 : 0);
      const sub = await analyzeSnippet(n.src, {
        ...ctx,
        shell: n.shell || ctx.shell,
        guard: mergeGuard(ctx.guard, n.guard),
        map: (i) => ctx.map(base + Math.min(i, n.src.length)),
      });
      findings.push(...sub);
    }
  } finally {
    tree.delete();
  }
  return dedupe(findings);
}

export function mergeGuard(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  let profiles = null;
  if (a.profiles && b.profiles) profiles = new Set([...a.profiles].filter((p) => b.profiles.has(p)));
  else profiles = a.profiles || b.profiles;
  return { profiles, has: new Set([...(a.has || []), ...(b.has || [])]) };
}

function evaluate(r, ctx) {
  const probe = getProbe(r.probe);
  const limit = appliesTo(r.probe, r.cmdName);
  const g = mergeGuard(ctx.guard, r.guard);
  // `if command -v X ...; then X ...` — availability is already handled.
  if (g?.has?.size && probe.family === 'avail' && r.cmdName && g.has.has(r.cmdName)) return null;
  let targets = ctx.targets.filter((t) => t === 'here' || !limit || limit.includes(t));
  // Only judge the platforms that can reach this code (uname / --version guards).
  if (g?.profiles) targets = targets.filter((t) => g.profiles.has(t === 'here' ? (ctx.resolveHere?.('avail') ?? t) : t));
  if (!targets.length) return null;
  const cells = targets.map((t) => ({ target: t, ...cell(probe, t, ctx, r.cmdName) }));
  const broken = cells.filter((c) => c.ok === false);
  if (!broken.length) return null;
  const works = cells.filter((c) => c.ok === true);
  const start = lineCol(ctx.map, r.node.startIndex);
  const end = lineCol(ctx.map, r.node.endIndex);
  const meta = META[r.probe] || {};
  let fixWorks = null;
  if (meta.fixProbe) {
    fixWorks = PROFILE_IDS.filter((p) => support(meta.fixProbe, p).ok === true);
  }
  return {
    rule: r.probe,
    title: probe.title,
    severity: meta.severity || 'error',
    file: ctx.file,
    line: start.line,
    column: start.column,
    endLine: end.line,
    endColumn: end.column,
    source: ctx.source,
    shell: ctx.shell,
    context: [ctx.label, ctx.platformNote].filter(Boolean).join(' · ') || null,
    via: r.via?.length ? r.via : undefined,
    detail: r.detail || undefined,
    snippet: ctx.lineText ? ctx.lineText(start.line) : undefined,
    broken: broken.map((c) => ({ target: c.target, profile: c.profile, label: c.target === 'here' ? 'this machine' : profileLabel(c.target), verified: c.verified, err: c.err || undefined })),
    works: works.map((c) => c.target),
    fix: meta.fix,
    fixProbe: meta.fixProbe,
    fixWorks,
    note: probe.note,
  };
}

function dedupe(findings) {
  const seen = new Set();
  return findings.filter((f) => {
    const k = `${f.rule}:${f.line}:${f.column}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Position helpers for whole files.
export function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return {
    pos(index) {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= index) lo = mid; else hi = mid - 1;
      }
      return { line: lo + 1, column: index - starts[lo] + 1 };
    },
    line(n) {
      const s = starts[n - 1];
      if (s === undefined) return '';
      const e = n < starts.length ? starts[n] - 1 : text.length;
      return text.slice(s, e);
    },
  };
}
