// A small sed-script scanner. It walks addresses and commands the way sed
// does, so that GNU-only syntax is reported only where sed would see it
// (\+ in a regex but not in a replacement, ";" after a label, and so on).
//
// scanSed(script, { extended }) → [{ probe, index, length }]

const SIMPLE = new Set(['=', 'd', 'D', 'g', 'G', 'h', 'H', 'n', 'N', 'p', 'P', 'x', 'z', 'F']);

export function scanSed(script, { extended = false } = {}) {
  const out = [];
  const hit = (probe, index, length = 1) => out.push({ probe, index, length });
  const n = script.length;
  let i = 0;
  let terminated = true; // was the previous command closed by ; or newline?

  const skipBlank = () => { while (i < n && (script[i] === ' ' || script[i] === '\t')) i++; };

  // Reads a delimited regex starting after the opening delimiter; returns end index.
  const readDelimited = (delim, kind, base) => {
    let j = i;
    let inBracket = false;
    while (j < n) {
      const c = script[j];
      if (inBracket) {
        if (c === ']' && script[j - 1] !== '[' && !(script[j - 1] === '^' && script[j - 2] === '[')) inBracket = false;
        j++;
        continue;
      }
      if (c === '\\' && j + 1 < n) {
        const e = script[j + 1];
        if (kind === 'regex') {
          if (!extended && e === '+') hit('sed-bre-plus', j, 2);
          else if (!extended && e === '?') hit('sed-bre-question', j, 2);
          else if (!extended && e === '|') hit('sed-bre-alternation', j, 2);
          else if (e === 's' || e === 'S') hit('sed-class-s', j, 2);
          else if (e === 'w' || e === 'W') hit('sed-class-w', j, 2);
          else if (e === 'b' || e === 'B') hit('sed-word-boundary-b', j, 2);
          else if (e === '<' || e === '>') hit('sed-word-boundary-angle', j, 2);
          else if (e === 't') hit('sed-regex-tab', j, 2);
        } else if (kind === 'replacement') {
          if (e === 'n') hit('sed-repl-newline', j, 2);
          else if (e === 't') hit('sed-repl-tab', j, 2);
          else if ('ULulE'.includes(e)) hit('sed-repl-case', j, 2);
        }
        j += 2;
        continue;
      }
      if (c === delim) return j;
      if (kind === 'regex' && c === '[') inBracket = true;
      if (c === '\n' && kind !== 'replacement') return -1;
      j++;
    }
    return -1;
    // eslint-disable-next-line no-unreachable
    void base;
  };

  const readAddress = () => {
    const c = script[i];
    if (c >= '0' && c <= '9') {
      const start = i;
      while (i < n && script[i] >= '0' && script[i] <= '9') i++;
      const num = script.slice(start, i);
      if (script[i] === '~') { hit('sed-addr-step', start, i - start + 1); i++; while (i < n && /\d/.test(script[i])) i++; }
      return { kind: 'number', value: num, start };
    }
    if (c === '$') { i++; return { kind: 'last' }; }
    if (c === '/' || c === '\\') {
      let delim = '/';
      if (c === '\\') { delim = script[i + 1]; i += 2; } else i++;
      const end = readDelimited(delim, 'regex');
      if (end < 0) return { kind: 'bad' };
      i = end + 1;
      while (script[i] === 'I' || script[i] === 'M') i++;
      return { kind: 'regex' };
    }
    return null;
  };

  while (i < n) {
    const c = script[i];
    if (c === '\n' || c === ';') { i++; terminated = true; continue; }
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '#') { while (i < n && script[i] !== '\n') i++; continue; }
    if (c === '}') {
      if (!terminated) hit('sed-brace-nosemicolon', i, 1);
      i++;
      terminated = true;
      continue;
    }

    // addresses
    const a1 = readAddress();
    if (a1?.kind === 'bad') return out;
    if (a1) {
      skipBlank();
      if (script[i] === ',') {
        i++;
        skipBlank();
        if (a1.kind === 'number' && a1.value === '0') hit('sed-addr-zero', a1.start, 1);
        if (script[i] === '+' || script[i] === '~') { i++; while (i < n && /\d/.test(script[i])) i++; } else {
          const a2 = readAddress();
          if (a2?.kind === 'bad') return out;
        }
      }
    }
    skipBlank();
    while (script[i] === '!') { i++; skipBlank(); }
    if (i >= n) break;

    const cmd = script[i];
    const cmdIndex = i;
    i++;
    switch (cmd) {
      case '{':
        terminated = true;
        continue;
      case 's': {
        const delim = script[i];
        if (!delim || delim === '\n' || delim === '\\') return out;
        i++;
        const reEnd = readDelimited(delim, 'regex');
        if (reEnd < 0) return out;
        i = reEnd + 1;
        const replEnd = readDelimited(delim, 'replacement');
        if (replEnd < 0) return out;
        i = replEnd + 1;
        // flags
        while (i < n && /[gpiIemM0-9w]/.test(script[i])) {
          if (script[i] === 'I' || script[i] === 'i') hit('sed-I-flag', i, 1);
          if (script[i] === 'w') { while (i < n && script[i] !== '\n') i++; break; }
          i++;
        }
        break;
      }
      case 'y': {
        const delim = script[i];
        if (!delim) return out;
        i++;
        const e1 = readDelimited(delim, 'plain');
        if (e1 < 0) return out;
        i = e1 + 1;
        const e2 = readDelimited(delim, 'plain');
        if (e2 < 0) return out;
        i = e2 + 1;
        break;
      }
      case 'a':
      case 'i':
      case 'c': {
        const probe = { a: 'sed-append-oneliner', i: 'sed-insert-oneliner', c: 'sed-change-oneliner' }[cmd];
        if (script[i] === '\\') {
          if (script[i + 1] === '\n') {
            // portable form: text lines, each but the last ending in a backslash
            i += 2;
            while (i < n) {
              const eol = script.indexOf('\n', i);
              const line = eol < 0 ? script.slice(i) : script.slice(i, eol);
              i = eol < 0 ? n : eol + 1;
              if (!line.endsWith('\\')) break;
            }
            terminated = true;
            continue;
          }
          hit('sed-append-backslash-text', cmdIndex, 2);
        } else {
          hit(probe, cmdIndex, 1);
        }
        while (i < n && script[i] !== '\n') i++;
        terminated = true;
        continue;
      }
      case ':': {
        skipBlank();
        const start = i;
        while (i < n && script[i] !== '\n') i++;
        const label = script.slice(start, i);
        if (label.includes(';')) hit('sed-label-semicolon', cmdIndex, label.length + 1);
        terminated = true;
        continue;
      }
      case 'b':
      case 't':
      case 'T': {
        skipBlank();
        const start = i;
        while (i < n && script[i] !== '\n') i++;
        const rest = script.slice(start, i);
        const semi = rest.indexOf(';');
        if (semi > 0) hit('sed-label-semicolon', cmdIndex, semi + 2);
        terminated = true;
        continue;
      }
      case 'r':
      case 'R':
      case 'w':
      case 'W':
        while (i < n && script[i] !== '\n') i++;
        terminated = true;
        continue;
      case 'q':
      case 'Q':
      case 'l':
      case 'L':
        if (cmd === 'Q') hit('sed-cmd-Q', cmdIndex, 1);
        skipBlank();
        while (i < n && /\d/.test(script[i])) i++;
        break;
      case 'e':
      case 'v':
        while (i < n && script[i] !== '\n' && script[i] !== ';') i++;
        break;
      default:
        if (!SIMPLE.has(cmd)) return out; // not a script we understand
    }
    skipBlank();
    if (script[i] === ';' || script[i] === '\n') { terminated = true; i++; }
    else terminated = false;
  }
  return out;
}
