// Output formats: text (default), json, sarif, github.
import { VERSION } from './version.js';
import { PROFILE_IDS, profileLabel } from './profiles.js';
import { profileVerification } from './matrix.js';

const useColor = () => {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return process.stdout.isTTY;
};
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = { red: paint('31'), yellow: paint('33'), green: paint('32'), cyan: paint('36'), dim: paint('2'), bold: paint('1') };

const SEV = { error: (s) => c.red(s), warning: (s) => c.yellow(s), info: (s) => c.dim(s) };

export function evidenceLine(targets) {
  const parts = [];
  const unverified = [];
  for (const t of targets) {
    const v = profileVerification(t);
    if (v.verified) parts.push(`${profileLabel(t)} verified ${String(v.date).slice(0, 10)}${v.os ? ` (${v.os})` : ''}`);
    else unverified.push(profileLabel(t));
  }
  if (unverified.length) parts.push(`${unverified.join(', ')}: documented, not yet verified`);
  return parts.join('; ');
}

function brokenText(b) {
  const tag = b.verified ? '' : c.dim(' (documented)');
  const err = b.err ? c.dim(` · probe: ${b.err.length > 100 ? b.err.slice(0, 97) + '...' : b.err}`) : '';
  return `${b.label}${tag}${err}`;
}

export function formatText(result, { targets, quiet = false } = {}) {
  const out = [];
  let lastFile = null;
  for (const f of result.findings) {
    if (f.file !== lastFile) {
      if (lastFile !== null) out.push('');
      out.push(c.bold(f.file));
      lastFile = f.file;
    }
    const where = `${f.line}:${f.column}`.padEnd(7);
    out.push(`  ${where} ${SEV[f.severity](f.severity.padEnd(7))} ${f.title}  ${c.cyan(f.rule)}`);
    if (quiet) continue;
    const ctx = [f.context, f.via ? `via ${f.via.join(' → ')}` : null, f.detail].filter(Boolean).join(' · ');
    if (ctx) out.push(`          ${c.dim(ctx)}`);
    if (f.snippet !== undefined) out.push(`          ${c.dim('│')} ${f.snippet.trim().slice(0, 140)}`);
    for (const b of f.broken) out.push(`          ${c.red('✗')} ${brokenText(b)}`);
    if (f.works?.length) out.push(`          ${c.green('✓')} ${f.works.map((t) => (t === 'here' ? 'this machine' : profileLabel(t))).join(' · ')}`);
    if (f.fix) {
      let fx = `          ${c.green('fix')} ${f.fix}`;
      if (f.fixWorks?.length) fx += c.dim(f.fixWorks.length === PROFILE_IDS.length ? '  (verified fix: works on all platforms)' : `  (fix works on ${f.fixWorks.map(profileLabel).join(', ')})`);
      out.push(fx);
    }
  }
  const s = summarize(result.findings);
  if (out.length) out.push('');
  const files = new Set(result.findings.map((f) => f.file)).size;
  if (result.findings.length) {
    out.push(`${c.red('✗')} ${s.total} problem${s.total === 1 ? '' : 's'} (${s.error} error${s.error === 1 ? '' : 's'}, ${s.warning} warning${s.warning === 1 ? '' : 's'}${s.info ? `, ${s.info} info` : ''}) in ${files} file${files === 1 ? '' : 's'}`);
  } else {
    out.push(`${c.green('✓')} no portability problems found${result.scanned ? ` in ${result.scanned.length} file${result.scanned.length === 1 ? '' : 's'}` : ''}`);
  }
  if (targets) out.push(c.dim(`  targets: ${targets.map((t) => (t === 'here' ? 'this machine' : profileLabel(t))).join(', ')}${result.findings.some((f) => f.inferred) ? ' (narrowed per file from runs-on / FROM)' : ''}`));
  if (targets && !targets.includes('here')) out.push(c.dim(`  evidence: ${evidenceLine(targets)}`));
  if (result.hidden) out.push(c.dim(`  ${result.hidden} info-level note${result.hidden === 1 ? '' : 's'} hidden (--severity info to show)`));
  return out.join('\n');
}

export function summarize(findings) {
  const s = { total: findings.length, error: 0, warning: 0, info: 0 };
  for (const f of findings) s[f.severity]++;
  return s;
}

export function formatJson(result, { targets } = {}) {
  const evidence = {};
  for (const t of targets || []) if (t !== 'here') evidence[t] = profileVerification(t);
  return JSON.stringify({ tool: 'unportable', version: VERSION, targets, summary: summarize(result.findings), evidence, scanned: result.scanned, findings: result.findings }, null, 2);
}

export function formatSarif(result) {
  const rules = new Map();
  for (const f of result.findings) {
    if (!rules.has(f.rule)) rules.set(f.rule, { id: f.rule, name: f.rule, shortDescription: { text: f.title }, help: { text: f.fix ? `Fix: ${f.fix}` : f.title }, helpUri: `https://github.com/4yuying/unportable/blob/main/docs/matrix.md#${f.rule}` });
  }
  const level = { error: 'error', warning: 'warning', info: 'note' };
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'unportable', version: VERSION, informationUri: 'https://github.com/4yuying/unportable', rules: [...rules.values()] } },
      results: result.findings.map((f) => ({
        ruleId: f.rule,
        level: level[f.severity],
        message: { text: `${f.title}: fails on ${f.broken.map((b) => b.label).join(', ')}.${f.fix ? ` Fix: ${f.fix}` : ''}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: f.file.split('\\').join('/') }, region: { startLine: f.line, startColumn: f.column, endLine: f.endLine, endColumn: f.endColumn } } }],
      })),
    }],
  }, null, 2);
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function formatGithub(result) {
  return result.findings.map((f) => {
    const kind = f.severity === 'info' ? 'notice' : f.severity;
    const msg = `${f.title} — fails on ${f.broken.map((b) => b.label).join(', ')}${f.fix ? `. Fix: ${f.fix}` : ''}`;
    return `::${kind} file=${escProp(f.file)},line=${f.line},col=${f.column},endLine=${f.endLine},endColumn=${f.endColumn},title=${escProp(`unportable ${f.rule}`)}::${esc(msg)}`;
  }).join('\n');
}
