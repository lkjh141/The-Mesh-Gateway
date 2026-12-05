// M4: a coverage floor on the SOS path: the files that take a radio message and put an SOS in front of the Bridge (mapping, gateway, bridge client).
// Node's own test coverage runs over the whole suite, restricted to those three files, and fails when lines, branches or functions drop below the floor.
// The floor only goes up: raise it when the tests cover more, never lower it to make a change pass.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const FLOOR = { lines: 95, branches: 90, functions: 85 };
const files = ['src/mapping.js', 'src/gateway.js', 'src/bridgeClient.js'];
const tests = fs.readdirSync('test').filter(f => f.endsWith('.test.js')).map(f => `test/${f}`);
const args = ['--test', '--experimental-test-coverage',
  ...files.map(f => `--test-coverage-include=${f}`),
  `--test-coverage-lines=${FLOOR.lines}`, `--test-coverage-branches=${FLOOR.branches}`, `--test-coverage-functions=${FLOOR.functions}`, ...tests];
const run = spawnSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const report = (run.stdout || '').split('\n').filter(l => /^# (file|all files| +\S+\.js)/.test(l) || /coverage report/.test(l)).join('\n');
console.log(report);
console.log(`Floor on the SOS path: lines ${FLOOR.lines} %, branches ${FLOOR.branches} %, functions ${FLOOR.functions} %.`);
if (run.status !== 0) { console.error((run.stderr || '').trim() || 'The tests or the coverage floor failed.'); process.exit(run.status || 1); }
console.log('The SOS path is covered above the floor.');
