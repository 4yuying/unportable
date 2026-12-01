# Changelog

## 0.1.0 — 2026-12-02

First release.

- **Probe database:** 258 probes covering sed, grep, find, xargs, coreutils (date, stat, readlink, realpath, base64, mktemp, sort, head, tail, ls, cp, mv, ln, install, chmod, touch, wc, cut, split), awk, tar, getopt, commands that exist on only some platforms, the `/bin/sh` dialect, and bash versions.
- **Runner:** `unportable probe --emit` generates one POSIX sh script that runs under dash, BusyBox ash and bash 3.2. The macOS profile is verified on macOS 26.7.3. CI verifies Ubuntu 24.04, Ubuntu 26.04 (uutils), Alpine and Fedora.
- **Linter:** reads shell scripts, Makefiles, `package.json` scripts, GitHub Actions workflows and composite actions, and Dockerfiles. Targets come from `runs-on`, `strategy.matrix`, `container:`, `FROM`, file paths and platform guards.
- **Output:** text, JSON, SARIF and GitHub annotations. Exit codes are 0, 1 and 2.
- **Agent hooks:** Claude Code (PreToolUse), Cursor (beforeShellExecution) and Gemini CLI (BeforeTool), plus `hook install`. The hook detects the tools actually installed on the machine and fails open.
- **Packaging:** an Agent Skill (`skills/unportable`) and a Claude Code plugin with a marketplace manifest.
