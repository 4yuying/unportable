import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProbes, parseProbes } from '../src/probes.js';
import { META, AVAILABILITY } from '../src/rules.js';
import { loadMatrix, expectationDrift } from '../src/matrix.js';
import { emitRunner, parseRunnerOutput, shQuote } from '../src/probe/emit.js';
import { PROFILE_IDS } from '../src/profiles.js';

test('probe database parses and ids are unique', () => {
  const { list } = loadProbes();
  assert.ok(list.length > 200, `expected 200+ probes, got ${list.length}`);
  assert.equal(new Set(list.map((p) => p.id)).size, list.length);
});

test('every rule and fix points at an existing probe', () => {
  const { byId } = loadProbes();
  for (const [id, meta] of Object.entries(META)) {
    assert.ok(byId.has(id), `META ${id} has no probe`);
    if (meta.fixProbe) assert.ok(byId.has(meta.fixProbe), `fix probe ${meta.fixProbe} (for ${id}) missing`);
  }
  for (const [cmd, a] of Object.entries(AVAILABILITY)) assert.ok(byId.has(a.probe), `availability ${cmd} → ${a.probe} missing`);
});

test('suggested fixes work on every verified platform', () => {
  const matrix = loadMatrix();
  for (const [id, meta] of Object.entries(META)) {
    if (!meta.fixProbe) continue;
    for (const [profile, prof] of Object.entries(matrix.profiles)) {
      const r = prof.results[meta.fixProbe];
      if (r && !r.na) assert.equal(r.ok, true, `fix for ${id} (${meta.fixProbe}) fails on ${profile}: ${r.err}`);
    }
  }
});

test('documented expectations match every verified result', () => {
  const drift = expectationDrift();
  assert.deepEqual(drift.map((d) => `${d.profile}:${d.id}`), [], 'update `fails:` in data/probes.txt to match verified results');
});

test('matrix only contains known probes and profiles', () => {
  const { byId } = loadProbes();
  for (const [profile, prof] of Object.entries(loadMatrix().profiles)) {
    assert.ok(PROFILE_IDS.includes(profile));
    for (const id of Object.keys(prof.results)) assert.ok(byId.has(id), `matrix has unknown probe ${id}`);
  }
});

test('parser rejects malformed probe files', () => {
  assert.throws(() => parseProbes('## x\nfamily: sed\ntitle: t\n'), /missing run/);
  assert.throws(() => parseProbes('## x\nfamily: nope\ntitle: t\nrun: true\n'), /unknown family/);
  assert.throws(() => parseProbes('## x\nfamily: sed\ntitle: t\nrun: true\nfails: windows\n'), /unknown profile/);
  const [p] = parseProbes('## x\nfamily: sed\ntitle: t\nrun: |\n  a\n  b\nout: ""\n');
  assert.equal(p.run, 'a\nb');
  assert.equal(p.out, '');
});

test('emitted runner is valid POSIX sh and runs a probe end to end', () => {
  const probes = parseProbes([
    '## t-ok', 'family: coreutils', 'title: ok', "run: printf 'a\\tb\\n'", 'out: a\\tb', '',
    '## t-quote', 'family: coreutils', 'title: quotes', `run: echo "it's" 'x'`, "out: it's x", '',
    '## t-fail', 'family: coreutils', 'title: fails', 'run: false', '',
  ].join('\n'));
  const dir = mkdtempSync(join(tmpdir(), 'unportable-test-'));
  try {
    const script = join(dir, 'p.sh');
    writeFileSync(script, emitRunner(probes));
    assert.equal(spawnSync('/bin/sh', ['-n', script]).status, 0, 'sh -n must accept the runner');
    const r = spawnSync('/bin/sh', [script], { encoding: 'utf8' });
    const parsed = parseRunnerOutput(r.stdout);
    assert.ok(parsed.complete);
    assert.equal(parsed.results['t-ok'].ok, true);
    assert.equal(parsed.results['t-quote'].ok, true);
    assert.equal(parsed.results['t-fail'].ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shQuote survives single quotes', () => {
  assert.equal(shQuote("a'b"), `'a'\\''b'`);
});

test('probe file with Windows line endings parses the same', () => {
  const [p] = parseProbes('## a\r\nfamily: sed\r\ntitle: t\r\nrun: |\r\n  x\r\n  y\r\n');
  assert.equal(p.run, 'x\ny');
});
