import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimetableStorage } from '../src/scripts/storage/timetable-storage.js';
import { newTimetable, defaultClasses } from '../src/scripts/timetable/model.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
    values,
  };
}
function sample() {
  const data = newTimetable();
  data.subjects = [
    { id: 'subject-1', name: 'Data Structures', icon: 'code' },
    { id: 'subject-2', name: 'Database Systems', icon: 'database' },
  ];
  data.days.Monday = defaultClasses(data.subjects);
  data.savedAt = new Date().toISOString();
  return data;
}

test('Android saves and reads through the native plugin across app instances', async () => {
  let file = null;
  const local = memoryStorage();
  const plugin = {
    read: async () => ({ connected: true, json: file }),
    requestDirectory: async () => ({ connected: true, json: file }),
    write: async ({ json }) => { file = json; },
  };
  const first = createTimetableStorage({ platform: 'android', plugin, local });
  const data = sample();
  await first.save(data);
  assert.equal(local.values.size, 0, 'Android saved data must not silently fall back to browser storage');
  const restarted = createTimetableStorage({ platform: 'android', plugin, local });
  assert.deepEqual((await restarted.read()).data, data);
});

test('denied or revoked Android access does not overwrite existing data or fall back', async () => {
  const local = memoryStorage();
  let writes = 0;
  const plugin = {
    read: async () => ({ connected: false }),
    requestDirectory: async () => { throw Object.assign(new Error('Folder access was not granted.'), { code: 'ACCESS_DENIED' }); },
    write: async () => { writes++; throw Object.assign(new Error('Access revoked.'), { code: 'ACCESS_REVOKED' }); },
  };
  const storage = createTimetableStorage({ platform: 'android', plugin, local });
  assert.equal((await storage.read()).connected, false);
  await assert.rejects(storage.connect(), { code: 'ACCESS_DENIED' });
  await assert.rejects(storage.save(sample()), { code: 'ACCESS_REVOKED' });
  assert.equal(writes, 1);
  assert.equal(local.values.size, 0);
});

test('browser preview saves independently and recovers an unfinished draft after restart', async () => {
  const local = memoryStorage();
  const storage = createTimetableStorage({ platform: 'web', local });
  const data = sample();
  await storage.save(data);
  const draft = { data, stage: 'schedule', day: 'Tuesday', baseSavedAt: data.savedAt };
  storage.writeDraft(draft);
  const restarted = createTimetableStorage({ platform: 'web', local });
  assert.deepEqual((await restarted.read()).data, data);
  assert.deepEqual(restarted.readDraft(), draft);
  restarted.clearDraft();
  assert.equal(restarted.readDraft(), null);
  assert.deepEqual((await restarted.read()).data, data);
});

test('invalid or unsupported files cannot become saved timetables', async () => {
  const local = memoryStorage();
  const plugin = { read: async () => ({ connected: true, json: '{broken' }) };
  const storage = createTimetableStorage({ platform: 'android', plugin, local });
  await assert.rejects(storage.read(), SyntaxError);
  const noClasses = sample();
  noClasses.days.Monday = [];
  await assert.rejects(storage.save(noClasses), /at least one class/);
});
