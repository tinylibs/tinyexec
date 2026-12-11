import assert from 'node:assert/strict';
import {x as first} from '../../dist/main.mjs?first';
import {x as second} from '../../dist/main.mjs?second';

const events = [
  'exit',
  'SIGTERM',
  'SIGINT',
  'SIGHUP',
  'newListener',
  'removeListener'
];
const counts = () => events.map((event) => process.listenerCount(event));
const before = counts();
const args = ['-e', 'setTimeout(() => {}, 2000)'];
const a = first(process.execPath, args);
const b = second(process.execPath, args);
b.kill();
await b;
a.kill();
await a;
assert.deepEqual(counts(), before);
