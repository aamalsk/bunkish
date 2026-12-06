import test from 'node:test';
import assert from 'node:assert/strict';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend, timetable } from './helpers/storage.js';

test('backup reads validated committed files without any active writes', async () => {
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend, platform: 'android' });
  await store.prepare();
  await store.stores(store.read().activeId).timetable.save(timetable());
  const before = await backend.snapshot();
  backend.commit = async () => { throw new Error('Backup must not write active data'); };
  let captured;
  backend.backup = async files => { captured = structuredClone(files); return {}; };
  await store.createBackup();
  assert.deepEqual(captured, before);
  assert.deepEqual(await backend.snapshot(), before);
});

test('backup failure/cancellation leaves data unchanged and invalid data is never exported', async () => {
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend });
  await store.prepare();
  const before = await backend.snapshot();
  backend.backup = async () => { throw new Error('Storage full'); };
  await assert.rejects(store.createBackup(), /Storage full/);
  assert.deepEqual(await backend.snapshot(), before);
  backend.backup = async () => ({ cancelled: true });
  assert.deepEqual(await store.createBackup(), { cancelled: true });
  backend.snapshot = async () => ({ 'manifest.json': '{bad' });
  await assert.rejects(store.createBackup());
});
