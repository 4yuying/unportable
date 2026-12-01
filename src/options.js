// getopt-style argument parsing with GNU argument permutation, so rules can
// ask "is -i present, with what value, and did any option come after an
// operand?" without being fooled by option arguments.
//
// A spec lists the options that take a value:
//   shortArg:    letters whose value is attached or is the next argument
//   shortOptArg: letters whose value is optional and must be attached (GNU sed -i)
//   longArg:     long options whose value may be the next argument
//   numeric:     true when "-5" style counts are options (head, tail)

export const SPECS = {
  sed: { shortArg: 'efl', shortOptArg: 'i', longArg: ['expression', 'file', 'line-length'] },
  grep: { shortArg: 'efmABCdD', longArg: ['regexp', 'file', 'max-count', 'after-context', 'before-context', 'context', 'include', 'exclude', 'exclude-dir', 'exclude-from', 'label', 'binary-files', 'devices', 'directories', 'group-separator'] },
  egrep: null,
  fgrep: null,
  xargs: { shortArg: 'adEILnPsJR', shortOptArg: 'eil', longArg: ['arg-file', 'delimiter', 'eof', 'max-lines', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'] },
  date: { shortArg: 'dfrsvz', shortOptArg: 'I', longArg: ['date', 'file', 'reference', 'set'] },
  stat: { shortArg: 'ct', longArg: [] },
  readlink: {},
  realpath: { longArg: [] },
  base64: { shortArg: 'wbio', longArg: ['wrap', 'input', 'output'] },
  mktemp: { shortArg: 'p', longArg: ['tmpdir', 'suffix'] },
  sort: { shortArg: 'kotST', longArg: ['key', 'output', 'field-separator', 'buffer-size', 'temporary-directory', 'parallel', 'batch-size', 'compress-program', 'files0-from', 'random-source'] },
  head: { shortArg: 'nc', numeric: true, longArg: ['lines', 'bytes'] },
  tail: { shortArg: 'ncs', numeric: true, longArg: ['lines', 'bytes', 'pid', 'sleep-interval', 'max-unchanged-stats'] },
  ls: { shortArg: 'wTI', longArg: ['time-style', 'format', 'sort', 'time', 'width', 'tabsize', 'ignore', 'hide', 'block-size', 'indicator-style', 'quoting-style'] },
  cp: { shortArg: 'tS', longArg: ['target-directory', 'suffix'] },
  mv: { shortArg: 'tS', longArg: ['target-directory', 'suffix'] },
  ln: { shortArg: 'tS', longArg: ['target-directory', 'suffix'] },
  rm: {},
  mkdir: { shortArg: 'm', longArg: ['mode'] },
  chmod: { longArg: [] },
  touch: { shortArg: 'dtrA', longArg: ['date', 'reference', 'time'] },
  install: { shortArg: 'gmoStfBMThlND', longArg: ['group', 'mode', 'owner', 'suffix', 'target-directory'] },
  cat: {},
  wc: {},
  cut: { shortArg: 'bcdf', longArg: ['bytes', 'characters', 'delimiter', 'fields', 'output-delimiter'] },
  split: { shortArg: 'abelnt', longArg: ['suffix-length', 'bytes', 'line-bytes', 'lines', 'number', 'separator', 'additional-suffix'] },
  awk: { shortArg: 'fFvi', longArg: ['file', 'field-separator', 'assign', 'include', 'load', 'source'] },
  tar: { shortArg: 'fCbTXHs', longArg: ['file', 'directory', 'exclude', 'transform', 'xform', 'owner', 'group', 'mtime', 'sort', 'files-from', 'exclude-from', 'format', 'use-compress-program'] },
  getopt: { shortArg: 'olns', longArg: ['options', 'longoptions', 'long', 'name', 'shell'] },
  du: { shortArg: 'BdtX', longArg: ['block-size', 'max-depth', 'threshold', 'exclude', 'exclude-from', 'time-style'] },
};
for (const a of ['gawk', 'mawk', 'nawk']) SPECS[a] = SPECS.awk;

/**
 * Parses static argument records ({ value, node }) into tokens:
 *   { type: 'short', letter, value, attached, arg, valueArg, afterOperand }
 *   { type: 'long', name, value, arg, valueArg, afterOperand }
 *   { type: 'operand', value, arg }
 *   { type: 'dynamic', arg }      (value unknown at lint time)
 *   { type: 'end', arg }          (--)
 */
export function parseArgs(args, spec = {}) {
  spec ||= {};
  const shortArg = new Set(spec.shortArg || '');
  const shortOpt = new Set(spec.shortOptArg || '');
  const longArg = new Set(spec.longArg || []);
  const tokens = [];
  let sawOperand = false;
  let endOfOpts = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const v = a.value;
    if (v === null || v === undefined) {
      tokens.push({ type: 'dynamic', arg: a });
      if (!/^["']?-/.test(a.text)) sawOperand = true;
      continue;
    }
    if (endOfOpts || v === '-' || !v.startsWith('-') || v.length === 1) {
      tokens.push({ type: 'operand', value: v, arg: a });
      sawOperand = true;
      continue;
    }
    if (v === '--') { tokens.push({ type: 'end', arg: a }); endOfOpts = true; continue; }
    if (v.startsWith('--')) {
      const eq = v.indexOf('=');
      const name = eq >= 0 ? v.slice(2, eq) : v.slice(2);
      let value = eq >= 0 ? v.slice(eq + 1) : null;
      let valueArg = null;
      if (value === null && longArg.has(name) && i + 1 < args.length) { valueArg = args[++i]; value = valueArg.value; }
      tokens.push({ type: 'long', name, value, arg: a, valueArg, afterOperand: sawOperand });
      continue;
    }
    if (spec.numeric && /^-\d+[a-zA-Z]*$/.test(v)) {
      tokens.push({ type: 'short', letter: '#', value: v.slice(1), attached: true, arg: a, afterOperand: sawOperand });
      continue;
    }
    const letters = v.slice(1);
    for (let k = 0; k < letters.length; k++) {
      const L = letters[k];
      if (shortArg.has(L)) {
        const rest = letters.slice(k + 1);
        if (rest.length) tokens.push({ type: 'short', letter: L, value: rest, attached: true, arg: a, afterOperand: sawOperand });
        else {
          const valueArg = i + 1 < args.length ? args[++i] : null;
          tokens.push({ type: 'short', letter: L, value: valueArg ? valueArg.value : null, attached: false, arg: a, valueArg, afterOperand: sawOperand });
        }
        break;
      }
      if (shortOpt.has(L)) {
        const rest = letters.slice(k + 1);
        tokens.push({ type: 'short', letter: L, value: rest || null, attached: rest.length > 0, arg: a, afterOperand: sawOperand });
        break;
      }
      tokens.push({ type: 'short', letter: L, value: null, attached: false, arg: a, afterOperand: sawOperand });
    }
  }
  return tokens;
}

export function makeView(cmd) {
  let cached = null;
  const tokens = () => (cached ||= parseArgs(cmd.args, SPECS[cmd.name]));
  return {
    tokens,
    short: (letter) => tokens().find((t) => t.type === 'short' && t.letter === letter) || null,
    long: (...names) => tokens().find((t) => t.type === 'long' && names.includes(t.name)) || null,
    operands: () => tokens().filter((t) => t.type === 'operand'),
    hasDynamic: () => tokens().some((t) => t.type === 'dynamic'),
  };
}
