import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommand } from '../src/lint.js';
import { scanSed } from '../src/sedscript.js';

const ALL = ['macos', 'gnu', 'uutils', 'busybox', 'fedora'];
const rules = async (cmd, opts = {}) => (await checkCommand(cmd, { targets: opts.targets || ALL, shell: opts.shell || 'unknown' }))
  .filter((f) => opts.info || f.severity !== 'info').map((f) => f.rule).sort();

// [command, expected rule ids (subset that must appear), options]
const POSITIVE = [
  ["sed -i 's/a/b/' f", ['sed-i-nosuffix']],
  ["sed -i -e 's/a/b/' f", ['sed-i-e-separate']],
  ["sed -i '' 's/a/b/' f", ['sed-i-empty-separate']],
  ["sed -i .orig 's/a/b/' f", ['sed-i-empty-separate']],
  ["sed -ie 's/a/b/' f", ['sed-i-suffix-typo']],
  ["sed --in-place 's/a/b/' f", ['sed-long-in-place']],
  ["sed 's/a\\+/b/' f", ['sed-bre-plus']],
  ["sed -E 's/\\s+/ /g' f", ['sed-class-s']],
  ["sed '1a hello' f", ['sed-append-oneliner']],
  ["sed '/x/{s/a/b/}' f", ['sed-brace-nosemicolon']],
  ["sed ':a;N;$!ba;s/\\n/ /g' f", ['sed-label-semicolon']],
  ["sed -n '1~2p' f", ['sed-addr-step']],
  ["grep -P '\\d+' f", ['grep-P']],
  ["grep -E 'v\\d' f", ['grep-escape-d']],
  ['find -name x', ['find-nopath']],
  ["find . -printf '%f\\n'", ['find-printf']],
  ['find . -perm /111', ['find-perm-slash']],
  ['find . -perm +111', ['find-perm-plus']],
  ['find . -depth 2', ['find-depth-n']],
  ["find . -name '*.o' | xargs -d '\\n' rm", ['xargs-d']],
  ['xargs -a list.txt echo', ['xargs-a']],
  ["date -d '1 day ago' +%F", ['date-d-relative']],
  ['date -d @0', ['date-d-epoch']],
  ['date -v+1d', ['date-v']],
  ['date -r 86400', ['date-r-seconds']],
  ['date --iso-8601=seconds', ['date-iso-long']],
  ['stat -c %s f', ['stat-c']],
  ['stat -f %z f', ['stat-f-bsd']],
  ['readlink -e .', ['readlink-e']],
  ['realpath --relative-to=a b', ['realpath-relative-to']],
  ['echo "$(base64 f)"', ['base64-wraps']],
  ['base64 -D f', ['base64-D']],
  ['mktemp -t build', ['mktemp-t-prefix']],
  ['mktemp --suffix=.json', ['mktemp-suffix']],
  ['head -n -1 f', ['head-n-negative']],
  ['tail +2 f', ['tail-plus-obsolete']],
  ['tail -r f', ['tail-r']],
  ['ls dir -la', ['ls-option-after-operand']],
  ['rm build -rf', ['rm-option-after-operand']],
  ['ls --time-style=+%F -l', ['ls-time-style']],
  ['cp --parents a/b/c out/', ['cp-parents']],
  ['cp -t dest a b', ['cp-t']],
  ['ln -sr a b', ['ln-r']],
  ['install -D a b/c', ['install-D']],
  ["touch -d 'yesterday' f", ['touch-d-natural']],
  ['cut -d, -f2 --complement f', ['cut-complement']],
  ["awk '{ print gensub(/a/, \"b\", \"g\") }' f", ['awk-gensub']],
  ["awk 'BEGIN { IGNORECASE = 1 } /x/' f", ['awk-ignorecase']],
  ["awk 'BEGIN { print strftime(\"%Y\") }'", ['awk-strftime']],
  ['tar --sort=name -cf a.tar d', ['tar-sort']],
  ["tar --transform 's/^d/e/' -cf a.tar d", ['tar-transform']],
  ["getopt -o ab --long all -- \"$@\"", ['getopt-long']],
  ['timeout 5 make', ['cmd-timeout']],
  ['tac log', ['cmd-tac']],
  ['make -j"$(nproc)"', ['cmd-nproc']],
  ['pbcopy < f', ['cmd-pbcopy']],
  ['gsed -i s/a/b/ f', ['cmd-gsed']],
  ['python script.py', ['cmd-python']],
  ['sudo sed -i s/a/b/ /etc/hosts', ['sed-i-nosuffix']],
  ['env LC_ALL=C sed -i s/a/b/ f', ['sed-i-nosuffix']],
  ["find . -name '*.txt' -exec sed -i 's/a/b/' {} +", ['sed-i-nosuffix']],
  ["find . -type f | xargs sed -i 's/a/b/'", ['sed-i-nosuffix']],
  ["sh -c 'sed -i s/a/b/ f'", ['sed-i-nosuffix']],
  ['if [ "$(wc -l < f)" = 3 ]; then :; fi', ['wc-l-padding']],
];

for (const [cmd, expected, opts] of POSITIVE) {
  test(`flags: ${cmd}`, async () => {
    const got = await rules(cmd, opts);
    for (const e of expected) assert.ok(got.includes(e), `expected ${e} in [${got.join(', ')}]`);
  });
}

// Portable forms must stay quiet on every platform.
const NEGATIVE = [
  "sed -i.bak 's/a/b/' f && rm f.bak",
  "sed -E 's/[[:space:]]+/ /g' f",
  "sed -e ':a' -e 'N' -e '$!ba' -e 's/\\n/ /g' f",
  "sed '/x/{s/a/b/;}' f",
  "sed 's/a/b/' f > f.tmp && mv f.tmp f",
  "grep -E '[[:digit:]]+' f",
  "grep -rn TODO .",
  "find . -name '*.o' -type f -delete",
  'find . -mindepth 2 -maxdepth 2',
  'find . -perm -100',
  "printf '%s\\n' a b | xargs -I {} echo {}",
  'xargs -0 rm < list',
  'date -u +%Y-%m-%dT%H:%M:%SZ',
  'mktemp "${TMPDIR:-/tmp}/x.XXXXXX"',
  'tail -n +2 f',
  'ls -la dir',
  'rm -rf build',
  'cp -R src/. dest',
  'getconf _NPROCESSORS_ONLN',
  "awk '{ print $1 }' f",
  'tar -czf out.tgz dir',
  'git log --oneline -n 5',
  'npm run build',
  'touch -d 2024-01-02T03:04:05 f',
  'echo "$(wc -l < f)"',
  "command -v gsed >/dev/null && echo yes",
];

for (const cmd of NEGATIVE) {
  test(`quiet: ${cmd}`, async () => {
    assert.deepEqual(await rules(cmd), []);
  });
}

test('shell dialect checks follow the shell', async () => {
  assert.ok((await rules('[[ -n $x ]] && source ./env', { shell: 'sh' })).includes('sh-double-bracket'));
  assert.deepEqual(await rules('[[ -n $x ]] && source ./env', { shell: 'bash' }), []);
  assert.ok((await rules('declare -A m', { shell: 'bash', targets: ['macos'] })).includes('bash-assoc-array'));
  assert.deepEqual(await rules('declare -A m', { shell: 'bash', targets: ['gnu', 'fedora'] }), []);
  assert.deepEqual(await rules('declare -A m', { shell: 'unknown' }), []);
  // ${#arr[@]} is fine under set -u; "${arr[@]}" is not on bash 3.2
  assert.deepEqual(await rules('set -u; a=(); echo ${#a[@]}', { shell: 'bash', targets: ['macos'] }), []);
  assert.ok((await rules('set -u; a=(); echo "${a[@]}"', { shell: 'bash', targets: ['macos'] })).includes('bash-nounset-empty-array'));
});

test('availability checks only where they matter', async () => {
  assert.deepEqual(await rules('timeout 5 true', { targets: ['gnu', 'fedora'] }), []);
  assert.deepEqual(await rules('pbcopy < f', { targets: ['macos'] }), []);
});

test('unrecognized command names that match Object properties do not abort linting', async () => {
  const script = "constructor -c 'sed -i s/a/b/ f'\ntoString --help\n__proto__ status\nsed -i s/a/b/ f";
  const findings = await checkCommand(script, { targets: ['macos'] });
  assert.deepEqual(findings.map(({ rule, line }) => [rule, line]), [['sed-i-nosuffix', 4]]);
});

test('findings carry positions and evidence', async () => {
  const [f] = await checkCommand("echo hi && sed -i 's/a/b/' f", { targets: ['macos', 'gnu'] });
  assert.equal(f.rule, 'sed-i-nosuffix');
  assert.equal(f.line, 1);
  assert.equal(f.column, 16);
  assert.deepEqual(f.broken.map((b) => b.target), ['macos']);
  assert.equal(f.broken[0].verified, true);
  assert.deepEqual(f.works, ['gnu']);
  assert.ok(f.fix.includes('-i.bak'));
});

test('multiline commands preserve the original finding ranges and line text', async () => {
  const script = "echo ok\r\n\n  sed -i 's/a/b/' f\n\tgrep -P pattern f\n";
  const findings = await checkCommand(script, { targets: ['macos'] });
  assert.deepEqual(findings.map(({ line, column, endLine, endColumn, snippet }) => (
    [line, column, endLine, endColumn, snippet]
  )), [
    [3, 7, 3, 9, "  sed -i 's/a/b/' f"],
    [4, 7, 4, 9, '\tgrep -P pattern f'],
  ]);
});

test('sed scanner reads scripts like sed does', () => {
  const probes = (s, o) => scanSed(s, o).map((x) => x.probe);
  assert.deepEqual(probes('s/a\\+/b/'), ['sed-bre-plus']);
  assert.deepEqual(probes('s/a+/b/', { extended: true }), []);
  assert.deepEqual(probes('s/a/\\+/'), [], 'replacement escapes are not regex');
  assert.deepEqual(probes('s|a/b|c|g'), []);
  assert.deepEqual(probes('s/[\\+]/x/'), [], 'inside a bracket expression');
  assert.deepEqual(probes('/x/{p;p}'), ['sed-brace-nosemicolon']);
  assert.deepEqual(probes('/x/{p;p;}'), []);
  assert.deepEqual(probes('$!N;P;D'), []);
  assert.deepEqual(probes(':a\nN\n$!ba\ns/\\n/ /g'), []);
  assert.deepEqual(probes(':a;N;$!ba'), ['sed-label-semicolon']);
  assert.deepEqual(probes('1i\\\nhello'), []);
  assert.deepEqual(probes('1i hello'), ['sed-insert-oneliner']);
  assert.deepEqual(probes('s/a/b/I'), ['sed-I-flag']);
  assert.deepEqual(probes('0,/re/d'), ['sed-addr-zero']);
});

test('xargs info note: GNU runs the command once on empty input', async () => {
  assert.ok((await rules('find . -name x | xargs rm', { info: true })).includes('xargs-empty-runs'));
  assert.ok(!(await rules('find . -name x | xargs -I {} rm {}', { info: true })).includes('xargs-empty-runs'));
});

test('platform guards: each branch is judged only for the platforms that reach it', async () => {
  const both = `if [ "$(uname)" = Darwin ]; then sed -i '' 's/a/b/' f; else sed -i 's/a/b/' f; fi`;
  assert.deepEqual(await rules(both), []);
  const caseForm = `case "$(uname -s)" in Darwin*) stat -f %z f ;; Linux*) stat -c %s f ;; esac`;
  assert.deepEqual(await rules(caseForm, { targets: ['macos', 'gnu'] }), []);
  const gnuCheck = `if date --version >/dev/null 2>&1; then date -d yesterday; else date -v-1d; fi`;
  assert.deepEqual(await rules(gnuCheck, { targets: ['macos', 'gnu', 'uutils'] }), []);
  const andOr = `[ "$(uname)" = Darwin ] && sed -i '' s/a/b/ f || sed -i s/a/b/ f`;
  assert.deepEqual(await rules(andOr, { targets: ['macos', 'gnu'] }), []);
  const hasCheck = `if command -v nproc >/dev/null; then n=$(nproc); else n=$(sysctl -n hw.ncpu); fi`;
  assert.deepEqual(await rules(hasCheck), []);
  // Unguarded code is still checked, and a wrong guard does not hide the bug.
  const wrong = `if [ "$(uname)" = Linux ]; then sed -i '' s/a/b/ f; fi`;
  assert.ok((await rules(wrong, { targets: ['macos', 'gnu'] })).includes('sed-i-empty-separate'));
  const nested = `if [ "$(uname)" = Darwin ]; then sh -c "sed -i '' s/a/b/ f"; fi`;
  assert.deepEqual(await rules(nested, { targets: ['macos', 'gnu'] }), []);
});

test('empty arrays under set -u: only arrays that can really be empty', async () => {
  const r = (code) => rules(`set -u\n${code}`, { shell: 'bash', targets: ['macos'] });
  assert.deepEqual(await r('a=(x); a+=(y); cmd "${a[@]}"'), [], 'starts non-empty');
  assert.deepEqual(await r('a=(); for f in *; do a+=("$f"); done; cmd "${a[@]}"'), [], 'filled in a loop');
  assert.deepEqual(await r('a=(); [ -n "$v" ] && a=(--v); cmd ${a[@]+"${a[@]}"}'), [], 'safe idiom');
  assert.ok((await r('a=(); [ -n "$v" ] && a+=(--v); cmd "${a[@]}"')).includes('bash-nounset-empty-array'), 'conditional fill');
  assert.ok((await r('a=($(ls)); cmd "${a[@]}"')).includes('bash-nounset-empty-array'), 'from a command');
  assert.ok((await r('mapfile -t lines < f; printf "%s" "${lines[@]}"')).includes('bash-nounset-empty-array'), 'mapfile');
});

test('find: BSD option clusters and mktemp templates from variables', async () => {
  assert.deepEqual(await rules('find -dx . -type f -delete', { targets: ['macos'] }), []);
  assert.ok((await rules('find -dx . -type f -delete', { targets: ['gnu'] })).includes('find-bsd-options'));
  assert.deepEqual(await rules('tmp=$(mktemp -t "z$prog.XXXXXXXXXX")'), []);
});
