// Loads data/probes.txt (see the header of that file for the format).
import { readFileSync } from 'node:fs';
import { PROFILE_IDS } from './profiles.js';

const PROBES_URL = new URL('../data/probes.txt', import.meta.url);
const KEYS = new Set(['family', 'title', 'fails', 'requires', 'setup', 'run', 'out', 'check', 'note']);
const FAMILIES = new Set(['sed', 'grep', 'find', 'xargs', 'coreutils', 'awk', 'tar', 'getopt', 'sh', 'bash', 'avail']);

export function parseProbes(text, file = 'probes.txt') {
  const probes = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let cur = null;
  let block = null; // { key, lines }

  const closeBlock = () => {
    if (!block) return;
    while (block.lines.length && block.lines[block.lines.length - 1].trim() === '') block.lines.pop();
    cur[block.key] = block.lines.join('\n');
    block = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (block) {
      if (line.startsWith('  ')) { block.lines.push(line.slice(2)); continue; }
      if (line.trim() === '' && i + 1 < lines.length && lines[i + 1].startsWith('  ')) { block.lines.push(''); continue; }
      closeBlock();
    }
    if (line.startsWith('## ')) {
      cur = { id: line.slice(3).trim(), line: i + 1 };
      probes.push(cur);
      continue;
    }
    if (line.trim() === '' || line.startsWith('#')) continue;
    const m = /^([a-z]+):(?: (.*))?$/.exec(line);
    if (!m || !cur) throw new Error(`${file}:${i + 1}: cannot parse line: ${line}`);
    const [, key, value = ''] = m;
    if (!KEYS.has(key)) throw new Error(`${file}:${i + 1}: unknown key "${key}"`);
    if (value === '|') { block = { key, lines: [] }; continue; }
    cur[key] = value;
  }
  closeBlock();

  const seen = new Set();
  for (const p of probes) {
    const where = `${file}:${p.line} (${p.id})`;
    if (!/^[a-z0-9][A-Za-z0-9_-]*$/.test(p.id)) throw new Error(`${where}: invalid probe id`);
    if (seen.has(p.id)) throw new Error(`${where}: duplicate probe id`);
    seen.add(p.id);
    if (!FAMILIES.has(p.family)) throw new Error(`${where}: unknown family "${p.family}"`);
    if (!p.title) throw new Error(`${where}: missing title`);
    if (!p.run) throw new Error(`${where}: missing run`);
    p.fails = (p.fails || '').split(/\s+/).filter(Boolean);
    for (const f of p.fails) if (!PROFILE_IDS.includes(f)) throw new Error(`${where}: unknown profile "${f}" in fails`);
    if (p.out === '""') p.out = '';
    if (p.requires && p.requires !== 'bash') throw new Error(`${where}: requires must be "bash"`);
  }
  return probes;
}

let cache = null;
export function loadProbes() {
  if (!cache) {
    const list = parseProbes(readFileSync(PROBES_URL, 'utf8'));
    cache = { list, byId: new Map(list.map((p) => [p.id, p])) };
  }
  return cache;
}

export function getProbe(id) {
  const p = loadProbes().byId.get(id);
  if (!p) throw new Error(`unknown probe "${id}"`);
  return p;
}
