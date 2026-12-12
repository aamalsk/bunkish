import test from 'node:test';
import assert from 'node:assert/strict';
import { createAndroidStorage } from '../src/scripts/storage/android-storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { timetable } from './helpers/storage.js';

test('Android selects and accepts one shared dataset without accessing browser persistence', async () => {
  const keys = ['localStorage', 'sessionStorage', 'indexedDB'];
  const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, get() { throw new Error(`${key} must not be accessed`); } });
  try {
    const files = {};
    let granted = false;
    let accepted = 0;
    const plugin = {
      async status() { return { configured: granted, connection: 'active' }; },
      async selectFolder() { granted = true; return { connection: 'selected' }; },
      async acceptFolder() { accepted++; },
      async read() { if (!granted) throw Object.assign(new Error('Reconnect'), { code: 'ACCESS_REVOKED' }); return { files: { ...files } }; },
      async apply({ checks = {}, writes = {}, removes = [] }) {
        if (!granted) throw Object.assign(new Error('Reconnect'), { code: 'ACCESS_REVOKED' });
        for (const [path, value] of Object.entries(checks)) assert.equal(files[path] ?? null, value);
        Object.assign(files, writes);
        for (const path of removes) delete files[path];
      },
      async createBackup({ files: snapshot }) { assert.deepEqual(snapshot, files); return {}; },
    };
    const store = createSemesterStorage({ backend: createAndroidStorage(plugin) });
    await store.prepare({ allowUnconfigured: true });
    assert.equal(store.configured, false);
    assert.deepEqual(files, {});
    await assert.rejects(store.prepare(), { code: 'ACCESS_REVOKED' });
    assert.deepEqual(files, {});
    await store.connect();
    assert.equal(accepted, 1);
    await store.stores(store.read().activeId).timetable.save(timetable());
    await store.createBackup();
    const beforeData = store.read();
    const before = { ...files };
    granted = false;
    await assert.rejects(store.rename(store.read().activeId, 'Unsaved'), { code: 'ACCESS_REVOKED' });
    assert.deepEqual(files, before);
    const reinstalled = createSemesterStorage({ backend: createAndroidStorage(plugin) });
    await reinstalled.connect();
    assert.equal(store.connectionUnavailable, true);
    assert.throws(() => store.read(), /unavailable/);
    assert.deepEqual(reinstalled.read(), beforeData);
  } finally {
    keys.forEach((key, index) => {
      if (descriptors[index]) Object.defineProperty(globalThis, key, descriptors[index]);
      else delete globalThis[key];
    });
  }
});

test('Android folder display metadata follows only the accepted SAF connection and survives reload', async () => {
  let selected = { connection: 'candidate', folder: 'provider:other', folderLocation: 'Storage volume 1234-ABCD / School/Bunkish' };
  let active = { connection: 'active', folder: 'provider:original', folderLocation: 'Internal storage / Documents/MyBunkish' };
  const plugin = {
    async status() { return { ...active, configured: true }; },
    async read() { return { files: {}, entries: 0 }; },
    async selectFolder() { return selected; },
    async discardFolder() {},
    async acceptFolder() { active = { ...selected }; },
  };
  const backend = createAndroidStorage(plugin);
  const store = createSemesterStorage({ backend });
  await backend.load();
  assert.equal(store.connectionLocation, active.folderLocation);
  await backend.select();
  assert.equal(store.connectionLocation, active.folderLocation);
  await backend.reject();
  assert.equal(store.connectionLocation, active.folderLocation);
  selected = { cancelled: true };
  await backend.select();
  assert.equal(store.connectionLocation, active.folderLocation);
  selected = { connection: 'new', folder: 'provider:new', folderLocation: 'Storage volume 1234-ABCD / NewFolder' };
  await backend.select();
  await backend.accept({});
  assert.equal(store.connectionLocation, selected.folderLocation);
  const restarted = createAndroidStorage(plugin);
  await restarted.load();
  assert.equal(restarted.location, selected.folderLocation);
  assert.equal(restarted.identity, selected.folder);
});
