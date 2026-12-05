import test from 'node:test';
import assert from 'node:assert/strict';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createPortableFiles, parsePortableFiles } from '../src/scripts/storage/portable-storage.js';
import { createPortableManager } from '../src/scripts/storage/portable-manager.js';
import { createSnapshot, readSnapshots } from '../src/scripts/storage/portable-snapshots.js';
import { createLegacyTimetableReader } from '../src/scripts/storage/timetable-storage.js';
import { newAttendance } from '../src/scripts/attendance/model.js';
import { memoryStorage, timetable, folderStorage } from './helpers/storage.js';

const KEY = 'bunkish.semesters.v1';
const SAVED = 'bunkish.timetable.saved.v1';
const PORTABLE = 'bunkish.timetable.portable.v1';
function database(local = memoryStorage(), options = {}) {
  return createSemesterStorage({ local, platform: 'web', ...options });
}
async function populated(name = 'Original') {
  const local = memoryStorage();
  const store = database(local);
  await store.stores(store.read().activeId).timetable.save(timetable(name));
  return { store, local, files: await store.exportPortableFiles() };
}

test('1: selecting a populated folder after reinstall is read-only until explicit restore', async () => {
  const old = await populated();
  const snapshot = await createSnapshot(old.files);
  const folder = folderStorage(snapshot.files);
  const fresh = database();
  const manager = createPortableManager(fresh, folder);
  const before = structuredClone(folder.files);
  await manager.select();
  fresh.rename(fresh.read().activeId, 'Fresh');
  manager.scheduleSync();
  await manager.whenIdle();
  assert.deepEqual(folder.files, before);
  assert.equal(manager.status().writable, false);
  await manager.restore();
  assert.equal((await fresh.stores(fresh.read().activeId).timetable.read()).data.subjects[0].name, 'Original');
  assert.deepEqual(folder.files, before, 'Restore itself never writes to the backup');
});

test('1: failed selection never enables later background writes', async () => {
  const folder = folderStorage({ 'manifest.json': '{bad' });
  const manager = createPortableManager(database(), folder);
  await assert.rejects(manager.select(), /invalid JSON/);
  manager.scheduleSync();
  await manager.whenIdle();
  assert.equal(folder.writes, 0);
  assert.equal(manager.status().writable, false);
});

test('2: interruptions at every snapshot file boundary preserve the previous committed generation', async () => {
  const old = await populated();
  const first = await createSnapshot(old.files);
  const changed = await populated('New');
  const next = await createSnapshot(changed.files, first.generation);
  for (const count of [0, 1]) {
    const folder = folderStorage(first.files);
    folder.failAfter(count);
    await assert.rejects(folder.write(next.files), /interrupted/);
    const recovered = await readSnapshots(folder.files);
    assert.equal(recovered.generation, first.generation);
    for (const [path, value] of Object.entries(first.files)) assert.equal(folder.files[path], value);
  }
  const folder = folderStorage({ ...first.files, ...next.files });
  const snapshotPath = Object.keys(next.files).find(path => path.endsWith('snapshot.json'));
  folder.files[snapshotPath] = folder.files[snapshotPath].replace('New', 'Tampered');
  const recovered = await readSnapshots(folder.files);
  assert.equal(recovered.generation, first.generation);
  assert.equal(recovered.damaged.length, 1);
});

test('2: partial commit JSON and unreadable generation files fall back without treating the folder as empty', async () => {
  const { files } = await populated();
  const first = await createSnapshot(files);
  const next = await createSnapshot(files, first.generation);
  const commit = Object.keys(next.files).find(path => path.endsWith('commit.json'));
  for (const value of ['{"format":', null]) {
    assert.equal((await readSnapshots({ ...first.files, ...next.files, [commit]: value })).generation, first.generation);
    await assert.rejects(readSnapshots({ ...next.files, [commit]: value }), /No valid committed/);
  }
});

test('3: failed recovery write or local restore commit leaves the whole current database unchanged', async () => {
  const original = await populated();
  const replacement = await populated('Replacement');
  for (const stage of ['recovery', 'commit']) {
    const before = original.local.getItem(KEY);
    original.local.failWhen((operation, key) => operation === 'set' && (stage === 'recovery' ? key.startsWith('bunkish.recovery.v2.') : key === KEY));
    await assert.rejects(original.store.restorePortableFiles(replacement.files), /storage full/);
    assert.equal(original.local.getItem(KEY), before);
    original.local.failWhen(null);
  }
});

test('3: recovery is immutable, survives restart and supports repeated rollback', async () => {
  const original = await populated();
  const replacement = await populated('Replacement');
  await original.store.restorePortableFiles(replacement.files);
  const recovered = database(original.local);
  const first = recovered.listRecovery().find(record => record.reason === 'Before portable restore');
  const raw = original.local.getItem('bunkish.recovery.v2.' + first.id);
  await recovered.restoreRecovery(first.id);
  assert.equal((await recovered.stores(recovered.read().activeId).timetable.read()).data.subjects[0].name, 'Original');
  await recovered.restorePortableFiles(replacement.files);
  assert.equal(original.local.getItem('bunkish.recovery.v2.' + first.id), raw);
  assert.ok(recovered.listRecovery().length >= 3);
});

test('4: Android reinstall restores without native timetable folder preferences or writes', async () => {
  const { files } = await populated();
  const store = database(memoryStorage(), { platform: 'android', plugin: {
    read() { assert.fail('Restore must not require old native folder access'); },
    write() { assert.fail('No native dual write'); },
  } });
  await store.restorePortableFiles(files);
  assert.deepEqual(store.read().nativePending, []);
  assert.equal((await store.stores(store.read().activeId).timetable.read()).data.subjects[0].name, 'Original');
});

test('6: native migration supersedes stale local aliases and later saves are authoritative on export', async () => {
  const local = memoryStorage();
  const old = database(local);
  const metadata = old.read();
  delete metadata.storageVersion;
  delete metadata.nativePending;
  metadata.semesters[0].values[SAVED] = JSON.stringify(timetable('Stale'));
  metadata.semesters[0].values[PORTABLE] = JSON.stringify(timetable('Also stale'));
  local.setItem(KEY, JSON.stringify(metadata));
  let reads = 0;
  const store = database(local, { platform: 'android', plugin: {
    async read() { reads++; return { connected: true, json: JSON.stringify(timetable('Native latest')) }; },
  } });
  let files = await store.exportPortableFiles();
  assert.equal(JSON.parse(files[`semesters/${metadata.activeId}/timetable.json`]).subjects[0].name, 'Native latest');
  await store.stores(metadata.activeId).timetable.save(timetable('Local latest'));
  files = await database(local, { platform: 'android', plugin: { read() { assert.fail('Must not reimport old native data'); } } }).exportPortableFiles();
  assert.equal(JSON.parse(files[`semesters/${metadata.activeId}/timetable.json`]).subjects[0].name, 'Local latest');
  assert.equal(reads, 1);
});

test('7: automatic backups resume on refresh, surface revoked access, and retry after reconnect', async () => {
  const { store, files } = await populated();
  const first = await createSnapshot(files);
  const folder = folderStorage(first.files);
  store.setPortableState({ mode: 'write', location: 'test-folder', generation: first.generation, datasetId: store.read().datasetId });
  const manager = createPortableManager(store, folder);
  let failures = 0;
  manager.subscribe(status => { if (status.error) failures++; });
  await manager.refresh();
  assert.equal(manager.status().writable, true);
  assert.equal((await readSnapshots(folder.files)).generation, first.generation, 'Unchanged revisions do not create redundant backups');
  folder.revoke();
  store.rename(store.read().activeId, 'Offline change');
  manager.scheduleSync();
  await manager.whenIdle();
  assert.match(manager.status().error, /ACCESS_REVOKED/);
  assert.ok(failures);
  folder.revoke(false);
  await manager.refresh();
  assert.equal(manager.status().error, '');
  assert.equal((await readSnapshots(folder.files)).data.semesters[0].name, 'Offline change');
});

test('7: simultaneous export, restore and scheduled sync are serialized', async () => {
  const { store, files } = await populated();
  const folder = folderStorage((await createSnapshot(files)).files);
  store.setPortableState({ mode: 'write', location: 'test-folder', generation: (await readSnapshots(folder.files)).generation, datasetId: store.read().datasetId });
  const manager = createPortableManager(store, folder);
  await manager.refresh();
  await Promise.all([manager.exportNow(), manager.restore(), manager.exportNow()]);
  assert.equal((await readSnapshots(folder.files)).data.datasetId, store.read().datasetId);
  assert.equal(manager.status().error, '');
});

test('7: an externally advanced folder pauses automatic writes instead of masking another writer', async () => {
  const { store, files } = await populated();
  const folder = folderStorage((await createSnapshot(files)).files);
  store.setPortableState({ mode: 'write', location: 'test-folder', generation: (await readSnapshots(folder.files)).generation, datasetId: store.read().datasetId });
  const manager = createPortableManager(store, folder);
  await manager.refresh();
  const external = await createSnapshot(files, (await readSnapshots(folder.files)).generation);
  Object.assign(folder.files, external.files);
  await assert.rejects(manager.exportNow(), /changed outside/);
  assert.equal(manager.status().writable, false);
});

test('8: complete model, reserved key, metadata, and exact path validation happens before replacement', async () => {
  const { store, local, files } = await populated();
  const manifest = JSON.parse(files['manifest.json']);
  const id = manifest.activeSemesterId;
  const cases = [
    { ...files, [`semesters/${id}/timetable.json`]: '{"schemaVersion":1,"subjects":[],"days":{}}' },
    { ...files, [`semesters/${id}/attendance.json`]: '{"schemaVersion":999}' },
    { ...files, [`semesters/${id}/draft.json`]: '{"data":{}}' },
    { ...files, 'manifest.json': JSON.stringify({ ...manifest, semesters: [{ ...manifest.semesters[0], id: '../bad' }] }) },
  ];
  for (const name of ['attendance', 'draft']) {
    cases[name === 'attendance' ? 1 : 2]['manifest.json'] = JSON.stringify({ ...manifest, semesters: [{ ...manifest.semesters[0], files: [...manifest.semesters[0].files, `semesters/${id}/${name}.json`] }] });
  }
  const extra = `semesters/${id}/extra-data.json`;
  for (const value of [{ custom: 1 }, { 'bunkish.attendance.v1': '{}' }, { 'bunkish.timetable.draft.v1': '{}' }]) {
    cases.push({ ...files, [extra]: JSON.stringify(value), 'manifest.json': JSON.stringify({ ...manifest, semesters: [{ ...manifest.semesters[0], files: [...manifest.semesters[0].files, extra] }] }) });
  }
  cases.push({ ...files, 'manifest.json': JSON.stringify({ ...manifest, semesters: [{ ...manifest.semesters[0], files: [...manifest.semesters[0].files, manifest.semesters[0].files[0]] }] }) });
  const second = structuredClone(manifest.semesters[0]);
  second.id = 'abcdefab-1234-1234-1234-123456789abc';
  second.legacy = true;
  second.files = [];
  cases.push({ ...files, 'manifest.json': JSON.stringify({ ...manifest, semesters: [{ ...manifest.semesters[0], legacy: true }, second] }) });
  for (const invalid of cases) {
    const before = local.getItem(KEY);
    await assert.rejects(store.restorePortableFiles(invalid));
    assert.equal(local.getItem(KEY), before);
  }
});

test('9: failed deletion commit preserves the complete semester and all native recovery sources', async () => {
  const { store, local } = await populated();
  const id = store.read().activeId;
  await store.stores(id).attendance.save(newAttendance('2026-12-04'));
  const before = local.getItem(KEY);
  local.failWhen((operation, key) => operation === 'set' && key === KEY);
  await assert.rejects(store.remove(id), /storage full/);
  assert.equal(local.getItem(KEY), before);
  local.failWhen(null);
  await store.remove(id);
  const rollback = store.listRecovery().find(item => item.reason === 'Before semester deletion');
  await store.restoreRecovery(rollback.id);
  assert.ok((await store.stores(id).attendance.read()).data);
  assert.equal((await store.stores(id).timetable.read()).data.subjects[0].name, 'Original');
});

test('10: interrupted native migration is resumable without publishing incomplete exports or losing sources', async () => {
  const local = memoryStorage();
  const old = database(local);
  const second = old.create('Second');
  const data = old.read();
  delete data.storageVersion;
  delete data.nativePending;
  local.setItem(KEY, JSON.stringify(data));
  let denied = true;
  const plugin = {
    async capabilities() { return { semesters: true }; },
    async read({ semesterId }) {
      if (semesterId === second && denied) return { connected: false, needsAccess: true };
      return { connected: true, json: JSON.stringify(timetable(semesterId ? 'Second' : 'First')) };
    },
    write() { assert.fail('Never overwrite migration sources'); },
    remove() { assert.fail('Never delete migration sources'); },
  };
  const store = database(local, { platform: 'android', plugin });
  await assert.rejects(store.exportPortableFiles(), /migration/);
  assert.deepEqual(store.read().nativePending, [second]);
  const firstRecovery = store.listRecovery().find(item => item.reason === 'Before storage migration');
  assert.ok(firstRecovery);
  denied = false;
  const restarted = database(local, { platform: 'android', plugin });
  const result = parsePortableFiles(await restarted.exportPortableFiles());
  assert.equal(result.semesters.length, 2);
  assert.deepEqual(restarted.read().nativePending, []);
  await restarted.restoreRecovery(firstRecovery.id);
  assert.equal(restarted.read().nativePending.length, 2, 'Rollback retains migration markers and original native references');
});

test('10: migration local commit failures retain old keys and retry the native import', async () => {
  const local = memoryStorage();
  const source = JSON.stringify(timetable('Native'));
  local.setItem(SAVED, JSON.stringify(timetable('Legacy local')));
  const store = database(local, { platform: 'android', plugin: { async read() { return { connected: true, json: source }; } } });
  const before = local.getItem(KEY);
  local.failWhen((operation, key) => operation === 'set' && key === KEY);
  await assert.rejects(store.prepare(), /storage full/);
  assert.equal(local.getItem(KEY), before);
  assert.ok(local.getItem(SAVED));
  local.failWhen(null);
  await store.prepare();
  assert.equal((await store.stores(store.read().activeId).timetable.read()).data.subjects[0].name, 'Native');
});

test('11: legacy recovery imports a valid backup or pending first save when current data is damaged', async () => {
  for (const key of ['backupJson', 'pendingJson']) {
    const reader = createLegacyTimetableReader({ semesterId: null, plugin: {
      async read() { return { connected: true, json: '{"schemaVersion":1,"subjects":[],"days":{}}', [key]: JSON.stringify(timetable('Recovered')) }; },
    } });
    const result = await reader.read();
    assert.equal(result.recovered, true);
    assert.equal(result.data.subjects[0].name, 'Recovered');
  }
});

test('11: failed first snapshot publication leaves local data available and can be retried with a fresh generation', async () => {
  const { store } = await populated();
  const folder = folderStorage();
  folder.failAfter(1);
  const manager = createPortableManager(store, folder);
  await assert.rejects(manager.select(), /interrupted/);
  assert.equal((await readSnapshots(folder.files)).data, null);
  assert.ok((await store.stores(store.read().activeId).timetable.read()).data);
  folder.failAfter(-1);
  await manager.exportNow();
  assert.equal((await readSnapshots(folder.files)).data.datasetId, store.read().datasetId);
});


test('1/7: selection remains read-only across focus refresh and process restart', async () => {
  const { store, files } = await populated();
  const folder = folderStorage((await createSnapshot(files)).files);
  const manager = createPortableManager(store, folder);
  await manager.select();
  const before = structuredClone(folder.files);
  await manager.refresh();
  await createPortableManager(store, folder).refresh();
  assert.deepEqual(folder.files, before);
});

test('7: restoring an old installation checkpoint cannot silently publish stale local data', async () => {
  const { store, local, files } = await populated();
  const snapshot = await createSnapshot(files);
  const folder = folderStorage(snapshot.files);
  store.setPortableState({ mode: 'write', location: 'test-folder', generation: snapshot.generation, datasetId: store.read().datasetId });
  const oldLocal = new Map(local.values);
  const manager = createPortableManager(store, folder);
  await manager.refresh();
  store.rename(store.read().activeId, 'Latest remote');
  await manager.exportNow();
  local.values.clear();
  for (const [key, value] of oldLocal) local.values.set(key, value);
  const restarted = createPortableManager(database(local), folder);
  const before = structuredClone(folder.files);
  await restarted.refresh();
  assert.equal(restarted.status().writable, false);
  assert.deepEqual(folder.files, before);
});


test('restoring invalidates old semester adapters even when the imported IDs are identical', async () => {
  const { store, files } = await populated();
  const id = store.read().activeId;
  const stale = store.stores(id);
  await store.restorePortableFiles(files);
  await assert.rejects(stale.timetable.save(timetable('Stale controller')), /database was restored/);
  await assert.rejects(stale.attendance.save(newAttendance('2026-12-04')), /database was restored/);
  assert.throws(() => stale.saveSubjectSettings({ color: 'red' }), /database was restored/);
  assert.equal((await store.stores(id).timetable.read()).data.subjects[0].name, 'Original');
});


test('2/10: interrupted first generation publication can still restore the legacy manifest', async () => {
  const { files } = await populated();
  const next = await createSnapshot(files);
  const commit = Object.keys(next.files).find(path => path.endsWith('commit.json'));
  const folder = { ...files, ...next.files, [commit]: '{partial' };
  const recovered = await readSnapshots(folder);
  assert.equal(recovered.generation, null);
  assert.equal(recovered.damaged.length, 1);
  assert.equal(recovered.data.semesters[0].name, 'Semester 1');
});

test('3/8: corrupt recovery contents cannot replace the current database', async () => {
  const { store, local, files } = await populated();
  await store.restorePortableFiles(files);
  const record = store.listRecovery()[0];
  record.data.semesters[0].values['bunkish.attendance.v1'] = '{bad';
  local.setItem('bunkish.recovery.v2.' + record.id, JSON.stringify(record));
  const before = local.getItem(KEY);
  await assert.rejects(store.restoreRecovery(record.id));
  assert.equal(local.getItem(KEY), before);
});


test('3: startup recovery can restore a corrupt database while preserving its exact original bytes', async () => {
  const { local, files } = await populated();
  local.setItem(KEY, '{damaged database');
  assert.throws(() => database(local));
  const recovery = database(local, { recoveryOnly: true });
  await recovery.restorePortableFiles(files);
  assert.ok([...local.values].some(([key, value]) => key.startsWith('bunkish.damaged.v2.') && JSON.parse(value).raw === '{damaged database'));
  assert.equal((await database(local).stores(database(local).read().activeId).timetable.read()).data.subjects[0].name, 'Original');
});

test('3: startup recovery stops if the damaged original cannot be preserved', async () => {
  const { local, files } = await populated();
  local.setItem(KEY, '{damaged database');
  local.failWhen((operation, key) => operation === 'set' && key.startsWith('bunkish.damaged.v2.'));
  await assert.rejects(database(local, { recoveryOnly: true }).restorePortableFiles(files), /storage full/);
  assert.equal(local.getItem(KEY), '{damaged database');
});

test('10: the previous implementation recovery copy is retained and made available for rollback', async () => {
  const { local, store } = await populated();
  const before = store.read();
  delete before.storageVersion;
  delete before.nativePending;
  local.setItem('bunkish.recovery.v1', JSON.stringify(before));
  local.setItem(KEY, JSON.stringify(before));
  const migrated = database(local);
  const record = migrated.listRecovery().find(item => item.reason === 'Legacy restore recovery');
  assert.ok(record);
  await migrated.restoreRecovery(record.id);
  assert.equal(migrated.read().activeId, before.activeId);
  assert.equal(local.getItem('bunkish.recovery.v1'), JSON.stringify(before));
});


test('8: serialization cannot turn accepted settings into an unreadable committed database', async () => {
  const { store, local } = await populated();
  const before = local.getItem(KEY);
  assert.throws(() => store.stores(store.read().activeId).saveSubjectSettings(new Date()), /Invalid semester/);
  assert.equal(local.getItem(KEY), before);
});

test('3/7: a checkpoint failure after a successful restore is reported without misreporting local rollback', async () => {
  const { files } = await populated('Backup');
  const local = memoryStorage();
  const store = database(local);
  const folder = folderStorage((await createSnapshot(files)).files);
  const manager = createPortableManager(store, folder);
  await manager.select();
  local.failWhen((operation, key) => operation === 'set' && key === 'bunkish.portable.state.v2');
  const result = await manager.restore();
  assert.equal(result.activeId, store.read().activeId);
  assert.equal((await store.stores(result.activeId).timetable.read()).data.subjects[0].name, 'Backup');
  assert.equal(manager.status().writable, false);
  assert.match(manager.status().warning, /restored locally/);
  assert.equal(folder.writes, 0);
});


test('6/10: missing native preferences cannot promote a stale local copy during upgrade', async () => {
  const { store: old, local } = await populated('Stale local');
  const data = old.read();
  delete data.storageVersion;
  local.setItem(KEY, JSON.stringify(data));
  const store = database(local, { platform: 'android', plugin: {
    async read() { return { connected: false, needsAccess: false }; },
    async requestDirectory() { return { connected: true, json: JSON.stringify(timetable('Recovered native')) }; },
  } });
  await assert.rejects(store.exportPortableFiles(), /Reconnect/);
  assert.equal((await store.stores(data.activeId).timetable.read()).connected, false);
  await store.stores(data.activeId).timetable.connect();
  const files = await store.exportPortableFiles();
  assert.equal(JSON.parse(files[`semesters/${data.activeId}/timetable.json`]).subjects[0].name, 'Recovered native');
});
