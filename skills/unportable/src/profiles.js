// Platform profiles: the concrete userlands unportable knows about.
// Each profile is verified by running data/probes.txt on a real system.

export const PROFILE_IDS = ['macos', 'gnu', 'uutils', 'busybox', 'fedora', 'gitbash'];

export const PROFILES = {
  macos: {
    label: 'macOS',
    detail: 'BSD userland, /bin/bash 3.2, /bin/sh is bash in POSIX mode',
    verifiedOn: 'macOS (GitHub macos-latest runner or a local Mac, system PATH only)',
  },
  gnu: {
    label: 'Linux (GNU)',
    detail: 'Debian, Ubuntu ≤ 24.04: GNU coreutils, mawk, /bin/sh is dash',
    verifiedOn: 'ubuntu:24.04 container',
  },
  uutils: {
    label: 'Ubuntu 26.04',
    detail: 'uutils (Rust) coreutils, mawk, /bin/sh is dash',
    verifiedOn: 'ubuntu:26.04 container',
  },
  busybox: {
    label: 'Alpine (BusyBox)',
    detail: 'BusyBox applets on musl, /bin/sh is ash, no bash by default',
    verifiedOn: 'alpine:latest container',
  },
  fedora: {
    label: 'Fedora/RHEL',
    detail: 'GNU coreutils, gawk, /bin/sh is bash',
    verifiedOn: 'fedora:latest container',
  },
  gitbash: {
    label: 'Windows (Git Bash)',
    detail: 'Git for Windows: MSYS2 GNU coreutils, gawk, bash 5, Windows paths',
    verifiedOn: 'GitHub windows-latest runner, Git Bash PATH only',
  },
};

// Which implementation each profile ships for each probe family. Used by the
// agent hook: when it detects (say) GNU sed on a Mac, it reads the results of
// a profile that ships GNU sed.
export const IMPLEMENTATIONS = {
  macos: { sed: 'bsd', grep: 'bsd', find: 'bsd', xargs: 'bsd', coreutils: 'bsd', awk: 'bwk', tar: 'bsdtar', getopt: 'bsd', sh: 'bash-posix-3.2', bash: '3.2' },
  gnu: { sed: 'gnu', grep: 'gnu', find: 'gnu', xargs: 'gnu', coreutils: 'gnu', awk: 'mawk', tar: 'gnu', getopt: 'util-linux', sh: 'dash', bash: '5' },
  uutils: { sed: 'gnu', grep: 'gnu', find: 'gnu', xargs: 'gnu', coreutils: 'uutils', awk: 'mawk', tar: 'gnu', getopt: 'util-linux', sh: 'dash', bash: '5' },
  busybox: { sed: 'busybox', grep: 'busybox', find: 'busybox', xargs: 'busybox', coreutils: 'busybox', awk: 'busybox', tar: 'busybox', getopt: 'busybox', sh: 'ash', bash: null },
  fedora: { sed: 'gnu', grep: 'gnu', find: 'gnu', xargs: 'gnu', coreutils: 'gnu', awk: 'gawk', tar: 'gnu', getopt: 'util-linux', sh: 'bash-posix-5', bash: '5' },
  gitbash: { sed: 'gnu', grep: 'gnu', find: 'gnu', xargs: 'gnu', coreutils: 'gnu-msys', awk: 'gawk', tar: 'gnu', getopt: 'util-linux', sh: 'bash-posix-5', bash: '5' },
};

// --targets aliases
const ALIASES = {
  __proto__: null,
  all: PROFILE_IDS,
  linux: ['gnu', 'uutils'],
  mac: ['macos'],
  darwin: ['macos'],
  osx: ['macos'],
  debian: ['gnu'],
  ubuntu: ['gnu', 'uutils'],
  'ubuntu-24.04': ['gnu'],
  'ubuntu-22.04': ['gnu'],
  'ubuntu-26.04': ['uutils'],
  alpine: ['busybox'],
  rhel: ['fedora'],
  centos: ['fedora'],
  amazonlinux: ['fedora'],
  windows: ['gitbash'],
  win: ['gitbash'],
  'git-bash': ['gitbash'],
};

export const DEFAULT_TARGETS = ['macos', 'gnu', 'uutils'];

export function expandTargets(spec) {
  if (!spec) return [...DEFAULT_TARGETS];
  const out = new Set();
  let base = null;
  for (const raw of String(spec).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const add = raw.startsWith('+');
    const name = add ? raw.slice(1) : raw;
    const ids = PROFILE_IDS.includes(name) ? [name] : ALIASES[name];
    if (!ids) throw new Error(`unknown target "${name}" (known: ${[...PROFILE_IDS, ...Object.keys(ALIASES)].join(', ')})`);
    if (add) {
      if (!base) { base = true; for (const d of DEFAULT_TARGETS) out.add(d); }
    } else {
      base = true;
    }
    for (const id of ids) out.add(id);
  }
  return PROFILE_IDS.filter((id) => out.has(id));
}

export function profileLabel(id) {
  return PROFILES[id]?.label ?? id;
}
