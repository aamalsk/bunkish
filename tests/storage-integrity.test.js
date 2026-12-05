import test from 'node:test';
import assert from 'node:assert/strict';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { parsePortableFiles } from '../src/scripts/storage/portable-storage.js';
import { createLegacyTimetableReader } from '../src/scripts/storage/timetable-storage.js';
import { newAttendance } from '../src/scripts/attendance/model.js';
import { memoryStorage, timetable } from './helpers/storage.js';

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
  assert.throws(() => store.stores(id), /no longer exists/);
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
  denied = false;
  const restarted = database(local, { platform: 'android', plugin });
  const result = parsePortableFiles(await restarted.exportPortableFiles());
  assert.equal(result.semesters.length, 2);
  assert.deepEqual(restarted.read().nativePending, []);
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


test('3: startup recovery can replace a corrupt database after validation', async () => {
  const { local, files } = await populated();
  local.setItem(KEY, '{damaged database');
  assert.throws(() => database(local));
  const recovery = database(local, { recoveryOnly: true });
  await recovery.restorePortableFiles(files);
  assert.equal((await database(local).stores(database(local).read().activeId).timetable.read()).data.subjects[0].name, 'Original');
});

test('3: a failed startup restore commit preserves the exact damaged original', async () => {
  const { local, files } = await populated();
  local.setItem(KEY, '{damaged database');
  local.failWhen((operation, key) => operation === 'set' && key === KEY);
  await assert.rejects(database(local, { recoveryOnly: true }).restorePortableFiles(files), /storage full/);
  assert.equal(local.getItem(KEY), '{damaged database');
});

test('8: serialization cannot turn accepted settings into an unreadable committed database', async () => {
  const { store, local } = await populated();
  const before = local.getItem(KEY);
  assert.throws(() => store.stores(store.read().activeId).saveSubjectSettings(new Date()), /Invalid semester/);
  assert.equal(local.getItem(KEY), before);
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
