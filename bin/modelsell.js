#!/usr/bin/env node
import { run } from '../src/cli.js';

run(process.argv.slice(2), process.env, { cliEntry: true }).then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
