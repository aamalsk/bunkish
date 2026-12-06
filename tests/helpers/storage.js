import { createSemesterStorage } from '../../src/scripts/storage/semester-storage.js';
import { validateAttendance } from '../../src/scripts/attendance/model.js';
import { validateTimetable } from '../../src/scripts/timetable/model.js';
import { newTimetable, defaultClasses } from '../../src/scripts/timetable/model.js';

export function memoryBackend(initial = {}) {
  let files = structuredClone(initial);
  return {
    async load() { return structuredClone(files); },
    async snapshot() { return structuredClone(files); },
    async commit(next) { files = structuredClone(next); return {}; },
    // Simulate a durable, read-back-verified external backup destination.
    async backup() { return { verified: true }; },
  };
}
export async function memoryRepository(initial = {}) {
  const repository = createSemesterStorage({ platform: 'web', backend: memoryBackend(initial) });
  await repository.prepare();
  return repository;
}
export function memoryAttendance() {
  let value = null;
  return {
    async read() { return { connected: true, data: structuredClone(value) }; },
    async save(next) { value = validateAttendance(structuredClone(next)); },
    async clear() { value = null; },
  };
}
export function memoryTimetable() {
  let value = null;
  let draft = null;
  return {
    native: false,
    async read() { return { connected: true, data: structuredClone(value) }; },
    async save(next) { value = validateTimetable(structuredClone(next)); draft = null; },
    async clear() { value = null; },
    readDraft() { return structuredClone(draft); },
    async writeDraft(next) { draft = structuredClone(next); },
    async clearDraft() { draft = null; },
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
