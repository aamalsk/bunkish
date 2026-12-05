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

// A read-only backup source for startup restoration tests.
export function backupSource(files) {
  return { async select() { return { files: { ...files } }; } };
}
