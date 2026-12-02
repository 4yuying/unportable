// Detects which implementation of each tool family this machine actually
// runs (BSD, GNU, uutils, BusyBox, gawk/mawk, bash 3.2/5), so the hook judges
// a command against the real tools, e.g. GNU sed from Homebrew on a Mac.
import { execFileSync } from 'node:child_process';
import { statSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, delimiter, dirname } from 'node:path';
import { homedir } from 'node:os';

const FAMILY_BIN = { sed: 'sed', grep: 'grep', find: 'find', xargs: 'xargs', coreutils: 'ls', awk: 'awk', tar: 'tar', getopt: 'getopt', bash: 'bash' };
const CACHE_VERSION = 1;

export function which(cmd, PATH = process.env.PATH || '') {
  if (cmd.includes('/')) return isExec(cmd) ? cmd : null;
  for (const d of PATH.split(delimiter)) {
    if (!d) continue;
    const p = join(d, cmd);
    if (isExec(p)) return p;
  }
  return null;
}

function isExec(p) {
  try { const s = statSync(p); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; }
}

function firstLine(bin, args) {
  try {
    return execFileSync(bin, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] }).split('\n')[0];
  } catch (e) {
    return `${e.stdout || ''}${e.stderr || ''}`.split('\n')[0];
  }
}

function linuxDistroProfile() {
  try {
    const t = readFileSync('/etc/os-release', 'utf8');
    const id = /^ID="?([^"\n]*)"?/m.exec(t)?.[1] || '';
    const like = /^ID_LIKE="?([^"\n]*)"?/m.exec(t)?.[1] || '';
    const ver = parseFloat(/^VERSION_ID="?([^"\n]*)"?/m.exec(t)?.[1] || '0');
    if (id === 'alpine') return 'busybox';
    if (id === 'ubuntu' && ver >= 25.1) return 'uutils';
    if (/fedora|rhel|centos|rocky|almalinux|amzn|ol|arch/.test(`${id} ${like}`)) return 'fedora';
  } catch { /* not Linux or no os-release */ }
  return 'gnu';
}

function classify(family, bin) {
  const platform = process.platform;
  if (!bin) return null;
  let real = bin;
  try { real = realpathSync(bin); } catch { /* keep bin */ }
  if (platform === 'darwin' && /^\/(usr\/)?bin\//.test(real)) return 'macos';
  if (/\/busybox$/.test(real)) return 'busybox';
  if (family === 'bash') {
    const v = firstLine(bin, ['--version']);
    const m = /version (\d+)\.(\d+)/.exec(v);
    if (!m) return null;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return major < 4 || (major === 4 && minor < 4) ? 'macos' : 'gnu';
  }
  if (family === 'awk') {
    const v = `${firstLine(bin, ['--version'])} ${firstLine(bin, ['-W', 'version'])}`;
    if (/GNU Awk/i.test(v)) return 'fedora';
    if (/mawk/i.test(v)) return 'gnu';
    if (/BusyBox/.test(v)) return 'busybox';
    return platform === 'darwin' ? 'macos' : 'gnu';
  }
  const v = firstLine(bin, ['--version']);
  if (/uutils/i.test(v)) return 'uutils';
  if (/BusyBox/.test(v)) return 'busybox';
  if (/GNU|util-linux/.test(v)) return process.platform === 'win32' ? 'gitbash' : 'gnu';
  if (/bsdtar/.test(v)) return 'macos';
  return platform === 'darwin' ? 'macos' : linuxDistroProfile();
}

function cachePath() {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'unportable', `detect-v${CACHE_VERSION}.json`);
}

function fingerprint(bin) {
  try { const s = statSync(bin); return `${bin}:${s.mtimeMs}:${s.size}`; } catch { return `${bin}:missing`; }
}

export function detectHere({ PATH = process.env.PATH || '', useCache = true } = {}) {
  const bins = Object.fromEntries(Object.entries(FAMILY_BIN).map(([f, cmd]) => [f, which(cmd, PATH)]));
  const key = `${process.platform}|${PATH}|${Object.values(bins).map((b) => (b ? fingerprint(b) : '-')).join('|')}`;
  let cached = null;
  if (useCache) {
    try {
      const c = JSON.parse(readFileSync(cachePath(), 'utf8'));
      if (c.key === key) cached = c.families;
    } catch { /* no cache */ }
  }
  const platformProfile = process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? linuxDistroProfile() : process.platform === 'win32' ? 'gitbash' : null;
  let families = cached;
  if (!families) {
    families = {};
    for (const [fam, bin] of Object.entries(bins)) families[fam] = classify(fam, bin);
    families.sh = process.platform === 'darwin' ? 'macos' : shProfile(platformProfile);
    families.avail = platformProfile;
    if (useCache) {
      try { mkdirSync(dirname(cachePath()), { recursive: true }); writeFileSync(cachePath(), JSON.stringify({ key, families })); } catch { /* read-only home */ }
    }
  }
  return {
    families,
    platform: platformProfile,
    resolve: (family) => families[family] || platformProfile,
    available: (cmd) => !!which(cmd, PATH),
  };
}

function shProfile(platformProfile) {
  try {
    const target = realpathSync('/bin/sh');
    if (/dash$/.test(target)) return 'gnu';
    if (/busybox$/.test(target)) return 'busybox';
    if (/bash$/.test(target)) return 'fedora';
  } catch { /* fall through */ }
  return platformProfile;
}
