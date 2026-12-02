// The compatibility matrix: verified probe results per profile
// (data/matrix.json) with documented expectations (data/probes.txt) as the
// fallback for cells nobody has verified yet.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadProbes, getProbe } from './probes.js';
import { PROFILE_IDS } from './profiles.js';

export const MATRIX_URL = new URL('../data/matrix.json', import.meta.url);

let cache = null;

export function loadMatrix() {
  if (cache) return cache;
  const path = fileURLToPath(MATRIX_URL);
  cache = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { schema: 1, profiles: {} };
  return cache;
}

export function resetMatrixCache() { cache = null; }

/**
 * support(probeId, profile) → {
 *   ok: true | false | null   (null: not applicable, e.g. bash missing),
 *   verified: boolean,
 *   err, out, rc              (verified evidence, when available),
 *   date                      (verification time)
 * }
 */
export function support(probeId, profile) {
  const probe = getProbe(probeId);
  const prof = loadMatrix().profiles?.[profile];
  const r = prof?.results?.[probeId];
  if (r) {
    return { ok: r.na ? null : r.ok, verified: true, err: r.err || '', out: r.out || '', rc: r.rc ?? null, date: prof.meta?.date || prof.date || null, os: prof.meta?.os || null };
  }
  if (probe.requires === 'bash' && profile === 'busybox') return { ok: null, verified: false };
  // Git Bash ships GNU tools, gawk and bash like Fedora; until verified, borrow its expectations.
  const doc = profile === 'gitbash' && !probe.fails.includes('gitbash') ? 'fedora' : profile;
  return { ok: !probe.fails.includes(doc), verified: false };
}

export function profileVerification(profile) {
  const prof = loadMatrix().profiles?.[profile];
  if (!prof) return { verified: false };
  return { verified: true, date: prof.meta?.date || null, os: prof.meta?.os || null, count: Object.keys(prof.results || {}).length };
}

// Writes results from one runner execution into data/matrix.json.
export function saveProfileResults(profile, run, { source = 'local' } = {}) {
  if (!PROFILE_IDS.includes(profile)) throw new Error(`unknown profile "${profile}"`);
  const matrix = loadMatrix();
  matrix.schema = 1;
  matrix.profiles ||= {};
  const { list } = loadProbes();
  const results = {};
  for (const p of list) if (run.results[p.id]) results[p.id] = run.results[p.id];
  matrix.profiles[profile] = { source, meta: run.meta, results };
  writeMatrix(matrix);
  resetMatrixCache();
  return Object.keys(results).length;
}

function writeMatrix(matrix) {
  // One result per line keeps diffs reviewable when CI refreshes a profile.
  const lines = ['{', '  "schema": 1,', '  "profiles": {'];
  const profs = PROFILE_IDS.filter((id) => matrix.profiles[id]);
  profs.forEach((id, i) => {
    const prof = matrix.profiles[id];
    lines.push(`    ${JSON.stringify(id)}: {`);
    lines.push(`      "source": ${JSON.stringify(prof.source || 'local')},`);
    lines.push(`      "meta": ${JSON.stringify(prof.meta || {})},`);
    lines.push('      "results": {');
    const ids = Object.keys(prof.results);
    ids.forEach((pid, j) => {
      lines.push(`        ${JSON.stringify(pid)}: ${JSON.stringify(prof.results[pid])}${j < ids.length - 1 ? ',' : ''}`);
    });
    lines.push('      }');
    lines.push(`    }${i < profs.length - 1 ? ',' : ''}`);
  });
  lines.push('  }', '}');
  writeFileSync(fileURLToPath(MATRIX_URL), lines.join('\n') + '\n');
}

// Compares verified results with documented expectations.
export function expectationDrift() {
  const drift = [];
  const matrix = loadMatrix();
  for (const [profile, prof] of Object.entries(matrix.profiles || {})) {
    for (const p of loadProbes().list) {
      const r = prof.results?.[p.id];
      if (!r || r.na) continue;
      const expected = !p.fails.includes(profile);
      if (r.ok !== expected) drift.push({ profile, id: p.id, expected, actual: r.ok, err: r.err, out: r.out });
    }
  }
  return drift;
}
