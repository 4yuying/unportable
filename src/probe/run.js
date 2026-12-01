// Runs the generated probe script on this machine.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProbes } from '../probes.js';
import { emitRunner, parseRunnerOutput } from './emit.js';

export const STOCK_PATHS = {
  darwin: '/usr/bin:/bin:/usr/sbin:/sbin',
  linux: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
};

export function runProbes({ stock = false, only = null, timeoutMs = 120000 } = {}) {
  let { list } = loadProbes();
  if (only) list = list.filter((p) => only.includes(p.id));
  const dir = mkdtempSync(join(tmpdir(), 'unportable-probe-'));
  try {
    const script = join(dir, 'probes.sh');
    writeFileSync(script, emitRunner(list));
    const env = { ...process.env };
    if (stock && STOCK_PATHS[process.platform]) env.UP_PATH = STOCK_PATHS[process.platform];
    const r = spawnSync('/bin/sh', [script], { env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    if (r.error) throw r.error;
    const parsed = parseRunnerOutput(r.stdout);
    parsed.stderr = r.stderr;
    parsed.expected = list.length;
    return parsed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
