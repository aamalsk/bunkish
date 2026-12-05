import test from 'node:test';
import assert from 'node:assert/strict';
import { createRestoreManager, createRestoreSource } from '../src/scripts/storage/restore.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryStorage, timetable } from './helpers/storage.js';
import { createSnapshot } from './helpers/snapshots.js';

const KEY = 'bunkish.semesters.v1';
async function fixture() {
  const local = memoryStorage();
  const store = createSemesterStorage({ local, platform: 'web' });
  await store.stores(store.read().activeId).timetable.save(timetable());
  return { store, local, files: await store.exportPortableFiles() };
}
function manager(store, files) {
  return createRestoreManager(store, { async select() { return { files }; } });
}

test('folder and extracted ZIP backups validate without writes, then replace atomically on confirmation', async () => {
  const backup = await fixture();
  const snapshots = await createSnapshot(backup.files);
  const newer = await createSnapshot(backup.files, snapshots.generation);
  for (const files of [backup.files, snapshots.files, { ...snapshots.files, ...newer.files },
    Object.fromEntries(Object.entries(backup.files).map(([path, text]) => [`Bunkish/${path}`, text])),
    Object.fromEntries(Object.entries(snapshots.files).map(([path, text]) => [`Bunkish/${path}`, text]))]) {
    const current = await fixture();
    current.store.create('Extra semester');
    const before = new Map(current.local.values);
    const pending = await manager(current.store, files).select();
    assert.equal(pending.semesters, 1);
    assert.deepEqual(current.local.values, before, 'Reading and validation never modify local storage');
    const source = structuredClone(files);
    await pending.restore();
    assert.equal(current.store.read().activeId, backup.store.read().activeId);
    assert.equal(current.store.read().semesters.length, 1);
    assert.equal((await current.store.stores(current.store.read().activeId).timetable.read()).data.subjects[0].name, 'Economics');
    assert.deepEqual(files, source, 'Restoration does not change its source');
    assert.equal(current.local.values.size, before.size, 'No recovery copies or folder preferences are created');
    const restarted = createSemesterStorage({ local: current.local, platform: 'web' });
    assert.equal(restarted.read().activeId, backup.store.read().activeId);
  }
});

test('invalid or corrupt backups, including partial generations, leave every existing key untouched', async () => {
  const { store, local, files } = await fixture();
  const first = await createSnapshot(files);
  const next = await createSnapshot(files, first.generation);
  const raw = Object.keys(next.files).find(path => path.endsWith('snapshot.json'));
  const commit = Object.keys(next.files).find(path => path.endsWith('commit.json'));
  const id = store.read().activeId;
  const missingSettings = { ...files };
  delete missingSettings[`semesters/${id}/subject-settings.json`];
  const cases = [null, {}, { 'manifest.json': '{bad' }, missingSettings,
    { ...files, 'other.json': '{}' },
    { ...first.files, ...next.files, [raw]: next.files[raw].replace('Economics', 'Tampered') },
    { ...first.files, ...next.files, [commit]: '{partial' },
    { ...files, [raw]: next.files[raw] },
    { [commit]: next.files[commit] },
    { ...files, 'generations/unsafe/commit.json': '{}' },
    { 'first/manifest.json': files['manifest.json'], 'second/manifest.json': files['manifest.json'] },
  ];
  for (const invalid of cases) {
    const before = new Map(local.values);
    await assert.rejects(manager(store, invalid).select(), /Existing data was not changed/);
    assert.deepEqual(local.values, before);
  }
});

test('cancellation, interrupted provider reads and concurrent selections cannot replace existing data', async () => {
  const { store, local, files } = await fixture();
  const before = new Map(local.values);
  for (const result of [null, { cancelled: true }]) {
    assert.equal(await createRestoreManager(store, { async select() { return result; } }).select(), null);
  }
  await assert.rejects(createRestoreManager(store, { async select() { throw new Error('Access was interrupted'); } }).select(), /interrupted/);
  let finish;
  const restore = createRestoreManager(store, { select: () => new Promise(resolve => { finish = resolve; }) });
  const selection = restore.select();
  await assert.rejects(restore.select(), /already open/);
  finish({ files });
  await selection; // Simulate closing/restarting the app before confirmation.
  assert.deepEqual(local.values, before);
  assert.deepEqual(createSemesterStorage({ local, platform: 'web' }).read(), store.read());
});

test('storage quota failure and edits while confirmation is open preserve the current database', async () => {
  const { store, local, files } = await fixture();
  const pending = await manager(store, files).select();
  const before = new Map(local.values);
  local.failWhen((operation, key) => operation === 'set' && key === KEY);
  assert.throws(() => pending.restore(), /storage full/);
  assert.deepEqual(local.values, before);
  local.failWhen(null);
  store.rename(store.read().activeId, 'New edit');
  const changed = new Map(local.values);
  assert.throws(() => pending.restore(), /Data changed/);
  assert.deepEqual(local.values, changed);
});

test('validated imports cannot be changed by modifying the original files before confirmation', async () => {
  const { store, files } = await fixture();
  const pending = await manager(store, files).select();
  files['manifest.json'] = '{broken';
  await pending.restore();
  assert.equal(store.read().semesters.length, 1);
});

test('Android source uses the one-shot native selector and browser users receive a clear limitation', async () => {
  const result = { cancelled: true };
  const source = createRestoreSource({ platform: 'android', plugin: { async selectBackup() { return result; } } });
  assert.equal(await source.select(), result);
  await assert.rejects(createRestoreSource({ platform: 'web' }).select(), /Android app/);
});
