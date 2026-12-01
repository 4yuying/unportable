#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    process.stderr.write(`unportable: ${err && err.message ? err.message : err}\n`);
    if (process.env.UNPORTABLE_DEBUG) process.stderr.write(`${err.stack}\n`);
    process.exitCode = 2;
  },
);
