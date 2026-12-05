import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimetableStorage } from '../src/scripts/storage/timetable-storage.js';
import {
  DAYS, newTimetable, newId, validateTimetable, defaultClasses,
  copyDay, removeSubject, clone,
} from '../src/scripts/timetable/model.js';

test('setup, subject editing, scheduling, copying, saving, restarting, and later editing preserve data', async () => {
  let nativeFile = null;
  let permission = false;
  let full = false;
  const draftCache = new Map();
  const local = {
    getItem: key => draftCache.get(key) ?? null,
    setItem: (key, value) => { if (full && key === 'bunkish.timetable.local.v2') throw new Error('Storage full'); draftCache.set(key, value); },
    removeItem: key => draftCache.delete(key),
  };
  const plugin = {
    requestDirectory: async () => {
      permission = true;
      return { connected: true, json: nativeFile };
    },
    read: async () => ({ connected: permission, json: permission ? nativeFile : null }),
    write: async ({ json }) => {
      if (!permission) throw Object.assign(new Error('Folder access revoked'), { code: 'ACCESS_REVOKED' });
      nativeFile = json;
    },
  };
  const storage = createTimetableStorage({ platform: 'android', local, plugin });
  assert.equal((await storage.read()).connected, false);
  await storage.connect();

  const data = newTimetable();
  data.subjects = [
    { id: 'subject-1', name: 'Data Structures', icon: 'code' },
    { id: 'subject-2', name: 'Database Systems', icon: 'database' },
    { id: 'subject-3', name: 'Professional Communication', icon: 'calendar-check' },
    { id: 'subject-4', name: 'Discrete Mathematics', icon: 'sigma' },
    { id: 'subject-5', name: 'Computer Networks', icon: 'chart' },
    { id: 'subject-6', name: 'Operating Systems', icon: 'sliders' },
    { id: newId(), name: 'Economics', icon: 'chart' },
  ];
  DAYS.forEach(day => { data.days[day] = defaultClasses(data.subjects); });
  removeSubject(data, data.subjects[5].id);
  data.days.Monday[0].start = '08:00';
  copyDay(data, 'Monday', ['Tuesday']);
  data.days.Saturday = [];
  data.savedAt = '2026-11-30T12:00:00.000Z';
  validateTimetable(data);
  await storage.save(data);

  const restarted = createTimetableStorage({ platform: 'android', local, plugin });
  const restored = (await restarted.read()).data;
  assert.deepEqual(restored, data);
  assert.equal(restored.days.Tuesday[0].start, '08:00');
  assert.equal(restored.days.Saturday.length, 0);
  assert.ok(restored.subjects.some(subject => subject.name === 'Professional Communication'));

  const edit = clone(restored);
  edit.subjects[0].name = 'Advanced Data Structures';
  edit.savedAt = '2026-11-30T13:00:00.000Z';
  permission = false;
  full = true;
  await assert.rejects(restarted.save(edit), /Storage full/);
  assert.deepEqual((await restarted.read()).data, data, 'A failed save leaves authoritative data unchanged');
  assert.equal(nativeFile, null, 'Legacy files remain untouched');
  restarted.writeDraft({ data: edit, stage: 'review', day: 'Monday', baseSavedAt: restored.savedAt });
  const afterDeniedRestart = createTimetableStorage({ platform: 'android', local, plugin });
  assert.deepEqual(afterDeniedRestart.readDraft().data, edit);
  full = false;
  await afterDeniedRestart.connect();
  await afterDeniedRestart.save(edit);
  afterDeniedRestart.clearDraft();
  assert.deepEqual((await afterDeniedRestart.read()).data, edit);
  assert.equal(afterDeniedRestart.readDraft(), null);
});
