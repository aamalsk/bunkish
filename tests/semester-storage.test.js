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
