import assert from 'node:assert/strict';
import test from 'node:test';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { newTimetable, defaultClasses } from '../src/scripts/timetable/model.js';
import { computeSubjectStats, markClassAttendance, newAttendance } from '../src/scripts/attendance/model.js';

function memoryStorage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
function timetable(name = 'Economics') {
  const data = newTimetable();
  data.subjects = [{ id: 'subject-1', name, icon: 'chart' }];
  data.days.Monday = defaultClasses(data.subjects);
  data.savedAt = '2026-12-04T10:00:00.000Z';
  return data;
}
function attendance() {
  return markClassAttendance(newAttendance('2026-12-04'), '2026-12-04', 'class-1', 'cancelled');
}

test('migration preserves timetable, attendance (including cancelled), and unfinished draft exactly once', async () => {
  const local = memoryStorage();
  const saved = timetable();
  const records = attendance();
  const draft = { data: saved, stage: 'schedule', day: 'Monday', baseSavedAt: saved.savedAt };
  local.setItem('bunkish.timetable.saved.v1', JSON.stringify(saved));
  local.setItem('bunkish.attendance.v1', JSON.stringify(records));
  local.setItem('bunkish.timetable.draft.v1', JSON.stringify(draft));
  const semesters = createSemesterStorage({ local, platform: 'web' });
  const id = semesters.read().activeId;
  const stores = semesters.stores(id);
  assert.equal(semesters.read().semesters[0].name, 'Semester 1');
  assert.deepEqual((await stores.timetable.read()).data, saved);
  assert.deepEqual((await stores.attendance.read()).data, records);
  assert.deepEqual(stores.timetable.readDraft(), draft);
  assert.equal(local.getItem('bunkish.attendance.v1'), null);
  const restarted = createSemesterStorage({ local, platform: 'web' });
  assert.equal(restarted.read().activeId, id);
  assert.equal(restarted.read().semesters.length, 1);
});

test('failed migration leaves original data intact and can be retried', () => {
  const local = memoryStorage();
  const records = JSON.stringify(attendance());
  local.setItem('bunkish.attendance.v1', records);
  const failing = { ...local, setItem() { throw new Error('Storage full'); } };
  assert.throws(() => createSemesterStorage({ local: failing }), /Storage full/);
  assert.equal(local.getItem('bunkish.attendance.v1'), records);
  assert.equal(createSemesterStorage({ local, platform: 'web' }).read().semesters.length, 1);
});

test('switching and renaming isolate timetable, drafts, attendance, and subject settings by stable ID', async () => {
  const local = memoryStorage();
  const semesters = createSemesterStorage({ local, platform: 'web' });
  const first = semesters.read().activeId;
  const firstStores = semesters.stores(first);
  await firstStores.timetable.save(timetable());
  const firstRecords = attendance();
  await firstStores.attendance.save(firstRecords);
  firstStores.timetable.writeDraft({ data: timetable(), stage: 'review' });
  firstStores.saveSubjectSettings({ 'subject-1': { minimumPercent: 80 } });
  const before = JSON.stringify(semesters.read().semesters[0]);
  const second = semesters.create('Second year / New term');
  semesters.activate(second);
  const secondStores = semesters.stores(second);
  assert.equal((await secondStores.timetable.read()).data, null);
  assert.equal((await secondStores.attendance.read()).data, null);
  assert.equal(secondStores.timetable.readDraft(), null);
  assert.deepEqual(secondStores.readSubjectSettings(), {});
  await secondStores.timetable.save(timetable('Physics'));
  await secondStores.attendance.save(newAttendance('2026-12-05'));
  secondStores.saveSubjectSettings({ 'subject-1': { minimumPercent: 90 } });
  assert.equal(JSON.stringify(semesters.read().semesters[0]), before);
  semesters.rename(second, 'Custom semester');
  const restarted = createSemesterStorage({ local, platform: 'web' });
  assert.equal(restarted.read().activeId, second);
  assert.equal((await restarted.stores(second).timetable.read()).data.subjects[0].name, 'Physics');
  semesters.activate(first);
  assert.deepEqual(firstStores.readSubjectSettings(), { 'subject-1': { minimumPercent: 80 } });
  assert.deepEqual((await firstStores.attendance.read()).data, firstRecords);
  assert.equal(firstStores.timetable.readDraft().stage, 'review');
});

test('deletion removes only the selected semester, chooses a valid active semester, and never resurrects legacy data', async () => {
  const local = memoryStorage();
  local.setItem('bunkish.attendance.v1', JSON.stringify(attendance()));
  const semesters = createSemesterStorage({ local, platform: 'web' });
  const first = semesters.read().activeId;
  const second = semesters.create('Keep me');
  await semesters.stores(second).timetable.save(timetable('Physics'));
  await semesters.remove(first);
  assert.equal(semesters.read().activeId, second);
  assert.equal(semesters.read().semesters.length, 1);
  assert.throws(() => semesters.stores(first), /no longer exists/);
  assert.equal((await semesters.stores(second).timetable.read()).data.subjects[0].name, 'Physics');
  await semesters.remove(second);
  const restarted = createSemesterStorage({ local, platform: 'web' });
  assert.equal(restarted.read().semesters.length, 1);
  assert.notEqual(restarted.read().activeId, first);
  assert.equal((await restarted.stores(restarted.read().activeId).attendance.read()).data, null);
});

test('Android adapters pass immutable semester IDs, retain legacy file access, and preserve metadata on failed deletion', async () => {
  const local = memoryStorage();
  const files = new Map();
  let failDelete = false;
  const plugin = {
    async capabilities() { return { semesters: true }; },
    async read({ semesterId }) { return { connected: true, json: files.get(semesterId) ?? null }; },
    async requestDirectory(args) { return this.read(args); },
    async write({ semesterId, json }) { files.set(semesterId, json); },
    async remove({ semesterId }) {
      if (failDelete) throw new Error('Reconnect storage folder');
      files.delete(semesterId);
    },
  };
  files.set(null, JSON.stringify(timetable()));
  const semesters = createSemesterStorage({ local, platform: 'android', plugin });
  const first = semesters.read().activeId;
  const second = semesters.create('Another semester');
  assert.equal((await semesters.stores(first).timetable.read()).data.subjects[0].name, 'Economics');
  assert.equal((await semesters.stores(second).timetable.connect()).data, null);
  await semesters.stores(second).timetable.save(timetable('Physics'));
  semesters.rename(second, 'Renamed');
  assert.equal(files.size, 2);
  assert.equal(JSON.parse(files.get(second)).subjects[0].name, 'Physics');
  const before = JSON.stringify(semesters.read());
  failDelete = true;
  await assert.rejects(semesters.remove(second), /Reconnect/);
  assert.equal(JSON.stringify(semesters.read()), before);
  failDelete = false;
  await semesters.remove(second);
  assert.equal(files.size, 1);
  assert.ok(files.has(null));
});

test('corrupt semester metadata and invalid names never replace existing data', () => {
  const local = memoryStorage();
  const semesters = createSemesterStorage({ local, platform: 'web' });
  assert.throws(() => semesters.create('   '), /semester name/);
  assert.throws(() => semesters.rename(semesters.read().activeId, 'x'.repeat(81)), /semester name/);
  local.setItem('bunkish.semesters.v1', '{broken');
  assert.throws(() => createSemesterStorage({ local }), SyntaxError);
  assert.equal(local.getItem('bunkish.semesters.v1'), '{broken');
});


test('portable restoration replaces all data and keeps a recovery copy', async () => {
  const local = memoryStorage();
  const semesters = createSemesterStorage({ local, platform: 'web' });
  const first = semesters.read().activeId;
  await semesters.stores(first).timetable.save(timetable('Economics'));
  const files = await semesters.exportPortableFiles();
  const restored = createSemesterStorage({ local, platform: 'web' });
  const second = restored.create('Second term');
  await restored.stores(second).timetable.save(timetable('Physics'));
  const before = JSON.stringify(restored.read());
  await restored.restorePortableFiles(files);
  assert.equal(restored.read().activeId, first);
  assert.equal(restored.read().semesters.length, 1);
  assert.equal((await restored.stores(first).timetable.read()).data.subjects[0].name, 'Economics');
  assert.notEqual(before, JSON.stringify(restored.read()));
  assert.ok(local.getItem('bunkish.recovery.v1'));
});

test('statistics remain independent even when two semesters use identical subject and class IDs', async () => {
  const semesters = createSemesterStorage({ local: memoryStorage(), platform: 'web' });
  const first = semesters.read().activeId;
  const second = semesters.create('Second');
  const schedule = timetable();
  schedule.days.Monday = [];
  schedule.days.Friday = [{ id: 'class-1', subjectId: 'subject-1', start: '09:00', end: '10:00' }];
  const now = new Date(2026, 11, 4, 10, 30);
  for (const [id, status] of [[first, 'absent'], [second, 'verified']]) {
    const stores = semesters.stores(id);
    await stores.timetable.save(schedule);
    await stores.attendance.save(markClassAttendance(newAttendance('2026-12-04'), '2026-12-04', 'class-1', status, now));
  }
  for (const [id, expected] of [[first, 0], [second, 100]]) {
    const stores = semesters.stores(id);
    const stats = computeSubjectStats((await stores.timetable.read()).data, (await stores.attendance.read()).data, 'subject-1', now);
    assert.equal(stats.percentage, expected);
  }
});


test('an older Android bridge cannot silently overwrite the legacy timetable for a new semester', async () => {
  let writes = 0;
  const plugin = {
    async read() { return { connected: true, json: JSON.stringify(timetable()) }; },
    async write() { writes++; },
  };
  const semesters = createSemesterStorage({ local: memoryStorage(), platform: 'android', plugin });
  const second = semesters.create('New semester');
  const storage = semesters.stores(second).timetable;
  await assert.rejects(storage.read(), /Rebuild and install/);
  await assert.rejects(storage.connect(), /Rebuild and install/);
  await assert.rejects(storage.save(timetable('Physics')), /Rebuild and install/);
  await assert.rejects(storage.clear(), /Rebuild and install/);
  assert.equal(writes, 0);
});
