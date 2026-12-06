import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraftAutosave } from '../src/scripts/storage/draft-autosave.js';

test('frequent changes coalesce and flush waits for the latest durable draft', async () => {
  const saved = [];
  const states = [];
  const autosave = createDraftAutosave(async value => saved.push(value), state => states.push(state));
  autosave.schedule({ text: 'a' });
  autosave.schedule({ text: 'ab' });
  autosave.schedule({ text: 'abc' });
  assert.equal(saved.length, 0);
  assert.equal(autosave.dirty, true);
  await autosave.flush();
  assert.deepEqual(saved, [{ text: 'abc' }]);
  assert.equal(autosave.dirty, false);
  assert.equal(states.at(-1).dirty, false);
});

test('failure retains a visible unsaved draft and supports retry', async () => {
  let fail = true;
  let status;
  const autosave = createDraftAutosave(async () => { if (fail) throw new Error('Full'); }, state => { status = state; });
  autosave.schedule({ text: 'edit' });
  await assert.rejects(autosave.flush(), /Full/);
  assert.equal(autosave.dirty, true);
  assert.match(status.error.message, /Full/);
  fail = false;
  await autosave.flush();
  assert.equal(autosave.dirty, false);
});

test('edits made during a save cannot be acknowledged as saved by an older write', async () => {
  let finish;
  const saved = [];
  const autosave = createDraftAutosave(async value => { saved.push(value); if (saved.length === 1) await new Promise(resolve => { finish = resolve; }); });
  autosave.schedule('one');
  const first = autosave.flush();
  await new Promise(resolve => setImmediate(resolve));
  autosave.schedule('two');
  finish();
  await first;
  assert.equal(autosave.dirty, true);
  await autosave.flush();
  assert.deepEqual(saved, ['one', 'two']);
  assert.equal(autosave.dirty, false);
});

test('failed discard keeps unsaved changes available for retry', async () => {
  const autosave = createDraftAutosave(async () => {});
  autosave.schedule({ text: 'unsaved' });
  await assert.rejects(autosave.discard(async () => { throw new Error('Access revoked'); }), /revoked/);
  assert.equal(autosave.dirty, true);
  await autosave.flush();
  assert.equal(autosave.dirty, false);
});

test('disposing an old controller cancels scheduled and queued draft saves', async () => {
  const writes = [];
  const autosave = createDraftAutosave(async value => writes.push(value));
  autosave.schedule('old dataset');
  const pending = autosave.flush();
  autosave.dispose();
  await pending;
  autosave.schedule('late callback');
  await autosave.flush();
  assert.deepEqual(writes, []);
  assert.equal(autosave.dirty, false);
});
