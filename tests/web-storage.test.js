import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebStorage } from '../src/scripts/storage/web-storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { indexedDBDouble } from './helpers/indexed-db.js';
import { timetable } from './helpers/storage.js';

test('the web implementation persists separate JSON documents across sessions', async () => {
  const indexedDB = indexedDBDouble();
  const backend = createWebStorage(indexedDB);
  const store = createSemesterStorage({ backend });
  await store.prepare();
  await store.stores(store.read().activeId).timetable.save(timetable());
  const restarted = createSemesterStorage({ backend: createWebStorage(indexedDB) });
  await restarted.prepare();
  assert.deepEqual(restarted.read(), store.read());
  assert.ok(Object.keys(await backend.snapshot()).length > 3);
});

test('quota failures abort every document replacement and allow retry', async () => {
  const indexedDB = indexedDBDouble();
  const backend = createWebStorage(indexedDB);
  const store = createSemesterStorage({ backend });
  await store.prepare();
  const original = await backend.snapshot();
  indexedDB.failNextWrite();
  await assert.rejects(store.rename(store.read().activeId, 'Failed'), /Quota/);
  assert.deepEqual(await backend.snapshot(), original);
  await store.rename(store.read().activeId, 'Retried');
  assert.equal(store.read().semesters[0].name, 'Retried');
});

test('stale browser tabs cannot overwrite a newer committed dataset', async () => {
  const indexedDB = indexedDBDouble();
  const first = createSemesterStorage({ backend: createWebStorage(indexedDB) });
  const second = createSemesterStorage({ backend: createWebStorage(indexedDB) });
  await first.prepare();
  await second.prepare();
  await first.rename(first.read().activeId, 'Latest');
  await assert.rejects(second.exportPortableFiles(), /another tab/);
  await assert.rejects(second.rename(second.read().activeId, 'Stale'));
  const reopened = createSemesterStorage({ backend: createWebStorage(indexedDB) });
  await reopened.prepare();
  assert.equal(reopened.read().semesters[0].name, 'Latest');
});
