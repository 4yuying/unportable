// Rules map shell constructs to probes. A rule fires only where its probe
// FAILS on one of the selected targets, so the matrix (not this file) decides
// whether something is a problem. Rule ids are probe ids.
import { scanSed } from './sedscript.js';
import { makeView } from './options.js';

const LINUX = ['gnu', 'uutils', 'busybox', 'fedora', 'gitbash'];

// Per-probe metadata used in reports. Severity:
//   error   – the command fails (non-zero exit, usage error, syntax error)
//   warning – the command succeeds but does something different
//   info    – noise or deprecation (hidden unless --severity info)
export const META = {
  // sed
  'sed-i-nosuffix': { severity: 'error', fix: "sed -i.bak 's/old/new/' FILE && rm FILE.bak", fixProbe: 'sed-i-attached-suffix' },
  'sed-i-e-separate': { severity: 'warning', fix: "sed -i.bak -e 's/old/new/' FILE && rm FILE.bak", fixProbe: 'sed-i-attached-suffix' },
  'sed-i-empty-separate': { severity: 'error', fix: "sed -i.bak 's/old/new/' FILE && rm FILE.bak", fixProbe: 'sed-i-attached-suffix' },
  'sed-i-suffix-typo': { severity: 'warning', fix: "put the flag first: sed -E -i.bak '...' FILE && rm FILE.bak", fixProbe: 'sed-i-attached-suffix' },
  'sed-long-in-place': { severity: 'error', fix: "sed -i.bak 's/old/new/' FILE && rm FILE.bak", fixProbe: 'sed-i-attached-suffix' },
  'sed-r': { severity: 'error', fix: 'sed -E', fixProbe: 'sed-E' },
  'sed-bre-plus': { severity: 'warning', fix: "use sed -E with +, or write aa* instead of a\\+", fixProbe: 'sed-E' },
  'sed-bre-question': { severity: 'warning', fix: 'use sed -E with ?', fixProbe: 'sed-E' },
  'sed-bre-alternation': { severity: 'warning', fix: 'use sed -E with |', fixProbe: 'sed-E' },
  'sed-class-s': { severity: 'warning', fix: '[[:space:]]', fixProbe: 'sed-posix-class' },
  'sed-class-w': { severity: 'warning', fix: '[[:alnum:]_]', fixProbe: 'sed-posix-class' },
  'sed-word-boundary-b': { severity: 'warning', fix: 'match the surrounding characters explicitly, e.g. (^|[^[:alnum:]_])word([^[:alnum:]_]|$) with -E' },
  'sed-word-boundary-angle': { severity: 'warning', fix: 'match the surrounding characters explicitly, e.g. (^|[^[:alnum:]_])word([^[:alnum:]_]|$) with -E' },
  'sed-repl-newline': { severity: 'warning', fix: 'end the line with a backslash and continue the replacement on the next line' },
  'sed-regex-tab': { severity: 'warning', fix: "use [[:blank:]] or a literal tab: \"$(printf '\\t')\"" },
  'sed-repl-tab': { severity: 'warning', fix: "insert a literal tab: \"$(printf '\\t')\"" },
  'sed-repl-case': { severity: 'warning', fix: "use awk or perl for case conversion: awk '{ print toupper(substr($0,1,1)) substr($0,2) }'" },
  'sed-append-oneliner': { severity: 'error', fix: "a\\ followed by a newline, then the text (or printf the line separately)", fixProbe: 'sed-append-portable' },
  'sed-insert-oneliner': { severity: 'error', fix: "i\\ followed by a newline, then the text", fixProbe: 'sed-append-portable' },
  'sed-change-oneliner': { severity: 'error', fix: "c\\ followed by a newline, then the text", fixProbe: 'sed-append-portable' },
  'sed-append-backslash-text': { severity: 'error', fix: "a\\ followed by a newline, then the text", fixProbe: 'sed-append-portable' },
  'sed-brace-nosemicolon': { severity: 'error', fix: "end the last command in a block with ;  e.g. '/x/{s/a/b/;}'", fixProbe: 'sed-brace-semicolon' },
  'sed-label-semicolon': { severity: 'error', fix: "split at labels: sed -e ':a' -e 'N' -e '$!ba' -e 's/\\n/ /g'", fixProbe: 'sed-label-portable' },
  'sed-z': { severity: 'error', fix: "convert NULs first: tr '\\0' '\\n' | sed ... | tr '\\n' '\\0'" },
  'sed-I-flag': { severity: 'error', fix: 'use a bracket expression such as [aA]' },
  'sed-addr-zero': { severity: 'error', fix: "use awk for first-match-only edits: awk '!done && /re/ { sub(/re/, \"x\"); done=1 } 1'" },
  'sed-addr-step': { severity: 'error', fix: "awk 'NR % 2 == 1'" },
  'sed-cmd-Q': { severity: 'error', fix: "use q on the previous line, or head -n N" },
  'sed-u': { severity: 'error', fix: 'drop -u, or use -l on BSD' },
  'sed-long-regexp-extended': { severity: 'error', fix: 'sed -E', fixProbe: 'sed-E' },
  'sed-long-expression': { severity: 'error', fix: "sed -e 'SCRIPT'" },
  'sed-long-quiet': { severity: 'error', fix: 'sed -n' },
  // grep
  'grep-P': { severity: 'error', fix: "grep -E with POSIX classes ([[:digit:]], [[:space:]]), or perl -ne 'print if /re/'" },
  'grep-escape-d': { severity: 'warning', fix: '[[:digit:]] or [0-9]' },
  'grep-ere-s': { severity: 'warning', fix: '[[:space:]]' },
  'grep-ere-w': { severity: 'warning', fix: '[[:alnum:]_]' },
  'grep-ere-b': { severity: 'warning', fix: 'grep -w, or match the surrounding characters explicitly' },
  'grep-egrep': { severity: 'info', fix: 'grep -E' },
  'grep-fgrep': { severity: 'info', fix: 'grep -F' },
  'grep-r-nopath': { severity: 'info', fix: 'name the directory: grep -r PATTERN .' },
  'grep-include': { severity: 'error', fix: "find . -name '*.txt' -exec grep PATTERN {} +" },
  'grep-exclude-dir': { severity: 'error', fix: "find . -path ./DIR -prune -o -type f -exec grep PATTERN {} +" },
  'grep-option-after-operand': { severity: 'error', fix: 'put options before the pattern and files' },
  // find
  'find-nopath': { severity: 'error', fix: 'find . -name ...' },
  'find-printf': { severity: 'error', fix: "find ... -exec basename {} \\;  or  find ... | sed 's|.*/||'" },
  'find-regextype': { severity: 'error', fix: "match names with -name globs, or pipe to grep -E" },
  'find-E': { severity: 'error', fix: "drop -E and match with -name globs, or pipe to grep -E" },
  'find-bsd-options': { severity: 'error', fix: 'find PATH -depth / -xdev (after the path)', fixProbe: 'find-xdev-depth' },
  'find-executable': { severity: 'error', fix: 'find ... -perm -u+x  (or test -x in -exec)' },
  'find-readable': { severity: 'error', fix: "find ... -exec test -r {} \\; -print" },
  'find-newermt': { severity: 'error', fix: 'touch -t STAMP ref && find . -newer ref' },
  'find-wholename': { severity: 'error', fix: 'find ... -path PATTERN' },
  'find-maxdepth-late': { severity: 'info', fix: 'put -maxdepth/-mindepth right after the starting path' },
  'find-perm-plus': { severity: 'error', fix: 'find ... -perm -MODE (all bits), or several -perm -BIT tests joined with -o' },
  'find-perm-slash': { severity: 'error', fix: 'find ... -perm -MODE (all bits), or several -perm -BIT tests joined with -o' },
  'find-depth-n': { severity: 'error', fix: 'find . -mindepth N -maxdepth N', fixProbe: 'find-maxdepth' },
  'find-quit': { severity: 'error', fix: 'find ... | head -n 1' },
  'find-empty': { severity: 'error', fix: "find ... -type d -exec sh -c '[ -z \"$(ls -A \"$1\")\" ]' _ {} \\; -print" },
  'find-samefile': { severity: 'error', fix: 'compare inode numbers: find . -inum "$(ls -i FILE | cut -d" " -f1)"' },
  // xargs
  'xargs-r': { severity: 'error', fix: 'check for empty input first' },
  'xargs-empty-runs': { severity: 'info', fix: 'xargs -r (GNU) keeps GNU from running the command on empty input' },
  'xargs-d': { severity: 'error', fix: "tr '\\n' '\\0' | xargs -0 ...", fixProbe: 'xargs-0' },
  'xargs-a': { severity: 'error', fix: 'xargs ... < FILE' },
  'xargs-i-lower': { severity: 'error', fix: 'xargs -I {} ...', fixProbe: 'xargs-I' },
  'xargs-null-long': { severity: 'error', fix: 'xargs -0', fixProbe: 'xargs-0' },
  'xargs-P': { severity: 'error', fix: 'drop -P or run jobs with & and wait' },
  // date
  'date-d-iso': { severity: 'error', fix: "GNU: date -d STR; BSD: date -j -f '%Y-%m-%d' STR — branch on `date --version >/dev/null 2>&1`, or use python3/perl" },
  'date-d-epoch': { severity: 'error', fix: 'GNU: date -d @N; BSD: date -r N — branch on `date --version >/dev/null 2>&1`' },
  'date-d-relative': { severity: 'error', fix: "GNU: date -d '1 day ago'; BSD: date -v-1d — branch on `date --version >/dev/null 2>&1`" },
  'date-d-yesterday': { severity: 'error', fix: 'GNU: date -d yesterday; BSD: date -v-1d — branch on `date --version >/dev/null 2>&1`' },
  'date-v': { severity: 'error', fix: "GNU: date -d '+1 day'; BSD: date -v+1d — branch on `date --version >/dev/null 2>&1`" },
  'date-j-f': { severity: 'error', fix: "GNU: date -d STR — branch on `date --version >/dev/null 2>&1`" },
  'date-pct-N': { severity: 'warning', fix: 'use seconds (%s), or python3 -c "import time; print(time.time_ns())"' },
  'date-r-file': { severity: 'error', fix: 'compare file times with find -newer, or use stat' },
  'date-r-seconds': { severity: 'error', fix: 'GNU: date -d @N; BSD: date -r N' },
  'date-I': { severity: 'error', fix: "date -u +%Y-%m-%dT%H:%M:%SZ" },
  'date-iso-long': { severity: 'error', fix: "date -u +%Y-%m-%dT%H:%M:%SZ" },
  'date-rfc3339': { severity: 'error', fix: "date -u '+%Y-%m-%d %H:%M:%S+00:00'" },
  'date-utc-long': { severity: 'error', fix: 'date -u' },
  'date-pct-dash': { severity: 'warning', fix: "strip zeros yourself: date +%m | sed 's/^0//'" },
  // stat
  'stat-c': { severity: 'error', fix: "file size: wc -c < FILE; otherwise branch: stat -c (GNU/BusyBox) vs stat -f (BSD)" },
  'stat-format-long': { severity: 'error', fix: 'stat -c (GNU/BusyBox) vs stat -f (BSD); file size: wc -c < FILE' },
  'stat-printf': { severity: 'error', fix: 'stat -c (GNU/BusyBox) vs stat -f (BSD); file size: wc -c < FILE' },
  'stat-f-bsd': { severity: 'error', fix: 'stat -c (GNU/BusyBox) vs stat -f (BSD); file size: wc -c < FILE' },
  // readlink / realpath
  'readlink-f': { severity: 'error', fix: 'cd "$(dirname "$p")" && pwd -P' },
  'readlink-e': { severity: 'error', fix: 'readlink -f after test -e' },
  'readlink-m': { severity: 'error', fix: 'build the path yourself; readlink -f needs the parent to exist' },
  'realpath-relative-to': { severity: 'error', fix: "python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' PATH BASE" },
  'realpath-m': { severity: 'error', fix: 'realpath works only on existing paths on macOS; create the parent first' },
  'realpath-cmd': { severity: 'error', fix: 'cd "$(dirname "$p")" && pwd -P' },
  // base64
  'base64-w': { severity: 'error', fix: "base64 | tr -d '\\n'" },
  'base64-wraps': { severity: 'warning', fix: "base64 < FILE | tr -d '\\n'" },
  'base64-D': { severity: 'error', fix: 'base64 -d', fixProbe: 'base64-d' },
  'base64-decode-long': { severity: 'error', fix: 'base64 -d', fixProbe: 'base64-d' },
  // mktemp
  'mktemp-t-prefix': { severity: 'error', fix: 'mktemp "${TMPDIR:-/tmp}/name.XXXXXX"', fixProbe: 'mktemp-template' },
  'mktemp-suffix': { severity: 'error', fix: 'f=$(mktemp "${TMPDIR:-/tmp}/name.XXXXXX") && mv "$f" "$f.txt"', fixProbe: 'mktemp-template' },
  'mktemp-p': { severity: 'error', fix: 'mktemp "DIR/name.XXXXXX"', fixProbe: 'mktemp-template' },
  // sort / head / tail
  'sort-V': { severity: 'error', fix: 'sort -t. -k1,1n -k2,2n -k3,3n' },
  'sort-h': { severity: 'error', fix: 'sort numbers before formatting them' },
  'sort-R': { severity: 'error', fix: "awk 'BEGIN{srand()} {print rand() \"\\t\" $0}' | sort -n | cut -f2-" },
  'head-n-negative': { severity: 'error', fix: "sed '$d' (drop the last line) or awk" },
  'head-c-negative': { severity: 'error', fix: 'compute the length with wc -c and use head -c N' },
  'tail-plus-obsolete': { severity: 'error', fix: 'tail -n +N', fixProbe: 'tail-n-plus' },
  'tail-r': { severity: 'error', fix: "awk '{ a[NR] = $0 } END { for (i = NR; i > 0; i--) print a[i] }'" },
  // ls
  'ls-color': { severity: 'error', fix: 'drop --color in scripts (output is not a terminal)' },
  'ls-time-style': { severity: 'error', fix: 'use stat or find for machine-readable times' },
  'ls-full-time': { severity: 'error', fix: 'use stat for machine-readable times' },
  'ls-group-dirs-first': { severity: 'error', fix: 'list directories and files separately' },
  'ls-option-after-operand': { severity: 'error', fix: 'put options before the file names' },
  // cp / mv / ln / install / chmod / touch
  'cp-parents': { severity: 'error', fix: 'mkdir -p "DEST/$(dirname FILE)" && cp FILE "DEST/FILE"' },
  'cp-t': { severity: 'error', fix: 'cp FILE... DIR' },
  'cp-T': { severity: 'error', fix: 'cp -R SRC/. DEST' },
  'cp-u': { severity: 'error', fix: 'rsync -u, or test with [ SRC -nt DEST ]' },
  'cp-reflink': { severity: 'error', fix: 'plain cp (macOS: cp -c clones on APFS)' },
  'cp-n-exit': { severity: 'warning', fix: 'test for the destination yourself: [ -e DEST ] || cp SRC DEST' },
  'mv-t': { severity: 'error', fix: 'mv FILE... DIR' },
  'ln-r': { severity: 'error', fix: 'compute the relative path yourself, or cd into the link directory first' },
  'install-D': { severity: 'error', fix: 'mkdir -p "$(dirname DEST)" && install SRC DEST' },
  'chmod-reference': { severity: 'error', fix: 'chmod with an explicit mode' },
  'touch-d-natural': { severity: 'error', fix: 'touch -t 202401020304 FILE (or -d 2024-01-02T03:04:05, not on BusyBox)' },
  'touch-date-long': { severity: 'error', fix: 'touch -t 202401020304 FILE' },
  'wc-l-padding': { severity: 'warning', fix: 'compare numbers with -eq, or strip spaces: $(wc -l < FILE | tr -d " ")' },
  'cut-complement': { severity: 'error', fix: 'select the fields you want to keep: cut -d, -f1,3-' },
  'split-d': { severity: 'error', fix: 'drop -d (alphabetic suffixes) or rename afterwards' },
  // awk
  'awk-gensub': { severity: 'error', fix: 'gsub()/sub() on a copy of the string, or run gawk explicitly where it is installed' },
  'awk-strftime': { severity: 'error', fix: 'pass the time in: awk -v now="$(date +%Y)" ...' },
  'awk-systime': { severity: 'error', fix: 'pass the time in: awk -v now="$(date +%s)" ...' },
  'awk-asort': { severity: 'error', fix: 'print the values and pipe them to sort' },
  'awk-match-array': { severity: 'error', fix: 'use RSTART/RLENGTH with substr()' },
  'awk-ignorecase': { severity: 'warning', fix: 'compare tolower($0) against a lowercase pattern' },
  'awk-bitwise': { severity: 'error', fix: 'use arithmetic (int(x/2), x%2) instead of bit functions' },
  'awk-beginfile': { severity: 'error', fix: 'detect a new file with FNR == 1' },
  'awk-fpat': { severity: 'warning', fix: 'split fields manually with match()/substr(), or use a CSV tool' },
  'awk-inplace': { severity: 'error', fix: "awk '...' FILE > FILE.tmp && mv FILE.tmp FILE" },
  'awk-regex-rs': { severity: 'warning', fix: 'RS = "" (paragraph mode) is portable' },
  'awk-interval': { severity: 'warning', fix: 'spell repetitions out: aa instead of a{2}' },
  'awk-nextfile': { severity: 'error', fix: 'track FILENAME and skip lines with next' },
  'awk-length-array': { severity: 'error', fix: 'count elements with a for (k in a) loop' },
  // tar
  'tar-wildcards': { severity: 'error', fix: 'list members with tar -tf and filter with grep' },
  'tar-transform': { severity: 'error', fix: 'stage files in a directory with the final names before archiving' },
  'tar-s': { severity: 'error', fix: 'stage files in a directory with the final names before archiving' },
  'tar-owner': { severity: 'error', fix: 'normalise ownership before archiving' },
  'tar-sort': { severity: 'error', fix: 'pass a sorted file list: find DIR | LC_ALL=C sort | tar -cf out.tar -T -' },
  'tar-mtime': { severity: 'error', fix: 'touch -t STAMP on the files before archiving' },
  // getopt
  'getopt-long': { severity: 'error', fix: 'parse options with the shell builtin getopts and a case for --long names' },
  // missing commands
  'cmd-timeout': { severity: 'error', fix: "perl -e 'alarm shift; exec @ARGV' 5 CMD  (or brew install coreutils → gtimeout)" },
  'cmd-tac': { severity: 'error', fix: "tail -r (BSD) or awk '{ a[NR] = $0 } END { for (i = NR; i > 0; i--) print a[i] }'" },
  'cmd-shuf': { severity: 'error', fix: 'sort -R (macOS, GNU; not BusyBox, which has shuf)' },
  'cmd-numfmt': { severity: 'error', fix: "awk '{ printf \"%.1fK\\n\", $1 / 1024 }'" },
  'cmd-nproc': { severity: 'error', fix: 'getconf _NPROCESSORS_ONLN', fixProbe: 'getconf-nproc' },
  'cmd-stdbuf': { severity: 'error', fix: 'drop stdbuf; many tools have their own line-buffering flag' },
  'cmd-sha256sum': { severity: 'error', fix: 'shasum -a 256 (macOS) / sha256sum (Linux)' },
  'cmd-sha1sum': { severity: 'error', fix: 'shasum -a 1 (macOS) / sha1sum (Linux)' },
  'cmd-sha512sum': { severity: 'error', fix: 'shasum -a 512 (macOS) / sha512sum (Linux)' },
  'cmd-md5sum': { severity: 'error', fix: 'md5 -r (macOS) / md5sum (Linux)' },
  'cmd-md5': { severity: 'error', fix: 'md5sum (present on Linux and macOS 26)', fixProbe: 'cmd-md5sum' },
  'cmd-shasum': { severity: 'error', fix: 'sha256sum (present on Linux, BusyBox and macOS 26)', fixProbe: 'cmd-sha256sum' },
  'cmd-setsid': { severity: 'error', fix: 'nohup CMD & (or perl -e "use POSIX setsid; setsid; exec @ARGV")' },
  'cmd-flock': { severity: 'error', fix: 'use mkdir as a lock: mkdir /tmp/x.lock 2>/dev/null || exit 1' },
  'cmd-getent': { severity: 'error', fix: 'macOS: dscl . -read /Users/NAME, or id NAME' },
  'cmd-free': { severity: 'error', fix: 'macOS: vm_stat / sysctl hw.memsize' },
  'cmd-pidof': { severity: 'error', fix: 'pgrep -x NAME' },
  'cmd-ip': { severity: 'error', fix: 'macOS: ifconfig, ipconfig getifaddr en0, route -n get default' },
  'cmd-ss': { severity: 'error', fix: 'netstat -an or lsof -i' },
  'cmd-xdg-open': { severity: 'error', fix: 'macOS: open' },
  'cmd-watch': { severity: 'error', fix: 'while :; do clear; CMD; sleep 2; done' },
  'cmd-wget': { severity: 'error', fix: 'curl -fLO URL' },
  'cmd-ldd': { severity: 'error', fix: 'macOS: otool -L' },
  'cmd-pbcopy': { severity: 'error', fix: 'Linux: xclip -selection clipboard or wl-copy' },
  'cmd-open': { severity: 'error', fix: 'Linux: xdg-open' },
  'cmd-sw_vers': { severity: 'error', fix: 'guard macOS-only commands with [ "$(uname)" = Darwin ]' },
  'cmd-ditto': { severity: 'error', fix: 'cp -R (or rsync -a)' },
  'cmd-jot': { severity: 'error', fix: 'seq', fixProbe: 'seq-cmd' },
  'cmd-gsed': { severity: 'error', fix: 'call the plain name (sed, date, ...) and write the portable form' },
  'cmd-gawk': { severity: 'error', fix: 'write POSIX awk, or install gawk explicitly' },
  'cmd-bash': { severity: 'error', fix: 'Alpine: apk add --no-cache bash, or write POSIX sh' },
  'cmd-python': { severity: 'error', fix: 'python3' },
  // /bin/sh dialect
  'sh-echo-e': { severity: 'warning', fix: "printf '%b\\n' \"...\"  or  printf 'a\\tb\\n'" },
  'sh-echo-n': { severity: 'warning', fix: "printf '%s' \"...\"" },
  'sh-echo-backslash': { severity: 'warning', fix: "printf 'a\\tb\\n'" },
  'sh-source': { severity: 'error', fix: '. ./FILE' },
  'sh-double-bracket': { severity: 'error', fix: '[ ... ] with = and quoted variables' },
  'sh-test-double-equals': { severity: 'error', fix: '[ "$a" = "$b" ]' },
  'sh-brace-expansion': { severity: 'warning', fix: 'list the words, or use seq' },
  'sh-arrays': { severity: 'error', fix: 'use "$@" (set -- a b c) or a bash shebang/SHELL' },
  'sh-dollar-single-quote': { severity: 'error', fix: "\"$(printf 'a\\tb')\"" },
  'sh-herestring': { severity: 'error', fix: "printf '%s\\n' \"$x\" | cmd" },
  'sh-function-keyword': { severity: 'error', fix: 'name() { ...; }' },
  'sh-substring': { severity: 'error', fix: "printf '%s' \"$x\" | cut -c2-3" },
  'sh-pattern-replace': { severity: 'error', fix: "printf '%s' \"$x\" | sed 's/old/new/g'" },
  'sh-amp-redirect': { severity: 'warning', fix: 'cmd > FILE 2>&1' },
  'sh-pipefail': { severity: 'error', fix: 'use bash (shebang or SHELL := bash), or check each stage' },
  'sh-random': { severity: 'warning', fix: "awk 'BEGIN { srand(); print int(rand() * 32768) }'" },
  'sh-read-p': { severity: 'error', fix: "printf 'prompt: '; read -r var" },
  'sh-let': { severity: 'error', fix: 'x=$((1 + 1))' },
  'sh-arith-command': { severity: 'error', fix: 'x=$((x + 1)), or [ "$((x > 1))" -eq 1 ]' },
  'sh-pushd': { severity: 'error', fix: 'cd DIR && ... && cd - (or a subshell: (cd DIR && ...))' },
  'sh-process-substitution': { severity: 'error', fix: 'write to a temporary file, or pipe' },
  'sh-declare': { severity: 'error', fix: 'plain assignment, export, or readonly' },
  'sh-pipestatus': { severity: 'error', fix: 'use bash, or split the pipeline and check each exit status' },
  'sh-shopt': { severity: 'error', fix: 'use bash, or set -o / set -f for the POSIX options' },
  'sh-printf-v': { severity: 'error', fix: "x=$(printf '%s' ...)" },
  'sh-indirect': { severity: 'error', fix: 'eval "v=\\$$name"' },
  'sh-trap-err': { severity: 'error', fix: 'set -e, or trap ... EXIT and check $?' },
  'sh-plus-equals': { severity: 'error', fix: 'x="${x}more"' },
  // bash versions
  'bash-assoc-array': { severity: 'error', fix: 'macOS /bin/bash is 3.2: use #!/usr/bin/env bash with bash ≥ 4 installed, or avoid associative arrays' },
  'bash-mapfile': { severity: 'error', fix: 'while IFS= read -r line; do arr+=("$line"); done < FILE' },
  'bash-readarray': { severity: 'error', fix: 'while IFS= read -r line; do arr+=("$line"); done < FILE' },
  'bash-case-modification': { severity: 'error', fix: "tr '[:upper:]' '[:lower:]'" },
  'bash-amp-append': { severity: 'error', fix: 'cmd >> FILE 2>&1' },
  'bash-pipe-amp': { severity: 'error', fix: 'cmd 2>&1 | other' },
  'bash-globstar': { severity: 'error', fix: 'find . -name PATTERN' },
  'bash-negative-index': { severity: 'error', fix: '"${arr[${#arr[@]}-1]}"' },
  'bash-test-v': { severity: 'error', fix: '[ -n "${x+set}" ]' },
  'bash-nameref': { severity: 'error', fix: 'pass names and use eval, or restructure' },
  'bash-wait-n': { severity: 'error', fix: 'wait for each PID in turn' },
  'bash-transform-Q': { severity: 'error', fix: "printf '%q' \"$x\"" },
  'bash-epochseconds': { severity: 'warning', fix: '$(date +%s)' },
  'bash-srandom': { severity: 'warning', fix: '$RANDOM, or od -An -N4 -tu4 /dev/urandom' },
  'bash-coproc': { severity: 'error', fix: 'use named pipes (mkfifo)' },
  'bash-printf-time': { severity: 'error', fix: '$(date +FORMAT)' },
  'bash-case-fallthrough': { severity: 'error', fix: 'repeat the commands in each branch' },
  'bash-inherit-errexit': { severity: 'error', fix: 'guard it: shopt -s inherit_errexit 2>/dev/null || true' },
  'bash-lastpipe': { severity: 'error', fix: 'read from a here-doc or process the pipe in a subshell' },
  'bash-nounset-empty-array': { severity: 'warning', fix: '${arr[@]+"${arr[@]}"}  (expands to nothing when arr is empty, on every bash)' },
};

// Commands that exist only on some platforms. appliesTo limits the check to
// the profiles where "missing" is meaningful (stock containers lack many
// everyday tools, so Linux-only tools are only checked against macOS).
// Linux-only tools are checked against hosts whose PATH is the real stock one.
const MAC = ['macos', 'gitbash'];
export const AVAILABILITY = {
  __proto__: null,
  timeout: { probe: 'cmd-timeout', appliesTo: MAC },
  tac: { probe: 'cmd-tac', appliesTo: MAC },
  shuf: { probe: 'cmd-shuf', appliesTo: MAC },
  numfmt: { probe: 'cmd-numfmt' },
  nproc: { probe: 'cmd-nproc', appliesTo: MAC },
  stdbuf: { probe: 'cmd-stdbuf' },
  sha256sum: { probe: 'cmd-sha256sum', appliesTo: MAC },
  sha1sum: { probe: 'cmd-sha1sum', appliesTo: MAC },
  sha512sum: { probe: 'cmd-sha512sum', appliesTo: MAC },
  md5sum: { probe: 'cmd-md5sum', appliesTo: MAC },
  md5: { probe: 'cmd-md5', appliesTo: LINUX },
  shasum: { probe: 'cmd-shasum', appliesTo: ['busybox'] },
  setsid: { probe: 'cmd-setsid', appliesTo: MAC },
  flock: { probe: 'cmd-flock', appliesTo: MAC },
  getent: { probe: 'cmd-getent', appliesTo: MAC },
  free: { probe: 'cmd-free', appliesTo: MAC },
  pidof: { probe: 'cmd-pidof', appliesTo: MAC },
  ip: { probe: 'cmd-ip', appliesTo: MAC },
  ss: { probe: 'cmd-ss', appliesTo: MAC },
  'xdg-open': { probe: 'cmd-xdg-open', appliesTo: MAC },
  watch: { probe: 'cmd-watch', appliesTo: MAC },
  wget: { probe: 'cmd-wget', appliesTo: MAC },
  ldd: { probe: 'cmd-ldd', appliesTo: MAC },
  pbcopy: { probe: 'cmd-pbcopy', appliesTo: LINUX },
  pbpaste: { probe: 'cmd-pbcopy', appliesTo: LINUX },
  open: { probe: 'cmd-open', appliesTo: LINUX },
  ditto: { probe: 'cmd-ditto', appliesTo: LINUX },
  jot: { probe: 'cmd-jot', appliesTo: LINUX },
  gawk: { probe: 'cmd-gawk' },
  python: { probe: 'cmd-python', appliesTo: MAC },
};
for (const c of ['sw_vers', 'defaults', 'launchctl', 'osascript', 'plutil', 'mdfind', 'caffeinate', 'say', 'diskutil', 'scutil', 'networksetup', 'sips', 'security', 'pmset', 'softwareupdate', 'xcrun', 'xcode-select', 'codesign', 'hdiutil', 'mdls', 'textutil', 'afplay', 'screencapture']) {
  AVAILABILITY[c] = { probe: 'cmd-sw_vers', appliesTo: LINUX };
}
for (const c of ['gsed', 'gdate', 'gtimeout', 'greadlink', 'gstat', 'gfind', 'gxargs', 'gsort', 'ghead', 'gtail', 'gcp', 'gmv', 'gln', 'gls', 'gmktemp', 'gbase64', 'grealpath', 'gnproc', 'gshuf', 'gtac', 'gnumfmt', 'gdu', 'gtouch', 'gcut', 'gwc', 'gsplit', 'ggrep', 'gtar', 'gstdbuf', 'gsha256sum', 'gmd5sum']) {
  AVAILABILITY[c] = { probe: 'cmd-gsed' };
}

// ───────────────────────────── matchers ──────────────────────────────

const hit = (probe, node, detail) => ({ probe, node, detail });
const isNum = (s) => typeof s === 'string' && /^[+-]?\d+$/.test(s);

function nextArg(cmd, token) {
  const k = cmd.args.indexOf(token.arg);
  return k >= 0 ? cmd.args[k + 1] : undefined;
}

function sedScripts(cmd, v) {
  const scripts = [];
  for (const t of v.tokens()) {
    if (t.type === 'short' && t.letter === 'e') scripts.push({ value: t.value, node: (t.attached ? t.arg : t.valueArg)?.node });
    if (t.type === 'long' && t.name === 'expression') scripts.push({ value: t.value, node: (t.valueArg || t.arg).node });
  }
  const usesFile = v.short('f') || v.long('file');
  if (!scripts.length && !usesFile) {
    const first = v.tokens().find((t) => t.type === 'operand' || t.type === 'dynamic');
    if (first?.type === 'operand') scripts.push({ value: first.value, node: first.arg.node });
  }
  return scripts.filter((s) => s.value !== null && s.value !== undefined && s.node);
}

function matchSed(cmd, v) {
  const out = [];
  const iTok = v.short('i');
  if (iTok) {
    if (iTok.attached) {
      if (/^[A-Za-z]{1,3}$/.test(iTok.value)) out.push(hit('sed-i-suffix-typo', iTok.arg.node, `-i${iTok.value} keeps a backup named FILE${iTok.value}`));
    } else {
      const next = nextArg(cmd, iTok);
      const nv = next?.value;
      if (nv === undefined) { /* nothing follows */ } else if (nv === '-e' || nv === '-f' || nv?.startsWith('--expression') || nv?.startsWith('--file')) {
        out.push(hit('sed-i-e-separate', iTok.arg.node));
      } else if (nv === '') {
        out.push(hit('sed-i-empty-separate', next.node));
      } else if (nv && /^\.[A-Za-z0-9_.~-]*$/.test(nv)) {
        out.push(hit('sed-i-empty-separate', next.node, `BSD-style suffix argument ${nv}`));
      } else {
        out.push(hit('sed-i-nosuffix', iTok.arg.node));
      }
    }
  }
  const extended = !!(v.short('E') || v.short('r') || v.long('regexp-extended'));
  if (v.short('r')) out.push(hit('sed-r', v.short('r').arg.node));
  if (v.short('z') || v.long('null-data', 'zero-terminated')) out.push(hit('sed-z', (v.short('z') || v.long('null-data', 'zero-terminated')).arg.node));
  if (v.short('u') || v.long('unbuffered')) out.push(hit('sed-u', (v.short('u') || v.long('unbuffered')).arg.node));
  for (const t of v.tokens()) {
    if (t.type !== 'long') continue;
    if (t.name === 'in-place') out.push(hit('sed-long-in-place', t.arg.node));
    else if (t.name === 'regexp-extended') out.push(hit('sed-long-regexp-extended', t.arg.node));
    else if (t.name === 'expression') out.push(hit('sed-long-expression', t.arg.node));
    else if (t.name === 'quiet' || t.name === 'silent') out.push(hit('sed-long-quiet', t.arg.node));
    else if (['separate', 'posix', 'sandbox', 'debug', 'follow-symlinks', 'line-length', 'file'].includes(t.name)) out.push(hit('sed-long-expression', t.arg.node, `--${t.name}: BSD sed has no long options`));
  }
  for (const s of sedScripts(cmd, v)) {
    const seen = new Set();
    for (const f of scanSed(s.value, { extended })) {
      if (seen.has(f.probe)) continue;
      seen.add(f.probe);
      out.push(hit(f.probe, s.node, null));
    }
  }
  return out;
}

function grepPatterns(v) {
  const pats = [];
  for (const t of v.tokens()) {
    if (t.type === 'short' && t.letter === 'e' && t.value != null) pats.push({ value: t.value, node: (t.attached ? t.arg : t.valueArg).node });
    if (t.type === 'long' && t.name === 'regexp' && t.value != null) pats.push({ value: t.value, node: (t.valueArg || t.arg).node });
  }
  if (!pats.length && !v.short('f') && !v.long('file')) {
    const first = v.tokens().find((t) => t.type === 'operand' || t.type === 'dynamic');
    if (first?.type === 'operand') pats.push({ value: first.value, node: first.arg.node, isOperand: true });
  }
  return pats;
}

function matchGrep(cmd, v) {
  const out = [];
  if (cmd.name === 'egrep') out.push(hit('grep-egrep', cmd.nameNode));
  if (cmd.name === 'fgrep') out.push(hit('grep-fgrep', cmd.nameNode));
  const perl = v.short('P') || v.long('perl-regexp');
  if (perl) out.push(hit('grep-P', perl.arg.node));
  const fixed = v.short('F') || v.long('fixed-strings') || cmd.name === 'fgrep';
  const pats = grepPatterns(v);
  if (!perl && !fixed) {
    for (const p of pats) {
      if (/\\[dD]/.test(p.value)) out.push(hit('grep-escape-d', p.node));
      if (/\\[sS]/.test(p.value)) out.push(hit('grep-ere-s', p.node));
      if (/\\[wW]/.test(p.value)) out.push(hit('grep-ere-w', p.node));
      if (/\\[bB<>]/.test(p.value)) out.push(hit('grep-ere-b', p.node));
    }
  }
  const rec = v.short('r') || v.short('R') || v.long('recursive', 'dereference-recursive');
  if (rec) {
    const operands = v.tokens().filter((t) => t.type === 'operand' || t.type === 'dynamic');
    const needed = pats.some((p) => p.isOperand) ? 1 : 0;
    if (operands.length <= needed) out.push(hit('grep-r-nopath', rec.arg.node));
  }
  if (v.long('include')) out.push(hit('grep-include', v.long('include').arg.node));
  if (v.long('exclude-dir')) out.push(hit('grep-exclude-dir', v.long('exclude-dir').arg.node));
  const late = v.tokens().find((t) => (t.type === 'short' || t.type === 'long') && t.afterOperand);
  if (late) out.push(hit('grep-option-after-operand', late.arg.node));
  return out;
}

// Options before the starting path: POSIX -H/-L/-P, GNU -O/-D, and BSD
// -E -X -d -s -x (which may be clustered, as in `find -dx .`).
const FIND_GLOBAL = /^-([HLPEXdsx]+|O\d*|D)$/;
function matchFind(cmd) {
  const out = [];
  const a = cmd.args;
  let i = 0;
  while (i < a.length && a[i].value && FIND_GLOBAL.test(a[i].value)) {
    const v = a[i].value;
    if (/^-[HLPEXdsx]+$/.test(v)) {
      if (v.includes('E')) out.push(hit('find-E', a[i].node));
      else if (/[Xdsx]/.test(v)) out.push(hit('find-bsd-options', a[i].node));
    }
    if (v === '-D' || v === '-f') i++;
    i++;
  }
  const first = a[i];
  if (!first || (first.value && (first.value.startsWith('-') || first.value === '(' || first.value === '!'))) {
    out.push(hit('find-nopath', cmd.nameNode));
  }
  let sawTest = false;
  for (let k = i; k < a.length; k++) {
    const val = a[k].value;
    if (!val) continue;
    if (/^-(exec|execdir|ok|okdir)$/.test(val)) {
      while (k < a.length && a[k].value !== ';' && !(a[k].value === '+' && a[k - 1]?.value === '{}')) k++;
      sawTest = true;
      continue;
    }
    switch (val) {
      case '-printf': case '-fprintf': out.push(hit('find-printf', a[k].node)); break;
      case '-regextype': out.push(hit('find-regextype', a[k].node)); break;
      case '-executable': out.push(hit('find-executable', a[k].node)); break;
      case '-readable': case '-writable': out.push(hit('find-readable', a[k].node)); break;
      case '-wholename': case '-iwholename': out.push(hit('find-wholename', a[k].node)); break;
      case '-quit': out.push(hit('find-quit', a[k].node)); break;
      case '-empty': out.push(hit('find-empty', a[k].node)); break;
      case '-samefile': out.push(hit('find-samefile', a[k].node)); break;
      case '-maxdepth': case '-mindepth': if (sawTest) out.push(hit('find-maxdepth-late', a[k].node)); break;
      case '-perm': {
        const m = a[k + 1]?.value;
        if (m?.startsWith('+')) out.push(hit('find-perm-plus', a[k + 1].node));
        if (m?.startsWith('/')) out.push(hit('find-perm-slash', a[k + 1].node));
        break;
      }
      case '-depth':
        if (isNum(a[k + 1]?.value)) out.push(hit('find-depth-n', a[k].node));
        break;
      default:
        if (/^-newer[aBcmt][aBcmt]$/.test(val) || val === '-newermt') out.push(hit('find-newermt', a[k].node));
    }
    if (/^-(name|iname|path|ipath|type|size|mtime|mmin|newer|perm|user|group|regex|iregex|print|print0|prune|delete|ls)$/.test(val)) sawTest = true;
  }
  return out;
}

function matchXargs(cmd, v) {
  const out = [];
  const stop = v.tokens().findIndex((t) => t.type === 'operand' || t.type === 'dynamic');
  const toks = stop < 0 ? v.tokens() : v.tokens().slice(0, stop);
  const find = (pred) => toks.find(pred);
  const d = find((t) => (t.type === 'short' && t.letter === 'd') || (t.type === 'long' && t.name === 'delimiter'));
  if (d) out.push(hit('xargs-d', d.arg.node));
  const af = find((t) => (t.type === 'short' && t.letter === 'a') || (t.type === 'long' && t.name === 'arg-file'));
  if (af) out.push(hit('xargs-a', af.arg.node));
  const il = find((t) => t.type === 'short' && t.letter === 'i');
  if (il) out.push(hit('xargs-i-lower', il.arg.node));
  const nl = find((t) => t.type === 'long' && t.name === 'null');
  if (nl) out.push(hit('xargs-null-long', nl.arg.node));
  const r = find((t) => (t.type === 'short' && t.letter === 'r') || (t.type === 'long' && t.name === 'no-run-if-empty'));
  const replace = find((t) => (t.type === 'short' && (t.letter === 'I' || t.letter === 'i')) || (t.type === 'long' && t.name === 'replace'));
  if (r) out.push(hit('xargs-r', r.arg.node));
  else if (!replace) out.push(hit('xargs-empty-runs', cmd.nameNode));
  const p = find((t) => (t.type === 'short' && t.letter === 'P') || (t.type === 'long' && t.name === 'max-procs'));
  if (p) out.push(hit('xargs-P', p.arg.node));
  return out;
}

const RELATIVE_DATE = /\b(ago|yesterday|tomorrow|now|today|next|last|this|day|days|week|weeks|month|months|year|years|hour|hours|minute|minutes|min|second|seconds|sec|fortnight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|[+-]\s*\d+\s*[a-z]/i;

function matchDate(cmd, v) {
  const out = [];
  for (const t of v.tokens()) {
    if ((t.type === 'short' && t.letter === 'd') || (t.type === 'long' && t.name === 'date')) {
      const s = t.value;
      const node = t.arg.node;
      if (s === null || s === undefined) out.push(hit('date-d-iso', node));
      else if (s.startsWith('@')) out.push(hit('date-d-epoch', node));
      else if (/^\s*(yesterday|tomorrow|now|today)\s*$/i.test(s)) out.push(hit('date-d-yesterday', node));
      else if (RELATIVE_DATE.test(s)) out.push(hit('date-d-relative', node));
      else out.push(hit('date-d-iso', node));
    }
    if (t.type === 'short' && t.letter === 'v') out.push(hit('date-v', t.arg.node));
    if (t.type === 'short' && t.letter === 'j') out.push(hit('date-j-f', t.arg.node));
    if (t.type === 'short' && t.letter === 'r' && t.value != null) out.push(hit(isNum(t.value) ? 'date-r-seconds' : 'date-r-file', t.arg.node));
    if (t.type === 'short' && t.letter === 'I') out.push(hit('date-I', t.arg.node));
    if (t.type === 'long' && t.name === 'iso-8601') out.push(hit('date-iso-long', t.arg.node));
    if (t.type === 'long' && t.name === 'rfc-3339') out.push(hit('date-rfc3339', t.arg.node));
    if (t.type === 'long' && (t.name === 'utc' || t.name === 'universal')) out.push(hit('date-utc-long', t.arg.node));
    if (t.type === 'operand' && t.value.startsWith('+')) {
      if (/%N/.test(t.value)) out.push(hit('date-pct-N', t.arg.node));
      if (/%-[a-zA-Z]/.test(t.value)) out.push(hit('date-pct-dash', t.arg.node));
    }
  }
  return out;
}

function matchStat(cmd, v) {
  const out = [];
  const c = v.short('c');
  if (c) out.push(hit('stat-c', c.arg.node));
  if (v.long('format')) out.push(hit('stat-format-long', v.long('format').arg.node));
  if (v.long('printf')) out.push(hit('stat-printf', v.long('printf').arg.node));
  for (let k = 0; k < cmd.args.length; k++) {
    const val = cmd.args[k].value;
    if (val === '-f' && /%/.test(cmd.args[k + 1]?.value || '')) out.push(hit('stat-f-bsd', cmd.args[k].node));
    else if (val && /^-f%/.test(val)) out.push(hit('stat-f-bsd', cmd.args[k].node));
  }
  return out;
}

function optionAfterOperand(probe, letters = null) {
  return (cmd, v) => {
    const late = v.tokens().find((t) => (t.type === 'short' || t.type === 'long') && t.afterOperand && (!letters || (t.type === 'short' && letters.includes(t.letter))));
    return late ? [hit(probe, late.arg.node)] : [];
  };
}

function flagRules(pairs) {
  // pairs: [[probe, shortLetters, longNames]]
  return (cmd, v) => {
    const out = [];
    for (const [probe, letters, longs] of pairs) {
      const t = v.tokens().find((x) => (x.type === 'short' && letters && letters.includes(x.letter)) || (x.type === 'long' && longs && longs.includes(x.name)));
      if (t) out.push(hit(probe, t.arg.node));
    }
    return out;
  };
}

function matchAwk(cmd, v) {
  const out = [];
  const inc = v.tokens().find((t) => t.type === 'short' && t.letter === 'i');
  if (inc && inc.value === 'inplace') out.push(hit('awk-inplace', inc.arg.node));
  if (v.short('f') || v.long('file')) return out;
  const prog = v.tokens().find((t) => t.type === 'operand' || t.type === 'dynamic');
  if (!prog || prog.type !== 'operand') return out;
  // Drop string literals so words inside messages do not count.
  const code = prog.value.replace(/"(\\.|[^"\\])*"/g, '""');
  const node = prog.arg.node;
  const checks = [
    [/\bgensub\s*\(/, 'awk-gensub'],
    [/\bstrftime\s*\(/, 'awk-strftime'],
    [/\bsystime\s*\(/, 'awk-systime'],
    [/\basorti?\s*\(/, 'awk-asort'],
    [/\bmatch\s*\(([^()]|\([^()]*\))*,([^()]|\([^()]*\))*,/, 'awk-match-array'],
    [/\bIGNORECASE\b/, 'awk-ignorecase'],
    [/\b(and|or|xor|lshift|rshift|compl)\s*\(/, 'awk-bitwise'],
    [/\b(BEGINFILE|ENDFILE)\b/, 'awk-beginfile'],
    [/\b(FPAT|FIELDWIDTHS|PROCINFO)\b/, 'awk-fpat'],
    [/\bnextfile\b/, 'awk-nextfile'],
  ];
  for (const [re, probe] of checks) if (re.test(code)) out.push(hit(probe, node));
  if (/\bRS\s*=\s*"(\\.|[^"]){2,}"/.test(prog.value)) out.push(hit('awk-regex-rs', node));
  if (/\/[^/\n]*[^\\]\{\d+(,\d*)?\}[^/\n]*\//.test(code)) out.push(hit('awk-interval', node));
  return out;
}

function matchTar(cmd, v) {
  const out = [];
  const longs = { wildcards: 'tar-wildcards', transform: 'tar-transform', xform: 'tar-transform', owner: 'tar-owner', group: 'tar-owner', sort: 'tar-sort', mtime: 'tar-mtime' };
  for (const t of v.tokens()) {
    if (t.type === 'long' && longs[t.name]) out.push(hit(longs[t.name], t.arg.node));
    if (t.type === 'short' && t.letter === 's' && t.value && /^(.).*\1.*\1[a-z]*$/.test(t.value) && /^[^\w\s]/.test(t.value)) out.push(hit('tar-s', t.arg.node));
  }
  return out;
}

export const MATCHERS = {
  __proto__: null,
  sed: [matchSed],
  grep: [matchGrep],
  egrep: [matchGrep],
  fgrep: [matchGrep],
  find: [matchFind],
  xargs: [matchXargs],
  date: [matchDate],
  stat: [matchStat],
  readlink: [flagRules([['readlink-e', 'e'], ['readlink-m', 'm'], ['readlink-f', 'f']])],
  realpath: [
    (cmd) => [hit('realpath-cmd', cmd.nameNode)],
    flagRules([['realpath-relative-to', null, ['relative-to', 'relative-base']], ['realpath-m', 'm', ['canonicalize-missing']]]),
  ],
  base64: [(cmd, v) => {
    const out = flagRules([['base64-w', 'w', ['wrap']], ['base64-D', 'D'], ['base64-decode-long', null, ['decode']]])(cmd, v);
    const decoding = v.short('d') || v.short('D') || v.long('decode');
    if (!decoding && !v.short('w') && !v.long('wrap') && cmd.inSubst) out.push(hit('base64-wraps', cmd.nameNode));
    return out;
  }],
  mktemp: [(cmd, v) => {
    const out = [];
    if (v.long('suffix')) out.push(hit('mktemp-suffix', v.long('suffix').arg.node));
    const p = v.short('p') || v.long('tmpdir');
    if (p) out.push(hit('mktemp-p', p.arg.node));
    const t = v.short('t');
    if (t) {
      const tmpl = v.tokens().find((x) => x.type === 'operand' || x.type === 'dynamic');
      const text = tmpl ? (tmpl.value ?? tmpl.arg.text) : '';
      if (!/XXX/.test(text)) out.push(hit('mktemp-t-prefix', t.arg.node));
    }
    return out;
  }],
  sort: [flagRules([['sort-V', 'V', ['version-sort']], ['sort-h', 'h', ['human-numeric-sort']], ['sort-R', 'R', ['random-sort']]]), optionAfterOperand('sort-option-after-operand')],
  head: [(cmd, v) => {
    const out = [];
    for (const t of v.tokens()) {
      if (t.type === 'short' && t.letter === 'n' && t.value?.startsWith('-')) out.push(hit('head-n-negative', t.arg.node));
      if (t.type === 'short' && t.letter === 'c' && t.value?.startsWith('-')) out.push(hit('head-c-negative', t.arg.node));
      if (t.type === 'long' && t.name === 'lines' && t.value?.startsWith('-')) out.push(hit('head-n-negative', t.arg.node));
      if (t.type === 'long' && t.name === 'bytes' && t.value?.startsWith('-')) out.push(hit('head-c-negative', t.arg.node));
    }
    return out;
  }, optionAfterOperand('head-option-after-operand')],
  tail: [(cmd, v) => {
    const out = [];
    const first = v.tokens().find((t) => t.type === 'operand');
    if (first && /^\+\d+$/.test(first.value) && v.tokens().indexOf(first) === v.tokens().findIndex((t) => t.type === 'operand')) out.push(hit('tail-plus-obsolete', first.arg.node));
    if (v.short('r')) out.push(hit('tail-r', v.short('r').arg.node));
    return out;
  }, optionAfterOperand('tail-option-after-operand')],
  ls: [flagRules([['ls-color', null, ['color', 'colour']], ['ls-time-style', null, ['time-style']], ['ls-full-time', null, ['full-time']], ['ls-group-dirs-first', null, ['group-directories-first']]]), optionAfterOperand('ls-option-after-operand')],
  cp: [flagRules([['cp-parents', null, ['parents']], ['cp-t', 't', ['target-directory']], ['cp-T', 'T', ['no-target-directory']], ['cp-u', 'u', ['update']], ['cp-reflink', null, ['reflink']], ['cp-n-exit', 'n', ['no-clobber']]]), optionAfterOperand('cp-option-after-operand')],
  mv: [flagRules([['mv-t', 't', ['target-directory']]]), optionAfterOperand('mv-option-after-operand')],
  ln: [flagRules([['ln-r', 'r', ['relative']]]), optionAfterOperand('ln-option-after-operand')],
  install: [flagRules([['install-D', 'D']])],
  chmod: [flagRules([['chmod-reference', null, ['reference']]]), optionAfterOperand('chmod-option-after-operand', 'Rvfch')],
  chown: [flagRules([['chmod-reference', null, ['reference']]])],
  chgrp: [flagRules([['chmod-reference', null, ['reference']]])],
  rm: [optionAfterOperand('rm-option-after-operand')],
  mkdir: [optionAfterOperand('mkdir-option-after-operand')],
  cat: [optionAfterOperand('cat-option-after-operand')],
  wc: [optionAfterOperand('wc-option-after-operand')],
  touch: [(cmd, v) => {
    const out = [];
    const d = v.short('d');
    if (d && d.value != null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?$/.test(d.value)) out.push(hit('touch-d-natural', d.arg.node));
    if (v.long('date')) out.push(hit('touch-date-long', v.long('date').arg.node));
    return out;
  }, optionAfterOperand('touch-option-after-operand')],
  cut: [flagRules([['cut-complement', null, ['complement']]])],
  split: [flagRules([['split-d', 'd', ['numeric-suffixes']]])],
  awk: [matchAwk],
  gawk: [matchAwk],
  mawk: [matchAwk],
  nawk: [matchAwk],
  tar: [matchTar],
  getopt: [flagRules([['getopt-long', 'ol', ['options', 'longoptions', 'long']]])],
  bash: [(cmd) => [hit('cmd-bash', cmd.nameNode)]],
};

export function matchCommand(cmd, view) {
  const out = [];
  const matchers = MATCHERS[cmd.name];
  if (matchers) {
    view ??= makeView(cmd);
    for (const m of matchers) out.push(...m(cmd, view));
  }
  const avail = AVAILABILITY[cmd.name];
  if (avail) out.push(hit(avail.probe, cmd.nameNode));
  return out;
}

export function appliesTo(probeId, cmdName) {
  if (cmdName && AVAILABILITY[cmdName]?.probe === probeId) return AVAILABILITY[cmdName].appliesTo || null;
  if (probeId === 'cmd-bash') return ['busybox'];
  return null;
}
