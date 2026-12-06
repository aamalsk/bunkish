import test from 'node:test';
import assert from 'node:assert/strict';
import { createRestoreManager } from '../src/scripts/storage/restore.js';
import { timetable } from './helpers/storage.js';
import { fixture } from './helpers/android-device.js';
import { newAttendance } from '../src/scripts/attendance/model.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

test('repeated folder switching preserves exact bytes, resets scoped data and persists across restarts', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  for (const name of ['B', 'A', 'B', 'B', 'A']) {
    disk.next = name;
    await store.connect({ existingOnly: true });
    assert.equal(disk.reference, name);
    assert.equal(store.read().settings.theme, name === 'A' ? 'dark' : 'light');
    assert.equal(store.read().semesters[0].timetable.subjects[0].name, name === 'A' ? 'Original' : 'Other');
    assert.equal(store.read().semesters[0].subjectSettings['subject-1'].color, name === 'A' ? 'blue' : 'red');
    assert.equal(store.read().semesters[0].attendance.startedOn, name === 'A' ? '2026-12-01' : '2026-12-03');
    assert.equal(store.read().semesters[0].draft?.data.subjects[0].name ?? null, name === 'A' ? null : 'Other draft');
    assert.deepEqual(disk.folders, before);
    const restarted = disk.session().store;
    await restarted.prepare();
    assert.deepEqual(restarted.read(), store.read());
  }
  assert.deepEqual(disk.writes, []);
  disk.next = 'B';
  await store.connect({ existingOnly: true });
  await store.saveSettings({ theme: 'blue' });
  assert.deepEqual(disk.folders.A, before.A);
  assert.notDeepEqual(disk.folders.B, before.B);
  assert.ok(disk.writes.every(name => name === 'B'));
});

test('invalid, empty and interrupted targets never replace the previous connection or modify either folder', async () => {
  const { disk, store } = await fixture();
  const old = store.stores(store.read().activeId);
  for (const invalid of [{}, { 'manifest.json': '{bad' }, { ...disk.folders.B, 'transactions/pending/plan.json': '{}' },
    { ...disk.folders.B, 'app-settings.json': '{}' }]) {
    disk.folders.B = invalid;
    const before = structuredClone(disk.folders);
    await assert.rejects(store.connect({ existingOnly: true }));
    assert.equal(disk.reference, 'A');
    assert.equal(store.read().settings.theme, 'dark');
    assert.deepEqual(disk.folders, before);
    assert.equal((await old.timetable.read()).data.subjects[0].name, 'Original');
  }
  await old.saveSubjectSettings({ still: 'connected' });
  assert.ok(disk.writes.every(name => name === 'A'));
});

test('read, grant and persistence failures roll back staging and allow a later successful selection', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  for (const hook of ['select', 'read', 'beforeAccept']) {
    disk.hooks[hook] = async name => { if (hook !== 'read' || name === 'B') throw new Error('Permission revoked / switch interrupted'); };
    await assert.rejects(store.connect({ existingOnly: true }), /revoked/);
    delete disk.hooks[hook];
    assert.equal(disk.reference, 'A');
    assert.deepEqual(disk.folders, before);
    const restarted = disk.session().store;
    await restarted.prepare();
    assert.equal(restarted.read().settings.theme, 'dark');
  }
  await store.connect({ existingOnly: true });
  assert.equal(disk.reference, 'B');
});

test('a target modified after validation fails activation and retains the old adapter', async () => {
  const { disk, store } = await fixture();
  const old = store.stores(store.read().activeId);
  const before = structuredClone(disk.folders.A);
  disk.hooks.beforeAccept = () => { disk.folders.B['app-settings.json'] += ' '; };
  await assert.rejects(store.connect({ existingOnly: true }), /changed during validation/);
  assert.equal(disk.reference, 'A');
  assert.deepEqual(disk.folders.A, before);
  await old.attendance.save(newAttendance('2026-12-02'));
  assert.ok(disk.writes.every(name => name === 'A'));
});

test('picker cancellation preserves the active connection and its adapters', async () => {
  const { disk, store } = await fixture();
  const old = store.stores(store.read().activeId);
  disk.next = null;
  assert.equal(await store.connect({ existingOnly: true }), false);
  assert.equal(disk.reference, 'A');
  await old.saveSubjectSettings({ kept: true });
  assert.ok(disk.writes.every(name => name === 'A'));
});

test('switching waits for pending writes and rejects writes and backups queued against the previous dataset', async () => {
  const { disk, store, plugin } = await fixture();
  const beforeB = structuredClone(disk.folders.B);
  const old = store.stores(store.read().activeId);
  const nativeConnection = (await plugin.status()).connection;
  const hold = gate();
  let writing = false;
  disk.hooks.apply = async () => { writing = true; await hold.promise; };
  const save = store.saveSettings({ savedBeforeSwitch: true });
  while (!writing) await tick();
  const switching = store.connect({ existingOnly: true });
  const staleWrite = assert.rejects(old.attendance.save(newAttendance()), /restored or changed/);
  const staleSettings = assert.rejects(store.saveSettings({ wrong: true }), /restored or changed/);
  const staleBackup = assert.rejects(store.createBackup(), /dataset changed/);
  await tick();
  assert.equal(disk.reference, 'A');
  hold.release();
  await Promise.all([save, switching, staleWrite, staleSettings, staleBackup]);
  assert.ok(disk.writes.every(name => name === 'A'));
  assert.deepEqual(disk.folders.B, beforeB);
  assert.deepEqual(disk.backups, []);
  await assert.rejects(plugin.apply({ connection: nativeConnection, writes: { 'manifest.json': 'bad' } }), /connection changed/);
  await assert.rejects(old.timetable.save(timetable('Stale')), /restored or changed/);
  disk.next = 'A';
  await store.connect({ existingOnly: true });
  assert.deepEqual(store.read().settings, { savedBeforeSwitch: true });
});

test('failed pending writes settle before switching without replaying or discarding the old transaction', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  const hold = gate();
  let writing = false;
  disk.hooks.apply = async name => { if (name === 'A') { writing = true; await hold.promise; throw new Error('Full'); } };
  const save = assert.rejects(store.saveSettings({ unsaved: true }), /Full/);
  while (!writing) await tick();
  const switching = store.connect({ existingOnly: true });
  hold.release();
  await Promise.all([save, switching]);
  assert.equal(disk.reference, 'B');
  assert.deepEqual(disk.folders, before);
});

test('reads remain on the old dataset during staging and late global operations cannot attach to the candidate', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  const original = store.read();
  const hold = gate();
  let reading = false;
  disk.hooks.read = async name => { if (name === 'B') { reading = true; await hold.promise; } };
  const switching = store.connect({ existingOnly: true });
  while (!reading) await tick();
  assert.deepEqual(store.read(), original);
  const lateSettings = assert.rejects(store.saveSettings({ oldBackgroundTask: true }), /restored or changed/);
  const lateExport = assert.rejects(store.exportPortableFiles(), /dataset changed/);
  hold.release();
  await Promise.all([switching, lateSettings, lateExport]);
  assert.deepEqual(disk.folders, before);
});

test('a completed switch with a lost bridge reply reconciles to the durable new folder', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  disk.hooks.afterAccept = () => { throw new Error('Lost reply'); };
  await store.connect({ existingOnly: true });
  assert.equal(store.read().settings.theme, 'light');
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.deepEqual(restarted.read(), store.read());
  assert.deepEqual(disk.folders, before);
});

test('process interruption before activation restarts on the previous folder without changing either dataset', async () => {
  const { disk } = await fixture();
  const before = structuredClone(disk.folders);
  const interrupted = disk.session().plugin;
  const selected = await interrupted.selectFolder();
  await interrupted.read({ connection: selected.connection });
  // Drop the entire staged bridge/backend, as on process death.
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.equal(disk.reference, 'A');
  assert.equal(restarted.read().settings.theme, 'dark');
  assert.deepEqual(disk.folders, before);
});

test('an unconfirmable bridge interruption blocks old-token writes and restart recovers the durable connection', async () => {
  const { disk, store, plugin } = await fixture();
  const before = structuredClone(disk.folders);
  disk.hooks.afterAccept = () => {
    plugin.status = async () => { throw new Error('Bridge unavailable'); };
    throw new Error('Lost reply');
  };
  await assert.rejects(store.connect({ existingOnly: true }), /Confirm a data folder/);
  await assert.rejects(store.saveSettings({ wrongFolder: true }), /Confirm a data folder/);
  assert.deepEqual(disk.folders, before);
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.equal(disk.reference, 'B');
  assert.equal(restarted.read().settings.theme, 'light');
});

test('a backup already in progress completes for the old dataset before switching', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  const hold = gate();
  let backingUp = false;
  disk.hooks.backup = async () => { backingUp = true; await hold.promise; };
  const backup = store.createBackup();
  while (!backingUp) await tick();
  const switching = store.connect({ existingOnly: true });
  await tick();
  assert.equal(disk.reference, 'A');
  hold.release();
  await Promise.all([backup, switching]);
  assert.deepEqual(disk.backups, [{ name: 'A', files: before.A }]);
  assert.deepEqual(disk.folders, before);
});

test('restore confirmations and source pickers cannot cross a folder switch', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  const pending = await store.prepareRestoreFiles(disk.folders.B);
  const hold = gate();
  const selecting = createRestoreManager(store, { async select() { await hold.promise; return { files: before.B }; } }).select();
  await store.connect({ existingOnly: true });
  await assert.rejects(pending.restore({ confirmed: true }), /Data changed/);
  hold.release();
  await assert.rejects(selecting, /data folder changed/);
  assert.deepEqual(disk.folders, before);
  assert.deepEqual(disk.backups, []);
});

test('restoring after a switch backs up and replaces only the newly connected folder', async () => {
  const { disk, store } = await fixture();
  const before = structuredClone(disk.folders);
  await store.connect({ existingOnly: true });
  const pending = await store.prepareRestoreFiles(before.A);
  await pending.restore({ confirmed: true });
  assert.deepEqual(disk.backups, [{ name: 'B', files: before.B }]);
  assert.deepEqual(disk.folders.A, before.A);
  assert.ok(disk.writes.every(name => name === 'B'));
  assert.equal(store.read().settings.theme, 'dark');
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.deepEqual(restarted.read(), store.read());
});

test('switching can leave an inaccessible or externally modified active folder without snapshotting it', async () => {
  for (const problem of ['ACCESS_REVOKED', 'External edit']) {
    const { disk, store } = await fixture();
    const before = structuredClone(disk.folders);
    let selections = 0;
    disk.hooks.select = () => { selections++; };
    disk.hooks.read = name => { if (name === 'A') throw Object.assign(new Error(problem), { code: problem }); };
    await store.connect({ existingOnly: true });
    assert.equal(selections, 1);
    assert.equal(disk.reference, 'B');
    assert.deepEqual(disk.folders, before);
  }
});

test('uncertain activation makes old data unreadable until a folder connection is confirmed', async () => {
  const { disk, store, plugin } = await fixture();
  disk.hooks.afterAccept = () => {
    plugin.status = async () => { throw new Error('No bridge response'); };
    throw new Error('Lost activation reply');
  };
  await assert.rejects(store.connect({ existingOnly: true }));
  assert.equal(store.connectionUncertain, true);
  assert.equal(store.configured, false);
  assert.throws(() => store.read(), /confirm/i);
});
