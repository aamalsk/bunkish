import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { until } from './helpers/wait.js';

test('transition waits allow async work to finish beyond the old event-loop turn limit', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let complete = false;
  const work = (async () => {
    for (let turn = 0; turn < 250; turn++) await setImmediate();
    complete = true;
  })();
  await until(() => complete);
  assert.equal(complete, true);
  await work;
});

test('transition waits reject stalled work even when app timers and Date are frozen', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  await assert.rejects(until(() => false, { timeout: 10 }), /App transition did not complete/);
});

test('transition waits check immediately and propagate condition failures', async () => {
  await until(() => true, { timeout: 0 });
  const error = new Error('Broken condition');
  await assert.rejects(until(() => { throw error; }), error);
});
