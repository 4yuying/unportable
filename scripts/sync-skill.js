#!/usr/bin/env node
// Copies the runtime (bin, src, data, vendor, package.json, LICENSE) into
// skills/unportable so the skill works on its own after `npx skills add`.
// `--check` fails when the copy is out of date (used in CI).
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dest = join(root, 'skills', 'unportable');
const ITEMS = ['bin', 'src', 'data', 'vendor', 'package.json', 'LICENSE'];

function list(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.DS_Store') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(p);
    }
  };
  if (statSync(dir).isDirectory()) walk(dir); else out.push(dir);
  return out;
}

const wanted = new Map();
for (const item of ITEMS) {
  for (const f of list(join(root, item))) wanted.set(relative(root, f), readFileSync(f));
}

const check = process.argv.includes('--check');
const problems = [];
for (const [rel, buf] of wanted) {
  const target = join(dest, rel);
  if (!existsSync(target) || !readFileSync(target).equals(buf)) {
    if (check) problems.push(`out of date: skills/unportable/${rel}`);
    else { mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, buf); }
  }
}
for (const item of ITEMS) {
  const d = join(dest, item);
  if (!existsSync(d)) continue;
  for (const f of list(d)) {
    const rel = relative(dest, f);
    if (!wanted.has(rel)) {
      if (check) problems.push(`extra file: skills/unportable/${rel}`);
      else rmSync(f);
    }
  }
}
if (check) {
  if (problems.length) { console.error(problems.join('\n') + '\nRun: node scripts/sync-skill.js'); process.exit(1); }
  console.log(`skills/unportable is in sync (${wanted.size} files)`);
} else {
  console.log(`synced ${wanted.size} files into skills/unportable`);
}
