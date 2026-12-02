import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { checkPaths } from '../src/lint.js';
import { imageProfile, runnerProfiles, shebangShell } from '../src/sources.js';

const TARGETS = ['macos', 'gnu', 'uutils'];

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'unportable-src-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const summary = (r) => r.findings.map((f) => `${f.file.split('/').pop()}:${f.line}:${f.column}:${f.rule}`);

test('Makefile recipes run under /bin/sh with make syntax removed', async () => {
  const dir = project({
    Makefile: 'SED := gsed\nV = $(shell date)\n\nall: build\n\tsource .env && echo $$HOME\n\t@$(SED) -i s/a/b/ f\n\techo "$(V)" | sed -i s/x/y/ g\n',
  });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    const s = summary(r);
    assert.ok(s.includes('Makefile:5:2:sh-source'), s.join('\n'));
    assert.ok(s.includes('Makefile:6:3:cmd-gsed'), s.join('\n'));
    assert.ok(s.some((x) => x.startsWith('Makefile:7:') && x.endsWith('sed-i-nosuffix')), s.join('\n'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SHELL := bash switches the Makefile dialect', async () => {
  const dir = project({ Makefile: 'SHELL := /bin/bash\nall:\n\tsource .env\n' });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('package.json scripts map back to the exact JSON position', async () => {
  const dir = project({ 'package.json': '{\n  "scripts": {\n    "x": "echo \\"go\\" && sed -i s/a/b/ f"\n  }\n}\n' });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), ['package.json:3:30:sed-i-nosuffix']);
    assert.equal(r.findings[0].context, 'npm script "x"');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GitHub Actions: matrix runners, containers, shells and expressions', async () => {
  const wf = [
    'on: push',
    'jobs:',
    '  linux:',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    '      - run: sed -i "s/v=.*/v=${{ github.sha }}/" f',
    '  both:',
    '    strategy:',
    '      matrix:',
    '        os: [ubuntu-latest, macos-15]',
    '    runs-on: ${{ matrix.os }}',
    '    steps:',
    '      - name: Edit',
    '        run: |',
    '          echo start',
    '          sed -i s/a/b/ f',
    '      - shell: pwsh',
    '        run: sed -i s/a/b/ f',
    '  alpine:',
    '    runs-on: ubuntu-latest',
    '    container: { image: "alpine:3.22" }',
    '    steps:',
    '      - run: grep -P x f',
  ].join('\n');
  const dir = project({ '.github/workflows/ci.yml': wf });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), ['ci.yml:16:15:sed-i-nosuffix', 'ci.yml:23:19:grep-P']);
    assert.deepEqual(r.findings[0].broken.map((b) => b.target), ['macos']);
    assert.match(r.findings[0].context, /job "both" step "Edit"/);
    assert.deepEqual(r.findings[1].broken.map((b) => b.target), ['busybox']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GitHub Actions container jobs default to sh and respect shell overrides', async () => {
  const wf = [
    'jobs:',
    '  host:',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    '      - run: source /etc/profile',
    '  container:',
    '    runs-on: ubuntu-24.04',
    '    container: debian:bookworm',
    '    steps:',
    '      - run: source /etc/profile',
    '      - shell: bash',
    '        run: source /etc/profile',
    '  custom:',
    '    runs-on: ubuntu-24.04',
    '    container: ghcr.io/example/custom-image',
    '    steps:',
    '      - run: source /etc/profile',
    '  default_bash:',
    '    runs-on: ubuntu-24.04',
    '    container: debian:bookworm',
    '    defaults:',
    '      run:',
    '        shell: bash',
    '    steps:',
    '      - run: source /etc/profile',
  ].join('\n');
  const dir = project({ '.github/workflows/ci.yml': wf });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), ['ci.yml:10:14:sh-source', 'ci.yml:17:14:sh-source']);
    assert.deepEqual(r.findings.map((f) => f.shell), ['sh', 'sh']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GitHub Actions block scalars report physical lines and columns', async () => {
  const wf = [
    'jobs:',
    '  mac:',
    '    runs-on: macos-15',
    '    steps:',
    '      - run: >-',
    '          echo start &&',
    '          sed -i s/a/b/ f &&',
    '          sed -i s/a/b/ f',
    '      - run: >2-',
    '            echo start &&',
    '          sed -i s/a/b/ f',
    '      - run: |-',
    '          echo start',
    '',
    '            sed -i s/a/b/ f',
  ].join('\r\n');
  const dir = project({ '.github/workflows/ci.yml': wf });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), [
      'ci.yml:7:15:sed-i-nosuffix', 'ci.yml:8:15:sed-i-nosuffix',
      'ci.yml:11:15:sed-i-nosuffix', 'ci.yml:15:17:sed-i-nosuffix',
    ]);
    assert.deepEqual(r.findings.map((f) => f.endColumn), [17, 17, 17, 19]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Dockerfile stages use their base image', async () => {
  const df = [
    'FROM alpine:3.22 AS a',
    'RUN grep -P x f && \\',
    '    # a comment Docker strips',
    '    readlink -e .',
    'FROM debian:bookworm-slim',
    'RUN source /etc/profile',
    'FROM a',
    'RUN xargs -d "\\n" echo < f',
    'SHELL ["/bin/bash", "-c"]',
    'RUN source /etc/profile',
  ].join('\n');
  const dir = project({ Dockerfile: df });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r), ['Dockerfile:2:10:grep-P', 'Dockerfile:4:14:readlink-e', 'Dockerfile:6:5:sh-source', 'Dockerfile:8:11:xargs-d']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scripts: shebang decides the dialect; non-shell files are skipped', async () => {
  const dir = project({
    'a.sh': '#!/bin/sh\n[[ -n "$x" ]] && echo ok\n',
    'b.sh': '#!/usr/bin/env bash\n[[ -n "$x" ]] && echo ok\n',
    'tool': '#!/usr/bin/env python3\nimport os\n',
    'run': '#!/bin/bash\ndeclare -A m\n',
  });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(summary(r).sort(), ['a.sh:2:1:sh-double-bracket', 'run:2:9:bash-assoc-array']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('image and runner names map to profiles', () => {
  assert.equal(imageProfile('alpine:3.22'), 'busybox');
  assert.equal(imageProfile('node:22-alpine'), 'busybox');
  assert.equal(imageProfile('python:3.13-slim'), 'gnu');
  assert.equal(imageProfile('ubuntu:24.04'), 'gnu');
  assert.equal(imageProfile('ubuntu:26.04'), 'uutils');
  assert.equal(imageProfile('ubuntu'), 'uutils');
  assert.equal(imageProfile('registry.access.redhat.com/ubi9/ubi-minimal'), 'fedora');
  assert.equal(imageProfile('gcr.io/distroless/static'), 'none');
  assert.equal(imageProfile('${BASE_IMAGE}'), null);
  assert.deepEqual(runnerProfiles('macos-15'), ['macos']);
  assert.deepEqual(runnerProfiles('ubuntu-26.04'), ['uutils']);
  assert.equal(runnerProfiles('self-hosted'), null);
  assert.equal(shebangShell('#!/usr/bin/env -S bash -e').shell, 'bash');
  assert.equal(shebangShell('#!/bin/dash').shell, 'sh');
  assert.equal(shebangShell('#!/usr/bin/env node').shell, null);
});

test('Windows runners: bash steps are Git Bash, default steps are PowerShell', async () => {
  const wf = ['on: push', 'jobs:', '  w:', '    runs-on: windows-latest', '    steps:', '      - run: sed -i "" s/a/b/ f', '      - shell: bash', '        run: sed -i "" s/a/b/ f'].join('\n');
  const dir = project({ '.github/workflows/w.yml': wf });
  try {
    const r = await checkPaths([dir], { targets: TARGETS });
    assert.deepEqual(r.findings.map((f) => `${f.line}:${f.rule}:${f.broken.map((b) => b.target)}`), ['8:sed-i-empty-separate:gitbash']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('explicit non-shell files are not linted as shell', async () => {
  const dir = project({ 'README.md': 'sed -i s/a/b/ f\n', 'tool.py': '#!/usr/bin/env python3\nsed = 1\n', 'run': 'sed -i s/a/b/ f\n' });
  try {
    const r = await checkPaths([join(dir, 'README.md'), join(dir, 'tool.py'), join(dir, 'run')], { targets: TARGETS });
    assert.deepEqual(r.findings.map((f) => `${f.file.split('/').pop()}:${f.rule}`), ['run:sed-i-nosuffix']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping and repeated paths scan each file once', async () => {
  const dir = project({ 'scripts/setup.sh': 'sed -i s/a/b/ f\n' });
  const file = join(dir, 'scripts', 'setup.sh');
  const alias = relative(process.cwd(), file);
  try {
    for (const paths of [[dir, `${dir}/.`, join(dir, 'scripts'), alias], [file, alias, dir]]) {
      const r = await checkPaths(paths, { targets: TARGETS, cwd: dir });
      assert.deepEqual(r.scanned, [{ file: join('scripts', 'setup.sh'), kind: 'script', snippets: 1 }]);
      assert.equal(r.findings.length, 1);
      assert.equal(r.findings[0].rule, 'sed-i-nosuffix');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
