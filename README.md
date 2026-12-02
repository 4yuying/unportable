<p align="center">
  <img src="./assets/unportable-logo.png" width="88" height="88" alt="unportable logo: a shell prompt whose cursor breaks and shifts across a dashed platform line">
</p>

<h1 align="center">unportable</h1>

<p align="center">
  <strong>Catch shell commands that only work on your machine.</strong><br>
  A checked compatibility matrix for macOS/BSD, GNU Linux, Ubuntu's new Rust coreutils, Alpine/BusyBox and Windows (Git Bash), plus a linter and a hook for coding agents.
</p>

<p align="center">
  <a href="https://github.com/4yuying/unportable/actions/workflows/ci.yml"><img src="https://github.com/4yuying/unportable/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

`sed -i 's/a/b/' file` works on Linux and fails on a Mac. `sed -i '' ...` works on a Mac and fails on Linux. `grep -E '\d'` matches digits on macOS and silently matches nothing on Linux. `source .env` in a Makefile works on your Mac and breaks in Ubuntu CI, because Ubuntu's `/bin/sh` is dash. Ubuntu 26.04 replaced GNU coreutils with a Rust rewrite. And coding agents running on Macs keep typing Linux commands.

[ShellCheck](https://github.com/koalaman/shellcheck) checks the shell *language*. unportable checks the *tools*: the flags of `sed`, `grep`, `find`, `date`, `stat`, `xargs`, `awk`, `tar` and the rest, across the platforms your code really runs on. It also covers the places ShellCheck does not look: Makefile recipes, `package.json` scripts, GitHub Actions `run:` steps and Dockerfile `RUN` lines.

Nothing in the rules is from memory. Every construct is a **probe**, a tiny shell test that runs on real macOS, Debian/Ubuntu, Ubuntu 26.04, Alpine, Fedora and Windows (Git Bash) systems. Its exit code, stdout and stderr are stored as evidence. Every suggested fix is a probe too, and it has to pass everywhere.

## What it finds

```console
$ unportable examples/demo -q
examples/demo/.github/workflows/ci.yml
  13:15   error   sed -i with no backup suffix (GNU form)  sed-i-nosuffix
  14:26   error   nproc command  cmd-nproc
  16:31   error   date -d with relative words ('+1 day', 'yesterday')  date-d-relative
  22:16   error   grep -P (Perl regular expressions)  grep-P
  23:20   error   readlink -e  readlink-e

examples/demo/Dockerfile
  5:26    error   find -printf  find-printf
  5:49    error   xargs -d DELIM  xargs-d
  8:5     error   source FILE in sh  sh-source

examples/demo/Makefile
  6:2     error   source FILE in sh  sh-source
  7:8     warning echo -e in sh  sh-echo-e
  10:6    error   sed -i with no backup suffix (GNU form)  sed-i-nosuffix
  11:6    error   tar --sort=name  tar-sort
  ...
✗ 24 problems (23 errors, 1 warning) in 5 files
```

Each finding names the platforms where the command breaks, the real error from that platform, and a fix that has been checked to work everywhere:

```console
$ unportable examples/demo/scripts/release.sh
  15:30   error   label followed by ; on one line (:a;N;$!ba)  sed-label-semicolon
          │ printf '%s\n' "$notes" | sed ':a;N;$!ba;s/\n/; /g' > RELEASE_NOTES
          ✗ macOS · probe: sed: 2: :a;N;$!ba;s/n/ /g : unused label 'a;N;$!ba;s/n/ /g'
          ✓ Linux (GNU) · Ubuntu 26.04
          fix split at labels: sed -e ':a' -e 'N' -e '$!ba' -e 's/\n/ /g'  (verified fix: works on all platforms)
```

It knows where each snippet runs:

| File | Shell | Platforms |
| --- | --- | --- |
| Shell scripts | from the shebang (`sh`, `bash`, `zsh`) | `--targets` (default: macOS, Linux GNU, Ubuntu 26.04) |
| Makefile recipes | `/bin/sh` unless `SHELL := bash`; `$(VAR)`, `$$` and `.ONESHELL` handled | `--targets` |
| `package.json` scripts | `/bin/sh` (what npm uses) | `--targets` |
| GitHub Actions `run:` | `bash` unless `shell:` says otherwise | from `runs-on`, `strategy.matrix`, `container:` |
| Dockerfile `RUN` | `/bin/sh` unless `SHELL [...]` | from each stage's `FROM` image |

So `sed -i` in a job that runs on `[ubuntu-24.04, macos-latest]` is reported for the macOS leg only, and `grep -P` in an `alpine` container job or a `node:22-alpine` stage is reported for BusyBox only.

It also respects code that is already portable:

- **Platform branches.** Code inside `if [ "$(uname)" = Darwin ]`, `case "$(uname -s)" in Darwin*)`, `[[ $OSTYPE == darwin* ]] && ... || ...`, or a GNU check like `if sed --version >/dev/null 2>&1` is judged only for the platforms that reach it. Code inside `if command -v nproc` isn't flagged for a missing `nproc`.
- **Single-OS scripts.** Scripts under `macos/`, `linux/`, `*-darwin.sh` and the like, or scripts that use `codesign`/`ditto` or `apt-get`/`systemctl` outside any guard, are judged only for that OS.
- **Known idioms.** `${arr[@]+"${arr[@]}"}`, and arrays that can't be empty, aren't reported under `set -u`.
- **Suppressions.** `# unportable: ignore` (or `ignore=rule-id`) on a line or the line above silences it. `# unportable: disable` near the top skips the file.

## Real-world check

Run with zero configuration on code already on the author's machine:

| Project | Files | Findings |
| --- | --- | --- |
| [Ghidra](https://github.com/NationalSecurityAgency/ghidra) | 64 | **1 real bug** (below) |
| A cross-platform desktop app's packaging (macOS, Linux, FreeBSD, Flatpak) | 41 | 0 — every platform-specific script was recognised |
| A Node CLI with an installer script and git hooks | 52 | 0 |
| 86 shell scripts shipped in macOS `/usr/bin` and `/usr/libexec` | 86 | parsed without errors in about 1 s |

Ghidra's `docker/build-docker-image.sh` reads its version with:

```bash
source <(sed 's/\.\|\(=.*\)/_\1/g;s/_=/=/' $SCRIPT_DIR/../Ghidra/application.properties) &> /dev/null
```

`\|` is a GNU extension. On macOS, sed treats it as a literal `|`, the substitution does nothing, `source` fails quietly (its output goes to `/dev/null`), and `VERSION` and `RELEASE` are empty. This was reproduced on macOS 26. unportable reports it as `sed-bre-alternation` and suggests `sed -E 's/\.|(=.*)/_\1/g'`.

## Things the matrix taught us

These results come from running the probes on macOS 26.7.3, not from documentation:

- `grep -E 'v\d+'` **matches digits on macOS** but not on GNU grep, which warns "stray \ before d" and looks for a literal `d`. A script tested on a Mac passes and then fails silently in Linux CI.
- `find . -perm /111` fails on macOS, and `find . -perm +111` fails on GNU. Only `-perm -MODE` works on both.
- macOS `/bin/sh` prints `-e` for `echo -e` and `-n` for `echo -n`. So does Ubuntu's dash.
- `sed -i -e 's/a/b/' f` "works" on macOS but leaves a stray `f-e` backup next to every file.
- `sed -ie ...` leaves a `filee` backup on *every* platform. It's a common typo for `-i -e`.
- On bash 3.2, `declare -A` fails, but the script continues with an indexed array in which every key is `0`.
- macOS 26 now ships `sha256sum`, `md5sum` and `stdbuf`, supports `date +%N` and `base64 -w`, and accepts `\n` and `\t` in sed. Much advice about what Macs lack is out of date, so unportable stays quiet about these.
- macOS `grep` and `sort` accept options after file names (`grep pat file -n`), but `ls`, `rm`, `cp`, `head` and `cat` do not. BusyBox doesn't accept them for any command.

The full table, with evidence, is in [docs/matrix.md](docs/matrix.md). Look up a single construct like this:

```console
$ unportable explain grep-escape-d
\d in grep -E / basic grep (not Perl mode)  grep-escape-d
  probe: echo a1 | grep -E 'a\d'
  ✓ macOS              verified on macOS 26.7.3
  ✗ Linux (GNU)        ...
  fix [[:digit:]] or [0-9]
```

## Quick start

Requires Node.js 20 or later. There are no dependencies to install: the shell parser (tree-sitter-bash, WebAssembly) and the matrix are bundled.

```bash
git clone https://github.com/4yuying/unportable.git
cd unportable
node bin/unportable.js /path/to/your/repo
```

Common options:

```bash
unportable .                                   # scripts, Makefiles, package.json, workflows, Dockerfiles
unportable . --targets +alpine                 # add Alpine to the default platforms
unportable . --targets +windows                # add Windows (Git Bash)
unportable . --targets all --severity info     # everything, including notes
unportable cmd -- 'sed -i "s/a/b/" f'          # one command
unportable cmd --here -- 'date -d yesterday'   # against the tools installed on this machine
unportable explain sed                          # every sed probe, with evidence
unportable matrix --format md                   # the whole matrix
```

Exit codes: `0` clean, `1` findings at or above `--fail-on` (default `warning`), `2` usage or internal error.

## Coding agents

Agents run shell commands constantly, and on a Mac many of them are GNU-only. The hook checks each command against the tools actually installed. For example, GNU sed from Homebrew counts as GNU. When a command would fail or misbehave, the hook blocks it and tells the agent the form that works:

```text
unportable: this command will not work as intended on this machine — macOS (sed=BSD, coreutils=BSD, awk=BWK awk, bash=3.2).
• sed -i with no backup suffix (GNU form) (verified here: sed: 1: f : invalid command code f).
  Portable fix: sed -i.bak 's/old/new/' FILE && rm FILE.bak
Rewrite the command for this machine (or use the portable form) and run it again.
```

Commands that don't involve known tools are let through in under 0.1 s without loading the parser. Any internal error also lets the command through.

**Claude Code plugin** (adds the hook and the skill):

```text
/plugin marketplace add 4yuying/unportable
/plugin install unportable@unportable
```

**Hook only.** The installer shows the exact change, asks before writing, and keeps a backup:

| Agent | Command | Writes |
| --- | --- | --- |
| Claude Code | `hook install claude` | `~/.claude/settings.json` (`--project` for `.claude/`) |
| OpenAI Codex | `hook install codex` | `~/.codex/hooks.json` (`--project` for `.codex/`). Trust it once with `/hooks` in Codex |
| Google Antigravity | `hook install antigravity` | `.agents/hooks.json` in the current workspace. Reopen the folder afterwards |
| Cursor | `hook install cursor` | `~/.cursor/hooks.json` |
| Gemini CLI | `hook install gemini` | `~/.gemini/settings.json` |

```bash
node bin/unportable.js hook install codex
```

Codex uses the same PreToolUse contract as Claude Code. For Antigravity, the hook matches the `run_command` tool and answers with `{"decision": "deny", "reason": ...}`.

**Agent Skill**, for Claude Code, Codex, Antigravity, Cursor and any agent that reads `.agents/skills/`. It teaches the agent the portable forms and how to lint what it writes:

```bash
npx skills add 4yuying/unportable
```

You can also copy `skills/unportable/` into `.agents/skills/` (Codex, Antigravity) or `~/.claude/skills/` (Claude Code). The folder is self-contained and needs only Node.js.

## CI

```yaml
- uses: actions/checkout@v7.0.1
- uses: actions/setup-node@v7.1.0
  with: { node-version: "22" }
- run: git clone --depth 1 https://github.com/4yuying/unportable /tmp/unportable
- run: node /tmp/unportable/bin/unportable.js . --format github   # inline annotations on the PR
```

For GitHub code scanning, write SARIF instead and upload it:

```yaml
- run: node /tmp/unportable/bin/unportable.js . --format sarif > unportable.sarif || true
- uses: github/codeql-action/upload-sarif@v4
  with: { sarif_file: unportable.sarif }
```

## How it works

```
data/probes.txt ──► unportable probe --emit ──► probes.sh (POSIX sh, no dependencies)
                                                   │ runs on macOS, ubuntu:24.04, ubuntu:26.04,
                                                   ▼ alpine, fedora  (CI, weekly)
rules (src/rules.js) ◄── data/matrix.json ◄── exit code, stdout, stderr per probe per platform
```

1. **Probes.** [`data/probes.txt`](data/probes.txt) holds 258 small tests. For example, `printf 'a\n' > f; sed -i 's/a/b/' f && cat f` must print `b`.
2. **Matrix.** `unportable probe --emit` turns the probes into one POSIX `sh` script. It runs unchanged under dash, BusyBox ash and bash 3.2, so it can run in a bare container. CI runs it on every platform and stores the results in [`data/matrix.json`](data/matrix.json).
3. **Rules.** The linter parses shell with tree-sitter-bash and maps each construct to a probe. It reports a construct only where the matrix says that probe fails, so the matrix decides what counts as a problem. When a platform changes, CI re-verifies and the rules follow.

Results marked *documented* are expectations that have not yet been run on that platform. *Verified* results carry the real error message. Run the probes on any machine with `unportable probe`. Results from FreeBSD, NixOS, WSL or Git Bash are welcome as new profiles.

## Limits

- **Static analysis.** Arguments built at runtime (`sed $flags`) are not judged. Platform branches are recognised when they test `uname`, `$OSTYPE`, `--version` or `command -v`. Other guards (for example a variable set earlier from `uname`) are not, so use `# unportable: ignore` there.
- **One macOS version.** The macOS profile is macOS 26. Older releases lack more (for example, `sha256sum` and the newer `sed` escapes), so this profile is lenient for them.
- **Verified on:** macOS 26.7, Ubuntu 24.04.5, Ubuntu 26.04.1, Alpine 3.24, Fedora 45 and Windows Server 2025 with Git for Windows (December 2026). CI re-verifies monthly.
- **Windows** means Git Bash. GitHub Actions `run:` steps on Windows are checked only with `shell: bash`, and PowerShell/cmd are not covered yet. On NTFS, `chmod`, `find -perm` and `ln -s` behave differently, and the matrix shows where.
- **Not covered:** PowerShell/cmd, and packages missing from minimal containers (for example `curl` in `alpine`).

## License

MIT. Bundled dependencies (web-tree-sitter, tree-sitter-bash, yaml) keep their own licenses; see [vendor/README.md](vendor/README.md).
