// Shell parsing on top of tree-sitter-bash: extracts every simple command
// (with static argument values where they are knowable) and every syntax
// feature that only some shells understand.
import { fileURLToPath } from 'node:url';

let parserPromise = null;

export function getParser() {
  parserPromise ||= (async () => {
    const { Parser, Language } = await import('../vendor/web-tree-sitter/tree-sitter.js');
    await Parser.init();
    const lang = await Language.load(fileURLToPath(new URL('../vendor/tree-sitter-bash/tree-sitter-bash.wasm', import.meta.url)));
    const parser = new Parser();
    parser.setLanguage(lang);
    return parser;
  })();
  return parserPromise;
}

// ───────────────────────────── static values ─────────────────────────────

function unescapeBare(text) {
  // Unquoted word: backslash quotes the next character; backslash-newline vanishes.
  return text.replace(/\\\n/g, '').replace(/\\(.)/gs, '$1');
}

function unescapeDouble(text) {
  return text.replace(/\\\n/g, '').replace(/\\([$`"\\])/g, '$1');
}

function decodeAnsiC(body) {
  const map = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|u[0-9a-fA-F]{1,4}|c.|.)/gs, (m, e) => {
    if (map[e] !== undefined) return map[e];
    if (e[0] === 'x' || e[0] === 'u') return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    if (e[0] === 'c') return String.fromCharCode(e.charCodeAt(1) & 31);
    return m;
  });
}

/** The literal string a word evaluates to, or null when it depends on expansions. */
export function staticValue(node) {
  if (!node) return null;
  switch (node.type) {
    case 'word':
    case 'number':
    case 'regex':
    case 'extglob_pattern':
      return unescapeBare(node.text);
    case 'raw_string':
      return node.text.slice(1, -1);
    case 'ansi_c_string':
      return decodeAnsiC(node.text.slice(2, -1));
    case 'string':
    case 'translated_string': {
      for (const c of node.namedChildren) if (c.type !== 'string_content') return null;
      const body = node.type === 'string' ? node.text.slice(1, -1) : node.text.slice(2, -1);
      return unescapeDouble(body);
    }
    case 'concatenation': {
      let out = '';
      let covered = 0;
      for (const c of node.namedChildren) {
        const v = staticValue(c);
        if (v === null) return null;
        out += v;
        covered += c.endIndex - c.startIndex;
      }
      // Some tokens (e.g. "{" "}") are anonymous; fall back to the raw text.
      if (covered !== node.endIndex - node.startIndex) {
        if (/[$`]/.test(node.text)) return null;
        return unescapeBare(node.text.replace(/'([^']*)'/g, '$1').replace(/"([^"$`\\]*)"/g, '$1'));
      }
      return out;
    }
    default:
      return null;
  }
}

// ───────────────────────────── extraction ────────────────────────────────

const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'exec', 'nohup', 'nice', 'time', 'timeout', 'stdbuf', 'caffeinate', 'chronic', 'unbuffer']);
export const SHELLS = { __proto__: null, sh: 'sh', dash: 'sh', ash: 'sh', bash: 'bash', zsh: 'zsh', ksh: 'unknown', mksh: 'unknown' };

function argRecord(node, index) {
  return { node, index, text: node.text, value: staticValue(node) };
}

function commandName(node) {
  const nameNode = node.childForFieldName('name');
  if (!nameNode) return null;
  const v = staticValue(nameNode.namedChild(0) || nameNode);
  if (v === null || v === '') return null;
  return { raw: v, name: v.includes('/') ? v.slice(v.lastIndexOf('/') + 1) : v, node: nameNode };
}

// Innermost construct that decides whether `node` runs: a loop, a condition, or neither.
function contextKind(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'function_definition' || p.type === 'program') return 'plain';
    if (p.type === 'if_statement' || p.type === 'elif_clause' || p.type === 'else_clause' || p.type === 'case_item') return 'cond';
    if (p.type === 'list') return 'cond';
    if (p.type === 'for_statement' || p.type === 'c_style_for_statement' || p.type === 'while_statement') return 'loop';
  }
  return 'plain';
}

// ${name[@]+...}: the alternate-value form only expands when name is set.
function insideAlternate(node, name) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'expansion' && p.children.some((c) => c.type === '+' || c.type === ':+')) {
      const sub = p.namedChildren.find((c) => c.type === 'subscript');
      if (sub && sub.childForFieldName('name')?.text === name) return true;
    }
  }
  return false;
}

// True when a $(...) inside `node` produces output from wc (BSD wc pads counts).
function wcInSubstitution(node) {
  for (const s of node.descendantsOfType('command_substitution')) {
    for (const c of s.descendantsOfType('command')) {
      const n = c.childForFieldName('name');
      if (n && n.text.replace(/^.*\//, '') === 'wc') return true;
    }
  }
  return false;
}

function insideSubstitution(node) {
  for (let p = node.parent; p; p = p.parent) if (p.type === 'command_substitution') return true;
  return false;
}

// Strips wrappers such as sudo/env/timeout and returns the wrapped command.
function unwrapArgs(name, args) {
  let i = 0;
  const v = (k) => args[k]?.value;
  switch (name) {
    case 'sudo':
    case 'doas':
      while (i < args.length && v(i)?.startsWith('-')) {
        if (v(i) === '--') { i++; break; }
        if (/^-[ugpCDrtUTh]$/.test(v(i))) i++;
        i++;
      }
      break;
    case 'env':
      while (i < args.length) {
        const a = v(i);
        if (a === undefined || a === null) return null;
        if (a === '--') { i++; break; }
        if (a === '-u' || a === '-C' || a === '-P') { i += 2; continue; }
        if (a === '-S' || a.startsWith('-S')) return null;
        if (a.startsWith('-')) { i++; continue; }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) { i++; continue; }
        break;
      }
      break;
    case 'command':
    case 'builtin':
      while (i < args.length && /^-[pvV]+$/.test(v(i) || '')) i++;
      if (args.length > i && /^-[vV]/.test(v(0) || '')) return null; // command -v: lookup only
      break;
    case 'exec':
      while (i < args.length && /^-[cl]+$/.test(v(i) || '')) i++;
      if (v(i) === '-a') i += 2;
      break;
    case 'nice':
      if (v(0) === '-n') i = 2; else if (/^-\d+$/.test(v(0) || '') || /^-n\d+$/.test(v(0) || '')) i = 1;
      break;
    case 'time':
      while (i < args.length && /^-[pv]$/.test(v(i) || '')) i++;
      break;
    case 'timeout':
      while (i < args.length && v(i)?.startsWith('-')) {
        if (/^-[sk]$/.test(v(i))) i++;
        i++;
      }
      i++; // duration
      break;
    case 'stdbuf':
      while (i < args.length && v(i)?.startsWith('-')) { if (/^-[ioe]$/.test(v(i))) i++; i++; }
      break;
    default:
      break;
  }
  return i < args.length ? i : null;
}

// ───────────────────────────── platform guards ─────────────────────────
// Code such as `if [ "$(uname)" = Darwin ]; then sed -i '' ...; else sed -i
// ...; fi` is already portable. Each command remembers which platforms can
// reach it, so a branch is only judged for the platforms that run it.

const ALL_PROFILES = ['macos', 'gnu', 'uutils', 'busybox', 'fedora', 'gitbash'];
const LINUX_PROFILES = ['gnu', 'uutils', 'busybox', 'fedora'];
const GNU_VERSION_FLAG = /\b(sed|date|stat|grep|find|xargs|ls|cp|mv|readlink|realpath|base64|sort|head|tail|touch|mktemp|du|wc|cut|tr|split|ln|install|awk)\s+--version\b/;

/** What a condition implies when it is true: { yes: Set | null, has: name | null } */
export function conditionGuard(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const bang = /^!\s/.test(t) || /^if !\s/.test(t);
  const neq = /!=/.test(t);
  let yes = null;
  if (/uname|OSTYPE/.test(t)) {
    if (/darwin|macos/i.test(t)) yes = ['macos'];
    else if (/mingw|msys|cygwin|windows/i.test(t)) yes = ['gitbash'];
    else if (/linux/i.test(t)) yes = LINUX_PROFILES;
    if (yes && neq) yes = ALL_PROFILES.filter((p) => !yes.includes(p));
  } else if (GNU_VERSION_FLAG.test(t)) {
    // `X --version` succeeds for GNU and uutils tools (and bsdtar), not BSD or BusyBox.
    yes = /\btar\s+--version/.test(t) ? ['macos', 'gnu', 'uutils', 'fedora'] : ['gnu', 'uutils', 'fedora'];
  } else if (/BASH_VERSINFO|BASH_VERSION/.test(t) && /[>]=?\s*['"]?[45]|-ge\s+['"]?[45]|-gt\s+['"]?3/.test(t)) {
    yes = ['gnu', 'uutils', 'busybox', 'fedora'];
  }
  const has = /\b(?:command\s+-v|which|type(?:\s+-[pP])?|hash)\s+([A-Za-z0-9_.+-]+)/.exec(t)?.[1] || null;
  if (!yes && !has) return null;
  if (bang) return { yes: yes ? ALL_PROFILES.filter((p) => !yes.includes(p)) : null, has: null, notHas: has };
  return { yes, has, notHas: null };
}

function narrow(guard, g, negate = false) {
  if (!g) return guard;
  const out = { profiles: guard.profiles ? new Set(guard.profiles) : null, has: new Set(guard.has) };
  let yes = g.yes;
  let has = g.has;
  if (negate) { yes = yes ? ALL_PROFILES.filter((p) => !yes.includes(p)) : null; has = g.notHas; }
  if (yes) out.profiles = new Set([...(out.profiles || ALL_PROFILES)].filter((p) => yes.includes(p)));
  if (has) out.has.add(has);
  return out;
}

const NO_GUARD = { profiles: null, has: new Set() };

/**
 * Walks a parsed snippet. Returns:
 *   commands: [{ name, raw, nameNode, node, args, inSubst, via }]
 *   features: [{ feature, node }]          (shell-dialect features)
 *   nested:   [{ src, offset, shell, node }]  (sh -c '...' / eval strings)
 */
export function extract(root) {
  const commands = [];
  const features = [];
  const nested = [];
  const arrayExpansions = [];
  // Arrays that can be empty when expanded: initialised to () and only
  // filled conditionally, or filled from expansions, read -a or mapfile.
  const arrays = new Map();
  const arr = (n) => { if (!arrays.has(n)) arrays.set(n, { empty: false, dynamic: false, fills: [] }); return arrays.get(n); };
  const mayBeEmpty = (n) => {
    const a = arrays.get(n);
    if (!a) return false;
    if (a.dynamic) return true;
    if (!a.empty) return false;
    if (a.fills.includes('plain')) return false;
    if (a.fills.length && a.fills.every((k) => k === 'loop')) return false;
    return true;
  };
  let nounset = null;
  let guard = NO_GUARD;

  const feat = (feature, node) => features.push({ feature, node, guard });

  function addCommand(name, raw, nameNode, node, args, via) {
    const cmd = { name, raw, nameNode, node, args, inSubst: insideSubstitution(node), via, guard };
    commands.push(cmd);
    commandFeatures(cmd);
    // Wrappers: also analyze the wrapped command.
    if (WRAPPERS.has(name)) {
      const k = unwrapArgs(name, args);
      if (k !== null && args[k].value) {
        const inner = args[k].value;
        addCommand(inner.includes('/') ? inner.slice(inner.lastIndexOf('/') + 1) : inner, inner, args[k].node, node, args.slice(k + 1).map((a, j) => ({ ...a, index: j })), [...via, name]);
      }
    }
    if (name === 'xargs') {
      const k = xargsCommandIndex(args);
      if (k !== null && args[k].value) {
        const inner = args[k].value;
        addCommand(inner.includes('/') ? inner.slice(inner.lastIndexOf('/') + 1) : inner, inner, args[k].node, node, args.slice(k + 1).map((a, j) => ({ ...a, index: j })), [...via, 'xargs']);
      }
    }
    if (name === 'find') {
      for (let i = 0; i < args.length; i++) {
        if (/^-(exec|execdir|ok|okdir)$/.test(args[i].value || '') && args[i + 1]?.value) {
          // The command runs up to ";" (written \; or ';') or "{} +".
          let end = i + 2;
          while (end < args.length && args[end].value !== ';' && !(args[end].value === '+' && args[end - 1]?.value === '{}')) end++;
          const inner = args[i + 1].value;
          addCommand(inner.includes('/') ? inner.slice(inner.lastIndexOf('/') + 1) : inner, inner, args[i + 1].node, node, args.slice(i + 2, end).map((a, k2) => ({ ...a, index: k2 })), [...via, 'find -exec']);
          i = end;
        }
      }
    }
    // sh -c 'script' / bash -c / eval 'script'
    const shell = SHELLS[name];
    if (shell) {
      const ci = args.findIndex((a) => a.value === '-c' || /^-[a-z]*c$/.test(a.value || ''));
      const script = ci >= 0 ? args[ci + 1] : null;
      if (script && script.value !== null) nested.push({ src: script.value, node: script.node, shell, quoted: script.node.type === 'raw_string', guard });
      else if (ci < 0) {
        // bash script.sh: remember the interpreter for file-level checks
        cmd.runsScriptWith = shell;
      }
    }
    if (name === 'eval') {
      const a = args[0];
      if (args.length === 1 && a.value !== null) nested.push({ src: a.value, node: a.node, shell: null, quoted: a.node.type === 'raw_string', guard });
    }
  }

  function commandFeatures(cmd) {
    const { name, args, node } = cmd;
    const vals = args.map((a) => a.value);
    switch (name) {
      case 'source': feat('sh-source', cmd.nameNode); break;
      case 'let': feat('sh-let', cmd.nameNode); break;
      case 'pushd': case 'popd': case 'dirs': feat('sh-pushd', cmd.nameNode); break;
      case 'shopt': {
        feat('sh-shopt', cmd.nameNode);
        if (vals.includes('-s') || vals.includes('-u')) {
          if (vals.includes('globstar')) feat('bash-globstar', node);
          if (vals.includes('inherit_errexit')) feat('bash-inherit-errexit', node);
          if (vals.includes('lastpipe')) feat('bash-lastpipe', node);
        }
        break;
      }
      case 'mapfile':
      case 'readarray': {
        feat(name === 'mapfile' ? 'bash-mapfile' : 'bash-readarray', cmd.nameNode);
        const target = vals.filter((v) => v && !v.startsWith('-')).pop();
        arr(target || 'MAPFILE').dynamic = true;
        break;
      }
      case 'coproc': feat('bash-coproc', cmd.nameNode); break;
      case 'read': {
        if (vals.some((v) => v && /^-[a-zA-Z]*p/.test(v))) feat('sh-read-p', node);
        const ai = vals.findIndex((v) => v && /^-[a-zA-Z]*a$/.test(v));
        if (ai >= 0 && vals[ai + 1]) arr(vals[ai + 1]).dynamic = true;
        break;
      }
      case 'printf': {
        if (vals[0] === '-v') feat('sh-printf-v', args[0].node);
        const fmt = vals[0] === '-v' ? vals[2] : vals[0];
        if (fmt && /%\([^)]*\)T/.test(fmt)) feat('bash-printf-time', node);
        break;
      }
      case 'echo': {
        let k = 0;
        let flags = '';
        while (k < vals.length && vals[k] && /^-[neE]+$/.test(vals[k])) { flags += vals[k].slice(1); k++; }
        if (flags.includes('e')) feat('sh-echo-e', args[0].node);
        if (flags.includes('n')) feat('sh-echo-n', args[0].node);
        if (!flags.includes('e') && args.slice(k).some((a) => a.value && /\\[abcefnrtv0\\]/.test(a.value) && a.node.type !== 'word')) {
          feat('sh-echo-backslash', node);
        }
        break;
      }
      case 'set': {
        for (let k = 0; k < vals.length; k++) {
          const v = vals[k] || '';
          if ((v === '-o' || v === '+o') && vals[k + 1] === 'pipefail') feat('sh-pipefail', args[k].node);
          if ((v === '-o') && vals[k + 1] === 'nounset') nounset ||= args[k].node;
          if (/^-[a-zA-Z]*u[a-zA-Z]*$/.test(v)) nounset ||= args[k].node;
          if (/^-[a-zA-Z]*o$/.test(v) && vals[k + 1] === 'pipefail') feat('sh-pipefail', args[k].node);
        }
        break;
      }
      case 'trap': if (vals.slice(1).includes('ERR')) feat('sh-trap-err', node); break;
      case 'wait': if (vals.includes('-n')) feat('bash-wait-n', node); break;
      case 'declare': case 'typeset': feat('sh-declare', cmd.nameNode); break;
      case 'test':
        if (vals.includes('==')) feat('sh-test-double-equals', node);
        if ((vals.includes('=') || vals.includes('==') || vals.includes('!=')) && args.some((a) => wcInSubstitution(a.node))) feat('wc-l-padding', node);
        break;
      default: break;
    }
  }

  function xargsCommandIndex(args) {
    const withArg = /^-[adEeIiLlnPsJR]$/;
    let i = 0;
    while (i < args.length) {
      const v = args[i].value;
      if (v === null) return null;
      if (v === '--') { i++; break; }
      if (!v.startsWith('-') || v === '-') break;
      if (withArg.test(v) && !/^-[eil]$/.test(v)) i += 2;
      else i++;
    }
    return i < args.length ? i : null;
  }

  function visitWith(node, g) {
    const prev = guard;
    guard = g;
    visit(node);
    guard = prev;
  }

  function visitIf(node) {
    const outer = guard;
    let cond = '';
    let condGuard = null;
    let inCond = true;
    const seen = [];
    let known = true;
    for (let i = 0; i < node.childCount; i++) {
      const c = node.child(i);
      if (c.type === 'if' || c.type === 'fi') continue;
      if (inCond) {
        if (c.type === 'then') {
          condGuard = conditionGuard(cond);
          if (condGuard?.yes) seen.push(...condGuard.yes); else known = false;
          inCond = false;
          continue;
        }
        cond += ` ${c.text}`;
        visitWith(c, outer);
        continue;
      }
      if (c.type === 'elif_clause') {
        const base = known && seen.length ? narrow(outer, { yes: seen, has: null, notHas: null }, true) : outer;
        let ec = '';
        let eg = null;
        let inEc = true;
        for (let k = 0; k < c.childCount; k++) {
          const e = c.child(k);
          if (e.type === 'elif') continue;
          if (inEc) {
            if (e.type === 'then') { eg = conditionGuard(ec); if (eg?.yes) seen.push(...eg.yes); else known = false; inEc = false; continue; }
            ec += ` ${e.text}`;
            visitWith(e, base);
            continue;
          }
          visitWith(e, narrow(base, eg));
        }
        continue;
      }
      if (c.type === 'else_clause') {
        let g = outer;
        if (known && seen.length) g = narrow(outer, { yes: seen, has: null, notHas: null }, true);
        else if (condGuard && !seen.length) g = narrow(outer, condGuard, true);
        for (let k = 0; k < c.childCount; k++) if (c.child(k).type !== 'else') visitWith(c.child(k), g);
        continue;
      }
      visitWith(c, narrow(outer, condGuard));
    }
  }

  function visitList(node) {
    const left = node.child(0);
    const op = node.child(1)?.type;
    const right = node.child(2);
    visit(left);
    if (!right) return;
    let g = left.type === 'list' ? null : conditionGuard(left.text);
    // `cond && A || B`: B is the "else" of cond.
    if (!g && op === '||' && left.type === 'list' && left.child(1)?.type === '&&' && left.child(0).type !== 'list') {
      g = conditionGuard(left.child(0).text);
    }
    if (op === '&&') visitWith(right, narrow(guard, g));
    else if (op === '||') visitWith(right, narrow(guard, g, true));
    else visit(right);
    for (let i = 3; i < node.childCount; i++) visit(node.child(i));
  }

  function visitCase(node) {
    const value = node.childForFieldName('value');
    if (!value || !/uname|OSTYPE/.test(value.text)) return false;
    visit(value);
    const outer = guard;
    const seen = new Set();
    for (const item of node.namedChildren.filter((n) => n.type === 'case_item')) {
      const pats = item.childrenForFieldName('value').map((p) => p.text);
      let yes = null;
      if (pats.some((p) => /darwin|mac/i.test(p))) yes = ['macos'];
      else if (pats.some((p) => /mingw|msys|cygwin|win/i.test(p))) yes = ['gitbash'];
      else if (pats.some((p) => /linux/i.test(p))) yes = LINUX_PROFILES;
      else if (pats.some((p) => p === '*')) yes = ALL_PROFILES.filter((p) => !seen.has(p));
      if (yes) yes.forEach((p) => seen.add(p));
      const g = yes ? narrow(outer, { yes, has: null, notHas: null }) : outer;
      for (let k = 0; k < item.childCount; k++) {
        const ch = item.child(k);
        if (item.fieldNameForChild(k) === 'value') continue;
        visitWith(ch, g);
      }
    }
    return true;
  }

  function visit(node) {
    const type = node.type;
    if (type === 'if_statement') { visitIf(node); return; }
    if (type === 'list') { visitList(node); return; }
    if (type === 'case_statement' && visitCase(node)) return;
    switch (type) {
      case 'command': {
        const nm = commandName(node);
        if (nm) {
          const args = node.childrenForFieldName('argument').map(argRecord);
          addCommand(nm.name, nm.raw, nm.node, node, args, []);
        }
        break;
      }
      case 'declaration_command': {
        const kw = node.child(0)?.type;
        if (kw === 'declare' || kw === 'typeset') feat('sh-declare', node.child(0));
        for (const c of node.namedChildren) {
          if (c.type === 'word' && /^-[a-zA-Z]*A/.test(c.text)) feat('bash-assoc-array', c);
          if (c.type === 'word' && /^-[a-zA-Z]*n/.test(c.text)) feat('bash-nameref', c);
          if (c.type === 'variable_name') arr(c.text).empty = true;
        }
        break;
      }
      case 'test_command': {
        const first = node.child(0)?.type;
        if (first === '[[') feat('sh-double-bracket', node);
        if (first === '[') {
          for (const c of node.namedChildren) {
            if (c.type === 'binary_expression' && c.children.some((t) => t.type === '==')) feat('sh-test-double-equals', c);
          }
        }
        for (const c of node.namedChildren) {
          if (c.type === 'binary_expression' && c.children.some((t) => t.type === '=' || t.type === '==' || t.type === '!=') && wcInSubstitution(c)) {
            feat('wc-l-padding', c);
          }
        }
        for (const u of node.descendantsOfType('test_operator')) if (u.text === '-v') feat('bash-test-v', u);
        break;
      }
      case 'variable_assignment': {
        const value = node.childForFieldName('value');
        const append = node.children.some((t) => t.type === '+=');
        if (value?.type === 'array') {
          feat('sh-arrays', value);
          const name = node.childForFieldName('name')?.text;
          const items = value.namedChildren;
          if (name) {
            const a = arr(name);
            const literal = items.length > 0 && items.every((x) => staticValue(x) !== null);
            if (append) a.fills.push(contextKind(node));
            else if (items.length === 0) a.empty = true;
            else if (!literal) a.dynamic = true;
            else a.fills.push(contextKind(node));
          }
        }
        if (append) feat('sh-plus-equals', node);
        break;
      }
      case 'expansion': {
        const toks = node.children.filter((c) => !c.isNamed).map((c) => c.type);
        if (toks[1] === '!') feat('sh-indirect', node);
        if (toks.includes(':')) feat('sh-substring', node);
        if (toks.some((t) => t === '/' || t === '//' || t === '/#' || t === '/%')) feat('sh-pattern-replace', node);
        if (toks.some((t) => t === ',,' || t === ',' || t === '^^' || t === '^')) feat('bash-case-modification', node);
        if (toks.includes('@')) feat('bash-transform-Q', node);
        break;
      }
      case 'subscript': {
        const name = node.childForFieldName('name')?.text;
        const index = node.childForFieldName('index');
        if (name === 'PIPESTATUS') feat('sh-pipestatus', node);
        else feat('sh-arrays', node);
        if (index?.type === 'unary_expression' && index.child(0)?.type === '-') feat('bash-negative-index', index);
        // "${arr[@]}" dies under set -u on bash < 4.4 when arr is empty;
        // ${#arr[@]} and the ${arr[@]+"${arr[@]}"} idiom do not.
        const lengthOf = node.parent?.type === 'expansion' && node.parent.child(1)?.type === '#';
        if (index && (index.text === '@' || index.text === '*') && !lengthOf && !insideAlternate(node, name)) arrayExpansions.push(node);
        break;
      }
      case 'simple_expansion':
      case 'variable_name': {
        if (type === 'variable_name' && node.parent?.type !== 'simple_expansion' && node.parent?.type !== 'expansion') break;
        const v = type === 'simple_expansion' ? node.namedChild(0)?.text : node.text;
        if (v === 'RANDOM') feat('sh-random', node);
        if (v === 'EPOCHSECONDS' || v === 'EPOCHREALTIME') feat('bash-epochseconds', node);
        if (v === 'SRANDOM') feat('bash-srandom', node);
        break;
      }
      case 'ansi_c_string': feat('sh-dollar-single-quote', node); break;
      case 'herestring_redirect': feat('sh-herestring', node); break;
      case 'function_definition': if (node.child(0)?.type === 'function') feat('sh-function-keyword', node.child(0)); break;
      case 'process_substitution': feat('sh-process-substitution', node); break;
      case 'brace_expression': feat('sh-brace-expansion', node); break;
      case 'concatenation': {
        const kids = node.namedChildren;
        for (let k = 0; k + 2 < kids.length; k++) {
          if (kids[k].text === '{' && kids[k + 2].text === '}' && kids[k + 1].type === 'word' && /,/.test(kids[k + 1].text)) {
            feat('sh-brace-expansion', node);
            break;
          }
        }
        break;
      }
      case 'file_redirect': {
        const op = node.children.find((c) => !c.isNamed)?.type;
        if (op === '&>') feat('sh-amp-redirect', node);
        if (op === '&>>') { feat('bash-amp-append', node); feat('sh-amp-redirect', node); }
        break;
      }
      case 'pipeline': if (node.children.some((c) => c.type === '|&')) feat('bash-pipe-amp', node); break;
      case 'compound_statement': if (node.child(0)?.type === '((') feat('sh-arith-command', node); break;
      case 'case_item': if (node.children.some((c) => c.type === ';&' || c.type === ';;&')) feat('bash-case-fallthrough', node); break;
      case 'ERROR': if (node.children.some((c) => c.type === ';&' || c.type === ';;&')) feat('bash-case-fallthrough', node); break;
      case 'heredoc_body':
        return; // text, not commands
      default: break;
    }
    for (let i = 0; i < node.childCount; i++) visit(node.child(i));
  }

  visit(root);
  if (nounset) {
    const seen = new Set();
    for (const n of arrayExpansions) {
      const name = n.childForFieldName('name')?.text;
      if (seen.has(name) || !mayBeEmpty(name)) continue;
      seen.add(name);
      feat('bash-nounset-empty-array', n);
    }
  }
  return { commands, features, nested, platformHints: platformHints(commands) };
}

const MAC_ONLY = new Set(['sw_vers', 'defaults', 'launchctl', 'osascript', 'plutil', 'mdfind', 'caffeinate', 'say', 'diskutil', 'scutil', 'networksetup', 'sips', 'security', 'pmset', 'softwareupdate', 'xcrun', 'xcode-select', 'codesign', 'hdiutil', 'ditto', 'pkgbuild', 'productbuild', 'productsign', 'spctl', 'lipo', 'otool', 'install_name_tool', 'dsymutil', 'pbcopy', 'pbpaste', 'xcodebuild', 'notarytool', 'stapler']);
const LINUX_ONLY = new Set(['apt-get', 'apt', 'dpkg', 'dpkg-deb', 'yum', 'dnf', 'rpm', 'rpmbuild', 'apk', 'pacman', 'zypper', 'systemctl', 'journalctl', 'update-alternatives', 'ldconfig', 'useradd', 'groupadd', 'flatpak', 'flatpak-builder', 'snapcraft', 'debuild', 'dh', 'appimagetool', 'linuxdeploy', 'patchelf', 'xdg-mime', 'update-desktop-database', 'gtk-update-icon-cache']);

// Unguarded commands that only exist on one OS reveal a single-OS snippet.
function platformHints(commands) {
  const mac = new Set();
  const linux = new Set();
  for (const c of commands) {
    if (c.guard?.profiles) continue;
    if (MAC_ONLY.has(c.name)) mac.add(c.name);
    if (LINUX_ONLY.has(c.name)) linux.add(c.name);
  }
  return { mac: [...mac], linux: [...linux] };
}
