import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, memoryBackend, timetable } from './helpers/storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { copyDay } from '../src/scripts/timetable/model.js';
import { newAttendance, markClassAttendance, captureAttendanceHistory, getHistoricalClasses, computeSubjectStats } from '../src/scripts/attendance/model.js';

test('copy-day saves preserve elapsed absences through portable restart without a controller handoff', async () => {
  const now = new Date(2026, 11, 7, 10);
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend, now: () => now });
  await store.prepare();
  const id = store.read().activeId;
  const tracking = { startedOn: '2026-12-07', endedOn: '2026-12-07' };
  await store.setTracking(id, tracking);
  const scoped = store.stores(id);
  const before = timetable();
  before.days.Monday = [{ id: 'original', subjectId: 'subject-1', start: '09:00', end: '10:00' }];
  before.days.Tuesday = [
    { id: 'source', subjectId: 'subject-1', start: '09:00', end: '10:00' },
    { id: 'afternoon', subjectId: 'subject-1', start: '13:00', end: '14:00' },
  ];
  await scoped.timetable.save(before);
  await scoped.attendance.save(markClassAttendance(captureAttendanceHistory(before, null, now, tracking), '2026-12-07', 'original', 'absent', now));
  for (let repeat = 0; repeat < 3; repeat++) {
    const edited = (await scoped.timetable.read()).data;
    copyDay(edited, 'Tuesday', ['Monday']);
    edited.savedAt = now.toISOString();
    await scoped.timetable.save(edited);
    const saved = (await scoped.attendance.read()).data;
    assert.deepEqual(getHistoricalClasses(saved, '2026-12-07').map(item => item.entry.id), ['original']);
    assert.equal(computeSubjectStats(edited, saved, 'subject-1', now, tracking).percentage, 0);
  }
  const restarted = createSemesterStorage({ backend: memoryBackend(await backend.snapshot()) });
  await restarted.prepare();
  const saved = restarted.read().semesters[0];
  const tomorrow = new Date(2026, 11, 8, 8);
  const attendance = captureAttendanceHistory(saved.timetable, saved.attendance, tomorrow, tracking);
  assert.deepEqual(getHistoricalClasses(attendance, '2026-12-07').map(item => item.entry.id), ['original', saved.timetable.days.Monday[1].id]);
  assert.equal(attendance.records['2026-12-07'].original, 'absent');
  assert.equal(computeSubjectStats(saved.timetable, attendance, 'subject-1', tomorrow, tracking).total, 2);
});

test('a timetable save removes future pending classes before a next-day restart', async () => {
  const backend = memoryBackend();
  const morning = new Date(2026, 11, 7, 8);
  const store = createSemesterStorage({ backend, now: () => morning });
  await store.prepare();
  const id = store.read().activeId;
  const scoped = store.stores(id);
  const tracking = { startedOn: '2026-12-07', endedOn: null };
  await store.setTracking(id, tracking);
  const before = timetable();
  const removed = before.days.Monday[0].id;
  before.days.Monday.push({ id: 'kept', subjectId: 'subject-1', start: '11:00', end: '12:00' });
  await scoped.timetable.save(before);
  await scoped.attendance.save(captureAttendanceHistory(before, null, morning, tracking));
  assert.equal((await scoped.attendance.read()).data.historyPending['2026-12-07'].length, 2);
  const edited = structuredClone(before);
  edited.days.Monday = edited.days.Monday.filter(entry => entry.id !== removed);
  edited.savedAt = morning.toISOString();
  let commits = 0;
  const commit = backend.commit;
  backend.commit = async (...args) => { commits++; return commit(...args); };
  // Terminate immediately after this operation: no controller reconciliation runs.
  await scoped.timetable.save(edited);
  assert.equal(commits, 1);
  const restarted = createSemesterStorage({ backend: memoryBackend(await backend.snapshot()) });
  await restarted.prepare();
  const saved = restarted.read().semesters[0];
  const tuesday = new Date(2026, 11, 8, 8);
  const attendance = captureAttendanceHistory(saved.timetable, saved.attendance, tuesday, saved.tracking);
  assert.deepEqual(getHistoricalClasses(attendance, '2026-12-07').map(item => item.entry.id), ['kept']);
  assert.equal(computeSubjectStats(saved.timetable, attendance, 'subject-1', tuesday, tracking).total, 1);
});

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
  const restored = createSemesterStorage({ backend: memoryBackend(files) });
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
  await store.restorePortableFiles(await store.exportPortableFiles(), { confirmed: true });
  await assert.rejects(stale.timetable.save(timetable()), /restored/);
  await assert.rejects(stale.attendance.save(newAttendance()), /restored/);
  await assert.rejects(stale.saveSubjectSettings({}), /restored/);
});

test('preview rejects all persistent mutations, backups and restores without writing files', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => false;
  const store = createSemesterStorage({ backend });
  await store.prepare({ allowUnconfigured: true });
  const before = store.read();
  const id = before.activeId;
  const scoped = store.stores(id);
  const operations = [
    () => store.create('Second'), () => store.rename(id, 'Renamed'), () => store.activate(id),
    () => store.remove(id), () => store.saveSettings({ theme: 'dark' }),
    () => store.patchSettings({ treatUnverifiedAsPresent: false }),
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
  const store = createSemesterStorage({ backend });
  await store.prepare({ allowUnconfigured: true });
  const stale = store.stores(store.read().activeId);
  await store.connect();
  assert.equal(store.configured, true);
  assert.deepEqual(store.read(), original.read());
  assert.deepEqual(await backend.snapshot(), files);
  await assert.rejects(stale.timetable.writeDraft({}), /restored or changed/);
});

test('failed folder selection preserves preview without retaining the rejected target', async () => {
  const backend = memoryBackend({ 'manifest.json': '{broken' });
  backend.isConfigured = async () => false;
  backend.select = async () => ({});
  const store = createSemesterStorage({ backend });
  await store.prepare({ allowUnconfigured: true });
  const before = store.read();
  await assert.rejects(store.connect(), /invalid JSON/);
  assert.deepEqual(store.read(), before);
  assert.equal(store.configured, false);
  assert.deepEqual(await backend.snapshot(), { 'manifest.json': '{broken' });
  const source = await populated();
  await assert.rejects(store.restorePortableFiles(await source.exportPortableFiles(), { confirmed: true }), /select a storage folder/);
});

test('lifecycle dates survive switching, restart and copying the folder without changing attendance bytes', async () => {
  const backend = memoryBackend();
  let store = createSemesterStorage({ backend });
  await store.prepare();
  const first = store.read().activeId;
  await store.stores(first).timetable.save(timetable());
  await store.stores(first).attendance.save(markClassAttendance(newAttendance('2026-12-04'), '2026-12-04', 'class', 'verified'));
  const path = `semesters/${first}/attendance.json`;
  const attendanceBytes = (await backend.snapshot())[path];
  await store.setTracking(first, { startedOn: '2026-12-01', endedOn: null });
  await store.end(first, '2026-12-09');
  const second = await store.create('Next semester');
  const secondTracking = store.read().semesters[1].tracking;
  for (const id of [second, first, second, first]) await store.activate(id);
  assert.deepEqual(store.read().semesters.map(item => item.tracking), [
    { startedOn: '2026-12-01', endedOn: '2026-12-09' }, secondTracking,
  ]);
  assert.equal((await backend.snapshot())[path], attendanceBytes);
  const index = JSON.parse((await backend.snapshot())['semesters/index.json']);
  assert.equal(index.semesters[0].tracking.endedOn, '2026-12-09');
  // A fresh installation uses only the copied folder.
  store = createSemesterStorage({ backend: memoryBackend(await backend.snapshot()) });
  await store.prepare();
  assert.deepEqual((await store.stores(first).attendance.read()).tracking, index.semesters[0].tracking);
  await store.reopen(first);
  assert.deepEqual(store.read().semesters[0].tracking, { startedOn: '2026-12-01', endedOn: null });
  assert.equal((await store.exportPortableFiles())[path], attendanceBytes);
  const restarted = createSemesterStorage({ backend: memoryBackend(await store.exportPortableFiles()) });
  await restarted.prepare();
  assert.deepEqual(restarted.read(), store.read());
});

test('invalid lifecycle dates and failed lifecycle commits leave memory and authoritative files unchanged', async () => {
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend });
  await store.prepare();
  const id = store.read().activeId;
  await store.setTracking(id, { startedOn: '2026-12-02', endedOn: null });
  const before = store.read();
  const files = await backend.snapshot();
  for (const tracking of [{ startedOn: '2026-02-30', endedOn: null }, { startedOn: '2026-12-02', endedOn: '2026-12-01' }]) {
    await assert.rejects(store.setTracking(id, tracking));
    assert.deepEqual(store.read(), before);
    assert.deepEqual(await backend.snapshot(), files);
  }
  backend.commit = async () => { throw new Error('Storage full'); };
  for (const operation of [() => store.end(id, '2026-12-09'), () => store.setTracking(id, { startedOn: '2026-12-01', endedOn: null })]) {
    await assert.rejects(operation(), /Storage full/);
    assert.deepEqual(store.read(), before);
    assert.deepEqual(await backend.snapshot(), files);
  }
});
