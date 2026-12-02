// Turns files into shell snippets ("units") with the context they run in:
// which shell, which platforms, and how to map snippet positions back to the
// file. Supported: shell scripts, Makefiles, package.json scripts, GitHub
// Actions workflows and composite actions, Dockerfiles.
import { readFileSync, statSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join, basename, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
// The YAML parser is ~100 ms to load, so it is imported only for workflow files.
let YAML = null;
const loadYaml = async () => (YAML ||= await import('../vendor/yaml/dist/index.js'));
const isMap = (n) => YAML.isMap(n);
const isSeq = (n) => YAML.isSeq(n);
const isScalar = (n) => YAML.isScalar(n);
import { lineIndex } from './engine.js';
import { profileLabel } from './profiles.js';

// ───────────────────────────── discovery ─────────────────────────────

const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', 'coverage', '.terraform', '.tox', 'bower_components', 'Pods', '.gradle']);

export function classify(file) {
  const base = basename(file);
  const norm = file.split(sep).join('/');
  if (/(^|\/)node_modules\//.test(norm)) return null;
  if (/^(GNUmakefile|makefile|Makefile)$/.test(base) || /\.mk$/.test(base)) return 'makefile';
  if (base === 'package.json') return 'package';
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(norm)) return 'workflow';
  if (base === 'action.yml' || base === 'action.yaml') return 'action';
  if (/^(Dockerfile|Containerfile)([.-].+)?$/i.test(base) || /\.(dockerfile|containerfile)$/i.test(base)) return 'dockerfile';
  if (/\.(sh|bash|dash|ash|ksh|zsh)$/.test(base)) return 'script';
  if (!base.includes('.') || /^\.?[a-z0-9_-]+$/i.test(base)) {
    const head = readHead(file);
    if (head.startsWith('#!') && shebangShell(head.split('\n')[0])?.shell) return 'script';
  }
  return null;
}

function readHead(file) {
  try {
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, 256, 0);
    closeSync(fd);
    return buf.subarray(0, n).toString('utf8');
  } catch { return ''; }
}

function git(dir, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }, (err, out) => resolve(err ? null : out));
  });
}

// Tracked and untracked (not ignored) files. Listing untracked files walks the
// tree, so both queries run at the same time.
async function gitFiles(dir) {
  const [cached, others] = await Promise.all([
    git(dir, ['ls-files', '-z', '--cached']),
    git(dir, ['ls-files', '-z', '--others', '--exclude-standard']),
  ]);
  if (cached === null) return null;
  return [...cached.split('\0'), ...(others || '').split('\0')].filter(Boolean).map((f) => join(dir, f));
}

function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!IGNORE_DIRS.has(e.name)) walk(join(dir, e.name), out); } else if (e.isFile()) out.push(join(dir, e.name));
  }
}

// Cheap name-only test: can this path be something we lint?
const MAYBE = /(^|[\\/])(GNUmakefile|makefile|Makefile|package\.json|action\.ya?ml|Dockerfile[^\\/]*|Containerfile[^\\/]*|[^\\/]*\.(mk|sh|bash|dash|ash|ksh|zsh|dockerfile|containerfile|ya?ml)|[^\\/.]+|\.[^\\/.]+)$/i;

export async function discover(paths) {
  const files = [];
  const seenFiles = new Set();
  const seenDirectories = new Set();
  for (const p of paths) {
    const key = resolve(p);
    if (seenFiles.has(key) || seenDirectories.has(key)) continue;
    let st;
    try { st = statSync(p); } catch { throw new Error(`no such file or directory: ${p}`); }
    if (st.isFile()) {
      const kind = classify(p) || guessExplicit(p);
      if (kind) {
        seenFiles.add(key);
        files.push({ path: p, kind });
      }
      continue;
    }
    seenDirectories.add(key);
    const list = (await gitFiles(p)) || (() => { const o = []; walk(p, o); return o; })();
    for (const f of list) {
      if (!MAYBE.test(f)) continue;
      const fileKey = resolve(f);
      if (seenFiles.has(fileKey)) continue;
      const kind = classify(f);
      if (!kind) continue;
      let s;
      try { s = statSync(f); } catch { continue; }
      if (s.isFile() && s.size <= 2_000_000) {
        seenFiles.add(fileKey);
        files.push({ path: f, kind });
      }
    }
  }
  return files;
}

// A file named on the command line: lint it as a script unless it is clearly
// something else (another language, or a non-shell shebang).
function guessExplicit(p) {
  const head = readHead(p);
  if (head.startsWith('#!')) return shebangShell(head.split('\n')[0])?.shell ? 'script' : null;
  if (/\.[a-z0-9]+$/i.test(basename(p)) && !/\.(sh|bash|txt|cmd|command|in)$/i.test(p)) return null;
  return 'script';
}

// ───────────────────────────── helpers ───────────────────────────────

export function shebangShell(line) {
  const m = /^#!\s*(\S+)(?:\s+(.*))?$/.exec(line.trim());
  if (!m) return null;
  let prog = m[1];
  const rest = (m[2] || '').trim();
  if (/(^|\/)env$/.test(prog)) {
    const parts = rest.split(/\s+/).filter((x) => x && !x.startsWith('-') && !x.includes('='));
    prog = parts[0] || '';
  }
  const base = prog.replace(/^.*\//, '');
  if (['sh', 'dash', 'ash', 'posh'].includes(base)) return { shell: 'sh', interpreter: prog };
  if (/^bash(\d.*)?$/.test(base)) return { shell: 'bash', interpreter: prog };
  if (base === 'zsh') return { shell: 'zsh', interpreter: prog };
  if (/^(ksh|mksh|pdksh|ksh93)$/.test(base)) return { shell: 'unknown', interpreter: prog };
  return { shell: null, interpreter: prog };
}

// Builds a snippet from pieces of the original text while remembering where
// every snippet character came from.
class Builder {
  constructor() { this.parts = []; this.map = []; }
  push(str, origin, step = 1) {
    for (let i = 0; i < str.length; i++) { this.parts.push(str[i]); this.map.push(step ? origin + i : origin); }
  }
  get src() { return this.parts.join(''); }
  mapper(li, fallback) {
    const map = this.map;
    return (i) => li.pos(map[Math.min(i, map.length - 1)] ?? fallback);
  }
}

// GitHub expressions ${{ ... }} become same-length placeholders.
function maskExpressions(s) {
  return s.replace(/\$\{\{[\s\S]*?\}\}/g, (m) => 'X'.repeat(m.length));
}

// ───────────────────────────── shell scripts ─────────────────────────

function scriptUnits(file, text) {
  const li = lineIndex(text);
  const first = text.split('\n', 1)[0];
  const sb = first.startsWith('#!') ? shebangShell(first) : null;
  if (sb && sb.shell === null) return [];
  let shell = sb?.shell || 'unknown';
  if (!sb && /\.bash$/.test(file)) shell = 'bash';
  if (!sb && /\.zsh$/.test(file)) shell = 'zsh';
  const unit = { file, kind: 'script', src: text, shell, label: null, map: li.pos, lineText: li.line, targets: null };
  if (sb?.shell === 'bash') unit.fileProbes = [{ probe: 'cmd-bash', index: 0, length: first.length }];
  return [unit];
}

// ───────────────────────────── Makefiles ─────────────────────────────

function makefileUnits(file, text) {
  const li = lineIndex(text);
  const lines = text.split('\n');
  const starts = [];
  let off = 0;
  for (const l of lines) { starts.push(off); off += l.length + 1; }

  const vars = {};
  let shell = 'sh';
  let oneshell = false;
  for (const l of lines) {
    if (/^\.ONESHELL\s*:/.test(l)) oneshell = true;
    const m = /^(?:export\s+|override\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*(?::{1,3}=|\?=|=|!=)\s*(.*)$/.exec(l);
    if (m && !l.startsWith('\t')) {
      const [, name, value] = m;
      if (name === 'SHELL') shell = /bash/.test(value) ? 'bash' : /(^|\/)(sh|dash|ash)\b/.test(value) ? 'sh' : 'unknown';
      else if (!/[$\\]/.test(value)) vars[name] = value.trim();
    }
  }

  const units = [];
  let inRule = false;
  let ruleLabel = null;
  let ruleBuilder = null;

  const flushRule = () => {
    if (ruleBuilder && ruleBuilder.map.length) units.push(makeUnit(ruleBuilder, ruleLabel));
    ruleBuilder = null;
  };
  const makeUnit = (b, label) => ({ file, kind: 'makefile', src: b.src, shell, label, map: b.mapper(li, 0), lineText: li.line, targets: null });

  // Adds one recipe line (with its backslash continuations) to a builder.
  const addRecipe = (b, i, firstLine) => {
    let k = i;
    let text0 = lines[k].slice(1);
    let base = starts[k] + 1;
    if (firstLine) {
      const pm = /^[@+\- \t]*/.exec(text0)[0];
      text0 = text0.slice(pm.length);
      base += pm.length;
    }
    for (;;) {
      transformMake(b, text0, base, vars);
      if (text0.endsWith('\\') && k + 1 < lines.length) {
        b.push('\n', starts[k] + lines[k].length);
        k++;
        let next = lines[k];
        let nb = starts[k];
        if (next.startsWith('\t')) { next = next.slice(1); nb++; }
        text0 = next;
        base = nb;
        continue;
      }
      return k;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('\t')) {
      if (!inRule) continue;
      if (oneshell) {
        ruleBuilder ||= new Builder();
        if (ruleBuilder.map.length) ruleBuilder.push('\n', starts[i] - 1);
        i = addRecipe(ruleBuilder, i, ruleBuilder.map.length === 0);
      } else {
        const b = new Builder();
        i = addRecipe(b, i, true);
        if (b.map.length) units.push(makeUnit(b, ruleLabel));
      }
      continue;
    }
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    if (/^(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|sinclude)\b/.test(t)) continue;
    flushRule();
    const assign = /^(?:export\s+|override\s+|private\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*(?::{1,3}=|\?=|\+=|!=|=)/.test(line);
    const rule = !assign && /^[^\s#=][^=#]*?:(?![:=])/.exec(line);
    if (rule) {
      inRule = true;
      ruleLabel = `make ${line.slice(0, line.indexOf(':')).trim()}`;
      const semi = line.indexOf(';', rule[0].length);
      if (semi >= 0 && !/^\s*$/.test(line.slice(semi + 1))) {
        const b = new Builder();
        transformMake(b, line.slice(semi + 1), starts[i] + semi + 1, vars);
        units.push(makeUnit(b, ruleLabel));
      }
    } else {
      inRule = false;
    }
  }
  flushRule();
  return units;
}

// Make expansions → shell text. $$ becomes $, $(VAR) is resolved when VAR
// is a plain value and becomes a placeholder word otherwise.
function transformMake(b, s, base, vars) {
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c !== '$') { b.push(c, base + i); i++; continue; }
    const n = s[i + 1];
    if (n === '$') { b.push('$', base + i); i += 2; continue; }
    if (n === '(' || n === '{') {
      const close = n === '(' ? ')' : '}';
      let depth = 0;
      let j = i + 1;
      for (; j < s.length; j++) {
        if (s[j] === n) depth++;
        else if (s[j] === close && --depth === 0) break;
      }
      const inner = s.slice(i + 2, j);
      const value = vars[inner];
      if (value !== undefined) b.push(value, base + i, 0);
      else b.push('MAKEVAR', base + i, 0);
      i = j + 1;
      continue;
    }
    if (n) { b.push('MAKEVAR', base + i, 0); i += 2; continue; }
    b.push(c, base + i);
    i++;
  }
}

// ───────────────────────────── package.json ──────────────────────────

// Minimal JSON reader that keeps the position of every string character.
function jsonWithPositions(text) {
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const str = () => {
    const chars = [];
    const pos = [];
    i++; // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        const e = text[i + 1];
        const at = i;
        if (e === 'u') { chars.push(String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16))); pos.push(at); i += 6; continue; }
        chars.push({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] ?? e);
        pos.push(at);
        i += 2;
        continue;
      }
      chars.push(text[i]);
      pos.push(i);
      i++;
    }
    i++;
    return { type: 'string', value: chars.join(''), pos };
  };
  const val = () => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const entries = [];
      ws();
      if (text[i] === '}') { i++; return { type: 'object', entries }; }
      for (;;) {
        ws();
        const k = str();
        ws();
        i++; // :
        const v = val();
        entries.push([k.value, v]);
        ws();
        if (text[i] === ',') { i++; continue; }
        i++;
        return { type: 'object', entries };
      }
    }
    if (c === '[') {
      i++;
      const items = [];
      ws();
      if (text[i] === ']') { i++; return { type: 'array', items }; }
      for (;;) {
        items.push(val());
        ws();
        if (text[i] === ',') { i++; continue; }
        i++;
        return { type: 'array', items };
      }
    }
    if (c === '"') return str();
    const m = /^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(text.slice(i, i + 40));
    if (!m) throw new Error(`invalid JSON at offset ${i}`);
    i += m[0].length;
    return { type: 'literal' };
  };
  return val();
}

function packageUnits(file, text) {
  const li = lineIndex(text);
  let root;
  try { root = jsonWithPositions(text); } catch { return []; }
  if (root.type !== 'object') return [];
  const scripts = root.entries.find(([k]) => k === 'scripts')?.[1];
  if (!scripts || scripts.type !== 'object') return [];
  const units = [];
  for (const [name, v] of scripts.entries) {
    if (v.type !== 'string' || !v.value.trim()) continue;
    const pos = v.pos;
    units.push({ file, kind: 'package', src: v.value, shell: 'sh', label: `npm script "${name}"`, map: (k) => li.pos(pos[Math.min(k, pos.length - 1)] ?? 0), lineText: li.line, targets: null });
  }
  return units;
}

// ───────────────────────────── Docker images ─────────────────────────

const DEBIAN_BASED = new Set(['node', 'python', 'ruby', 'golang', 'rust', 'openjdk', 'eclipse-temurin', 'amazoncorretto', 'php', 'perl', 'gcc', 'maven', 'gradle', 'elixir', 'erlang', 'haskell', 'swift', 'julia', 'r-base', 'nginx', 'httpd', 'postgres', 'mysql', 'mariadb', 'redis', 'mongo', 'buildpack-deps', 'debian', 'bitnami/minideb', 'jenkins/jenkins', 'clojure', 'dart', 'composer']);

export function imageProfile(image) {
  if (!image || /\$/.test(image)) return null;
  const ref = image.toLowerCase().split('@')[0];
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  const repo = colon > slash ? ref.slice(0, colon) : ref;
  const tag = colon > slash ? ref.slice(colon + 1) : '';
  const name = repo.replace(/^(docker\.io\/)?(library\/)?/, '');
  const last = name.slice(name.lastIndexOf('/') + 1);
  if (last === 'scratch' || /distroless/.test(name)) return 'none';
  if (last === 'alpine' || last === 'busybox' || /(^|[-.])alpine/.test(tag)) return 'busybox';
  if (/^(fedora|rockylinux|almalinux|centos|oraclelinux|amazonlinux|archlinux)$/.test(last) || /(^|\/)ubi\d*(-minimal|-micro|-init)?$/.test(name) || /redhat/.test(name)) return 'fedora';
  if (last === 'ubuntu') {
    if (!tag || tag === 'latest' || /^(26\.|2[7-9]\.|resolute|rolling|devel)/.test(tag)) return 'uutils';
    return 'gnu';
  }
  if (DEBIAN_BASED.has(name) || DEBIAN_BASED.has(last) || /(bookworm|bullseye|trixie|buster|slim|jammy|noble|focal)/.test(tag)) return 'gnu';
  return null;
}

// ───────────────────────────── Dockerfiles ───────────────────────────

function dockerfileUnits(file, text) {
  const li = lineIndex(text);
  const lines = text.split('\n');
  const starts = [];
  let off = 0;
  for (const l of lines) { starts.push(off); off += l.length + 1; }
  let escape = '\\';
  for (const l of lines) {
    const m = /^#\s*escape\s*=\s*(\S)/i.exec(l);
    if (m) { escape = m[1]; break; }
    if (!/^#/.test(l) && l.trim()) break;
  }
  const units = [];
  const stages = {};
  let profile = null;
  let shell = 'sh';
  let stageName = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^\s*([A-Za-z]+)(\s+|$)/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const instr = m[1].toUpperCase();
    // Collect continuation lines. Docker drops comment and blank lines inside
    // an instruction before joining, so they do not end it.
    let end = i;
    let continuing = lines[i].replace(/\s+$/, '').endsWith(escape);
    while (continuing && end + 1 < lines.length) {
      end++;
      if (/^\s*(#.*)?$/.test(lines[end])) continue;
      continuing = lines[end].replace(/\s+$/, '').endsWith(escape);
    }
    const argStart = starts[i] + m[0].length;

    if (instr === 'FROM') {
      const words = line.slice(m[0].length).trim().split(/\s+/).filter((w) => !w.startsWith('--'));
      const image = words[0];
      const as = words.findIndex((w) => w.toLowerCase() === 'as');
      stageName = as >= 0 ? words[as + 1]?.toLowerCase() : null;
      profile = stages[image?.toLowerCase()] !== undefined ? stages[image.toLowerCase()] : imageProfile(image);
      if (stageName) stages[stageName] = profile;
      shell = 'sh';
    } else if (instr === 'SHELL') {
      const body = lines.slice(i, end + 1).join('\n').slice(m[0].length);
      shell = /bash/.test(body) ? 'bash' : /pwsh|powershell|cmd/.test(body) ? 'skip' : 'sh';
    } else if (instr === 'RUN' && shell !== 'skip' && profile !== 'none') {
      const targets = profile ? [profile] : null;
      const label = profile ? `RUN in a ${profileLabel(profile)} stage` : 'RUN';
      let rest = text.slice(argStart, starts[end] + lines[end].length);
      let restBase = argStart;
      // drop RUN flags such as --mount=... --network=...
      for (;;) {
        const fm = /^\s*--[a-z-]+(=\S+)?/.exec(rest);
        if (!fm) break;
        rest = rest.slice(fm[0].length);
        restBase += fm[0].length;
      }
      const heredoc = /^\s*<<-?\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?/.exec(rest);
      if (heredoc) {
        const tag = heredoc[1];
        let k = end + 1;
        while (k < lines.length && lines[k].trim() !== tag) k++;
        const b = new Builder();
        for (let x = end + 1; x < k; x++) b.push(lines[x] + '\n', starts[x]);
        units.push({ file, kind: 'dockerfile', src: b.src, shell, label, map: b.mapper(li, starts[i]), lineText: li.line, targets });
        i = k;
        continue;
      }
      const trimmed = rest.trim();
      if (trimmed.startsWith('[')) {
        try {
          const arr = JSON.parse(trimmed.replace(new RegExp(`\\${escape}\\n`, 'g'), ''));
          const ci = arr.indexOf('-c');
          if (/^(\/bin\/)?(ba)?sh$/.test(arr[0]) && ci > 0 && typeof arr[ci + 1] === 'string') {
            const at = text.indexOf(JSON.stringify(arr[ci + 1]).slice(1, 12), restBase);
            units.push({ file, kind: 'dockerfile', src: arr[ci + 1], shell: /bash/.test(arr[0]) ? 'bash' : 'sh', label, map: (k) => li.pos((at >= 0 ? at : restBase) + k), lineText: li.line, targets });
          }
        } catch { /* not JSON */ }
      } else {
        // Comment lines inside an instruction are removed by Docker.
        const b = new Builder();
        const parts = rest.split('\n');
        let p = restBase;
        parts.forEach((part, idx) => {
          if (idx > 0 && /^\s*#/.test(part)) b.push(' '.repeat(part.length), p);
          else b.push(escape !== '\\' ? part.replace(new RegExp(`\\${escape}$`), '\\') : part, p);
          if (idx < parts.length - 1) b.push('\n', p + part.length);
          p += part.length + 1;
        });
        units.push({ file, kind: 'dockerfile', src: b.src, shell, label, map: b.mapper(li, restBase), lineText: li.line, targets });
      }
    }
    i = end;
  }
  return units;
}

// ───────────────────────────── GitHub Actions ────────────────────────

export function runnerProfiles(label) {
  const l = String(label).toLowerCase();
  if (/^macos/.test(l)) return ['macos'];
  if (/^ubuntu-(26|27|28)\./.test(l)) return ['uutils'];
  if (/^ubuntu/.test(l)) return ['gnu'];
  if (/^windows/.test(l)) return ['gitbash'];
  return null;
}

function scalarMapper(node, text) {
  const [start, end] = node.range;
  const type = node.type;
  if (type === 'BLOCK_LITERAL' || type === 'BLOCK_FOLDED') {
    const value = String(node.value);
    const firstContent = value.search(/[^ \n]/);
    const headerEnd = text.indexOf('\n', start);
    if (firstContent === -1 || headerEnd === -1 || headerEnd >= end) return () => start;
    let source = headerEnd + 1;
    const lines = text.slice(source, end).split('\n');
    const firstLine = lines.find((line) => /[^ \r]/.test(line));
    if (!firstLine) return () => start;
    const preservedIndent = firstContent - (value.lastIndexOf('\n', firstContent) + 1);
    const indent = firstLine.search(/[^ ]/) - preservedIndent;

    // Folding changes the separators between lines. The content of each
    // physical line still appears in order, with its indentation removed.
    const spans = [];
    let next = 0;
    for (const line of lines) {
      const content = line.slice(indent).replace(/\r$/, '');
      if (/[^ ]/.test(content)) {
        const offset = value.indexOf(content, next);
        if (offset !== -1) {
          spans.push({ offset, source: source + indent, length: content.length });
          next = offset + content.length;
        }
      }
      source += line.length + 1;
    }
    return (k) => {
      let lo = -1;
      let hi = spans.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (spans[mid].offset <= k) lo = mid;
        else hi = mid - 1;
      }
      if (lo === -1) return headerEnd + 1;
      const span = spans[lo];
      return span.source + Math.min(k - span.offset, span.length);
    };
  }
  const shift = type === 'QUOTE_DOUBLE' || type === 'QUOTE_SINGLE' ? 1 : 0;
  return (k) => start + shift + k;
}

const get = (map, key) => (isMap(map) ? map.get(key, true) : undefined);
const js = (node) => (node && typeof node.toJSON === 'function' ? node.toJSON() : node && isScalar(node) ? node.value : node);

function shellOf(spec) {
  if (!spec) return null;
  const s = String(spec).trim().toLowerCase();
  if (/^(\S*\/)?bash\b/.test(s)) return 'bash';
  if (/^(\S*\/)?(sh|dash|ash)\b/.test(s)) return 'sh';
  return 'skip';
}

function workflowUnits(file, text, kind) {
  const li = lineIndex(text);
  let doc;
  try { doc = YAML.parseDocument(text, { keepSourceTokens: false }); } catch { return []; }
  if (doc.errors?.length) return [];
  const root = doc.contents;
  if (!isMap(root)) return [];
  const units = [];

  const stepUnits = (steps, { targets, defaultShell, jobLabel, explicitBash = false }) => {
    if (!isSeq(steps)) return;
    steps.items.forEach((step, idx) => {
      if (!isMap(step)) return;
      const run = get(step, 'run');
      if (!run || !isScalar(run) || typeof run.value !== 'string') return;
      const shellSpec = js(get(step, 'shell'));
      let shell = shellSpec ? shellOf(shellSpec) : defaultShell;
      let tg = targets;
      // Windows runners default to PowerShell; only bash steps (Git Bash) are shell.
      if (tg && tg.includes('gitbash') && !(shellSpec ? shell === 'bash' : explicitBash)) tg = tg.filter((t) => t !== 'gitbash');
      if (tg && !tg.length) return;
      if (shell === 'skip') return;
      const name = js(get(step, 'name'));
      const map = scalarMapper(run, text);
      units.push({
        file, kind, src: maskExpressions(run.value), shell: shell || 'bash',
        label: `${jobLabel}${name ? ` step "${name}"` : ` step ${idx + 1}`}`,
        map: (k) => li.pos(map(k)), lineText: li.line, targets: tg,
      });
    });
  };

  if (kind === 'action') {
    const runs = get(root, 'runs');
    if (js(get(runs, 'using')) === 'composite') stepUnits(get(runs, 'steps'), { targets: null, defaultShell: 'bash', jobLabel: 'composite action' });
    return units;
  }

  const wfShell = shellOf(js(get(get(get(root, 'defaults'), 'run'), 'shell')));
  const jobs = get(root, 'jobs');
  if (!isMap(jobs)) return units;
  for (const pair of jobs.items) {
    const jobId = js(pair.key);
    const job = pair.value;
    if (!isMap(job)) continue;
    const matrix = js(get(get(job, 'strategy'), 'matrix')) || {};
    const runsOn = js(get(job, 'runs-on'));
    const labels = [];
    const expand = (v) => {
      if (Array.isArray(v)) { v.forEach(expand); return; }
      if (v && typeof v === 'object') { expand(v.labels); return; }
      if (typeof v !== 'string') return;
      const em = /^\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(v.trim());
      if (em) {
        const vals = [];
        const mv = matrix[em[1]];
        if (Array.isArray(mv)) vals.push(...mv);
        for (const inc of matrix.include || []) if (inc && inc[em[1]] !== undefined) vals.push(inc[em[1]]);
        vals.forEach(expand);
        return;
      }
      labels.push(v);
    };
    expand(runsOn);
    let targets = null;
    const prof = new Set();
    let unknown = labels.length === 0;
    for (const l of labels) {
      const p = runnerProfiles(l);
      if (p) p.forEach((x) => prof.add(x)); else if (!/^(self-hosted|linux|x64|arm64|macos|windows)$/i.test(l)) unknown = true;
    }
    if (prof.size && !unknown) targets = [...prof];
    const container = js(get(job, 'container'));
    const image = typeof container === 'string' ? container : container?.image;
    const cprof = image ? imageProfile(image) : null;
    if (cprof && cprof !== 'none') targets = [cprof];
    const jobShell = shellOf(js(get(get(get(job, 'defaults'), 'run'), 'shell'))) || wfShell;
    const defaultShell = jobShell || (container ? 'sh' : 'bash');
    stepUnits(get(job, 'steps'), { targets, defaultShell, jobLabel: `job "${jobId}"`, explicitBash: jobShell === 'bash' });
  }
  return units;
}

// ───────────────────────────── entry ─────────────────────────────────

export async function unitsForFile(path, kind) {
  const text = readFileSync(path, 'utf8');
  if (kind === 'workflow' || kind === 'action') await loadYaml();
  switch (kind) {
    case 'script': return scriptUnits(path, text);
    case 'makefile': return makefileUnits(path, text);
    case 'package': return packageUnits(path, text);
    case 'workflow': return workflowUnits(path, text, 'workflow');
    case 'action': return workflowUnits(path, text, 'action');
    case 'dockerfile': return dockerfileUnits(path, text);
    default: return [];
  }
}

export function displayPath(p, cwd = process.cwd()) {
  const r = relative(cwd, p);
  return r && !r.startsWith('..') ? r : p;
}
