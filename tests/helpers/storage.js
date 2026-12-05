import { newTimetable, defaultClasses } from '../../src/scripts/timetable/model.js';

export function memoryStorage() {
  const values = new Map();
  let fault = null;
  return {
    values,
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem(key) { if (fault?.('get', key)) throw new Error('Simulated read failure'); return values.get(key) ?? null; },
    setItem(key, value) { if (fault?.('set', key)) throw new Error('Simulated storage full'); values.set(key, value); },
    removeItem(key) { if (fault?.('remove', key)) throw new Error('Simulated removal failure'); values.delete(key); },
    failWhen(predicate) { fault = predicate; },
  };
}
export function timetable(name = 'Economics') {
  const data = newTimetable();
  data.subjects = [{ id: 'subject-1', name, icon: 'chart' }];
  data.days.Monday = defaultClasses(data.subjects);
  data.savedAt = '2026-12-04T10:00:00.000Z';
  return data;
}

// A transport double that can stop at either durable file boundary.
export function folderStorage(initial = {}) {
  const files = { ...initial };
  let failAfter = -1;
  let revoked = false;
  let writes = 0;
  return {
    files,
    get writes() { return writes; },
    failAfter(count) { failAfter = count; },
    revoke(value = true) { revoked = value; },
    async select() { return this.read(); },
    async read() {
      if (revoked) throw new Error('ACCESS_REVOKED: reconnect portable folder');
      return { connected: true, location: 'test-folder', files: { ...files } };
    },
    async write(next) {
      if (revoked) throw new Error('ACCESS_REVOKED: reconnect portable folder');
      for (const [path, content] of Object.entries(next)) {
        if (failAfter === 0) throw new Error('Simulated interrupted write');
        if (Object.hasOwn(files, path)) throw new Error('Existing generation');
        files[path] = content;
        writes++;
        if (failAfter > 0) failAfter--;
      }
    },
  };
}
