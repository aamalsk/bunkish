import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, memoryBackend, timetable } from './helpers/storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { newAttendance, markClassAttendance } from '../src/scripts/attendance/model.js';

async function populated() {
  const store = await memoryRepository();
  const first = store.read().activeId;
  const scoped = store.stores(first);
  await scoped.timetable.save(timetable());
  await scoped.attendance.save(markClassAttendance(newAttendance('2026-12-04'), '2026-12-04', 'class', 'cancelled'));
  await scoped.saveSubjectSettings({ 'subject-1': { color: 'blue', minimumPercent: 80 } });
  await scoped.timetable.writeDraft({ data: timetable('Edited'), stage: 'schedule', day: 'Monday', initializedSchedule: true, baseSavedAt: timetable().savedAt });
  await store.saveSettings({ theme: 'dark' });
  const second = await store.create('Second');
  await store.activate(second);
  return store;
}

test('all semesters, settings, attendance and drafts survive a complete portable round trip', async () => {
  const store = await populated();
  const files = await store.exportPortableFiles();
  const restored = createSemesterStorage({ platform: 'android', backend: memoryBackend(files) });
  await restored.prepare();
  assert.deepEqual(restored.read(), store.read());
});

test('serialized concurrent domain mutations do not lose each other', async () => {
  const store = await memoryRepository();
  const id = store.read().activeId;
  const scoped = store.stores(id);
  await Promise.all([scoped.timetable.save(timetable()), scoped.attendance.save(newAttendance()), scoped.saveSubjectSettings({ color: 'blue' }), store.rename(id, 'Renamed')]);
  const saved = store.read().semesters[0];
  assert.equal(saved.name, 'Renamed');
  assert.ok(saved.timetable);
  assert.ok(saved.attendance);
  assert.deepEqual(saved.subjectSettings, { color: 'blue' });
});

test('semester deletion, activation and names preserve isolation', async () => {
  const store = await populated();
  const first = store.read().semesters[0].id;
  const second = store.read().activeId;
  assert.equal((await store.stores(second).timetable.read()).data, null);
  await store.remove(second);
  assert.equal(store.read().activeId, first);
  assert.ok((await store.stores(first).timetable.read()).data);
  await assert.rejects(store.rename(first, ' '));
  await store.remove(first);
  assert.equal(store.read().semesters.length, 1);
  assert.notEqual(store.read().activeId, first);
});

test('failed commits preserve committed memory and folder data', async () => {
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend });
  await store.prepare();
  const before = store.read();
  const bytes = await backend.snapshot();
  backend.commit = async () => { throw new Error('Storage full'); };
  await assert.rejects(store.rename(before.activeId, 'Lost'), /Storage full/);
  assert.deepEqual(store.read(), before);
  assert.deepEqual(await backend.snapshot(), bytes);
});

test('restoration invalidates old adapters even with identical semester IDs', async () => {
  const store = await populated();
  const stale = store.stores(store.read().activeId);
  await store.restorePortableFiles(await store.exportPortableFiles());
  await assert.rejects(stale.timetable.save(timetable()), /restored/);
  await assert.rejects(stale.attendance.save(newAttendance()), /restored/);
  await assert.rejects(stale.saveSubjectSettings({}), /restored/);
});

test('preview rejects all persistent mutations, backups and restores without writing files', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => false;
  const store = createSemesterStorage({ platform: 'android', backend });
  await store.prepare({ allowUnconfigured: true });
  const before = store.read();
  const id = before.activeId;
  const scoped = store.stores(id);
  const operations = [
    () => store.create('Second'), () => store.rename(id, 'Renamed'), () => store.activate(id),
    () => store.remove(id), () => store.saveSettings({ theme: 'dark' }),
    () => scoped.timetable.save(timetable()), () => scoped.timetable.writeDraft({}),
    () => scoped.timetable.clear(), () => scoped.timetable.clearDraft(),
    () => scoped.attendance.save(newAttendance()), () => scoped.attendance.clear(),
    () => scoped.saveSubjectSettings({}), () => store.exportPortableFiles(),
    () => store.createBackup(), () => store.restorePortableFiles({}),
  ];
  for (const operation of operations) await assert.rejects(operation(), /select a storage folder/);
  assert.deepEqual(store.read(), before);
  assert.deepEqual(await backend.snapshot(), {});
});

test('selecting an existing folder replaces preview with all saved data and invalidates preview adapters', async () => {
  const original = await populated();
  const files = await original.exportPortableFiles();
  const backend = memoryBackend(files);
  backend.isConfigured = async () => false;
  backend.select = async () => ({});
  const store = createSemesterStorage({ platform: 'android', backend });
  await store.prepare({ allowUnconfigured: true });
  const stale = store.stores(store.read().activeId);
  await store.connect();
  assert.equal(store.configured, true);
  assert.deepEqual(store.read(), original.read());
  assert.deepEqual(await backend.snapshot(), files);
  await assert.rejects(stale.timetable.writeDraft({}), /restored or changed/);
});

test('failed folder selection preserves preview and permits a verified restore into the selected folder', async () => {
  const backend = memoryBackend({ 'manifest.json': '{broken' });
  backend.isConfigured = async () => false;
  backend.select = async () => ({});
  const store = createSemesterStorage({ platform: 'android', backend });
  await store.prepare({ allowUnconfigured: true });
  const before = store.read();
  await assert.rejects(store.connect(), /invalid JSON/);
  assert.deepEqual(store.read(), before);
  assert.equal(store.configured, false);
  assert.deepEqual(await backend.snapshot(), { 'manifest.json': '{broken' });
  await assert.rejects(store.prepare(), /invalid JSON/);
  assert.deepEqual(store.read(), before);
  const source = await populated();
  await store.restorePortableFiles(await source.exportPortableFiles());
  assert.equal(store.configured, true);
  assert.deepEqual(store.read().semesters, source.read().semesters);
});
