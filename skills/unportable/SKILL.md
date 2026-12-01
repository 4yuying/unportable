---
name: unportable
description: Checks shell commands and scripts for portability across macOS (BSD userland, bash 3.2), Linux with GNU coreutils, Ubuntu 26.04 (uutils Rust coreutils), Alpine (BusyBox) and Fedora, using a matrix verified by running every construct on real systems. Use before running or writing commands with sed -i, grep -P, date -d, stat -c, readlink -f, find -printf, xargs -d, awk (gensub, strftime), tar --transform, base64 -w, mktemp, timeout, nproc and similar tools; when editing shell scripts, Makefiles, package.json scripts, GitHub Actions workflows or Dockerfiles; when a command fails with "illegal option", "invalid command code", "unknown primary", "bad substitution" or "command not found"; or when something works locally but fails in CI, Docker or on a teammate's machine.
license: MIT
compatibility: Requires Node.js 20 or later. No install step; the shell parser and the matrix are bundled in this directory.
---

# unportable

Shell tools differ between platforms in ways that are easy to miss: `sed -i 's/a/b/' f` fails on macOS, `sed -i '' ...` fails on Linux, `grep -E '\d'` matches digits on macOS but not on Linux, `echo -e` prints `-e` under Ubuntu's `/bin/sh`, and `declare -A` breaks on macOS's bash 3.2. unportable finds these problems and gives a fix for each one. Every finding comes from a probe, a tiny shell test that was run on each platform. The suggested fixes are probes too, and they pass everywhere.

Run the CLI from this skill's directory (`<skill-dir>` below is the directory containing this file):

```bash
node <skill-dir>/bin/unportable.js <command> ...
```

## When you are about to run a shell command on this machine

Check it against the tools actually installed here (GNU sed from Homebrew on a Mac counts as GNU):

```bash
node <skill-dir>/bin/unportable.js cmd --here -- 'sed -i "s/foo/bar/" config.txt'
```

Exit code `0` means it is fine here. Exit code `1` prints the problem and a fix that works here. Use the fix, not a guess. If a command already failed with an error such as `sed: 1: "f": invalid command code`, `date: illegal option -- d`, `stat: illegal option -- c` or `find: -printf: unknown primary or operator`, run the same check to get the form that works on this machine.

## When you write or edit shell that runs somewhere else

This covers scripts, Makefiles, `package.json` scripts, CI workflows, Dockerfiles, and README instructions that other people will run.

1. Write the portable form from the start (table below).
2. Lint what you changed:

   ```bash
   node <skill-dir>/bin/unportable.js check scripts/ Makefile package.json .github/workflows Dockerfile --format json
   ```

3. For each finding, apply `fix`. Use `broken` to see which platforms fail and why: `err` is the real error from the probe on that platform.
4. Re-run until the exit code is `0`.

Targets default to macOS, Linux (GNU) and Ubuntu 26.04. Inside GitHub Actions jobs and Dockerfile stages, unportable narrows targets automatically from `runs-on`, `strategy.matrix`, `container:` and `FROM`. To include Alpine or Fedora everywhere, add `--targets +alpine,fedora`. Use `--targets all` for every profile.

## Portable forms (each verified on every platform)

| Instead of | Write |
| --- | --- |
| `sed -i 's/a/b/' f` (GNU) or `sed -i '' ...` (BSD) | `sed -i.bak 's/a/b/' f && rm f.bak` |
| `sed ':a;N;$!ba;s/\n/ /g'` | `sed -e ':a' -e 'N' -e '$!ba' -e 's/\n/ /g'` |
| `sed 's/\s\+/ /'` | `sed -E 's/[[:space:]]+/ /'` |
| `sed '/x/{s/a/b/}'` | `sed '/x/{s/a/b/;}'` |
| `grep -P '\d+'`, `grep -E '\d'` | `grep -E '[[:digit:]]+'` |
| `find -name x` | `find . -name x` |
| `find . -perm /111` or `-perm +111` | `find . -perm -100` (all bits) |
| `xargs -d '\n'` | `tr '\n' '\0' \| xargs -0` |
| `xargs -i cmd {}` | `xargs -I {} cmd {}` |
| `mktemp -t name` / `mktemp --suffix=.x` | `mktemp "${TMPDIR:-/tmp}/name.XXXXXX"` |
| `nproc` | `getconf _NPROCESSORS_ONLN` |
| `tail +2` | `tail -n +2` |
| `head -n -1` | `sed '$d'` |
| `stat -c %s f` / `stat -f %z f` | `wc -c < f` |
| `[ "$(wc -l < f)" = 3 ]` | `[ "$(wc -l < f)" -eq 3 ]` |
| `echo -e`, `echo -n` in sh | `printf` |
| `source f`, `[[ ]]`, arrays in sh / Makefiles / npm scripts / `RUN` | `. ./f`, `[ ]`, or switch the shell to bash |
| `ls dir -la`, `rm dir -rf` | options first: `ls -la dir` |

Some things have no single portable spelling: `date -d` (GNU) versus `date -v`/`date -j -f` (BSD), and `timeout`, which is not on macOS. For these, branch on the platform (`if date --version >/dev/null 2>&1; then ...GNU...; else ...BSD...; fi`) or use `python3`/`perl`.

## Other commands

- `unportable explain sed-i-nosuffix`, or `unportable explain sed`: shows the matrix row with the real error from each platform, plus the fix.
- `unportable matrix`: shows the whole compatibility matrix (`--format md` or `--format json`).
- `unportable check --format sarif`: produces output for GitHub code scanning. `--format github` produces inline annotations.

## Reading the output

JSON findings contain `rule`, `title`, `severity`, `file`, `line`, `column`, `context` (for example `job "test" step "Build"` or `npm script "lint"`), `broken[]` (`target`, `verified`, `err`), `works[]` and `fix`. `verified: false` means the result is documented but has not yet been verified on that platform. Severity `error` means the command fails, `warning` means it runs but does something different, and `info` means noise (hidden by default).

Exit codes: `0` clean, `1` findings at or above `--fail-on` (default `warning`), `2` usage or internal error.
