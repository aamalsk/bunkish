import assert from 'node:assert/strict';
import { createAndroidStorage } from '../../src/scripts/storage/android-storage.js';
import { createSemesterStorage } from '../../src/scripts/storage/semester-storage.js';
import { createPortableFiles } from '../../src/scripts/storage/portable-storage.js';
import { memoryRepository, timetable } from './storage.js';
import { newAttendance } from '../../src/scripts/attendance/model.js';
import { createFileStorage } from '../../src/scripts/storage/file-storage.js';

// Interrupt a real production transaction after preparation and a domain write.
export async function interruptedFiles(initial) {
  const files = structuredClone(initial);
  const backend = createFileStorage({
    async read() { return structuredClone(files); },
    async apply({ checks = {}, writes = {}, removes = [] }) {
      for (const [path, value] of Object.entries(checks)) assert.equal(files[path] ?? null, value);
      if (Object.keys(writes).some(path => !path.startsWith('transactions/'))) {
        const path = Object.keys(writes).find(path => path !== 'manifest.json');
        files[path] = writes[path];
        throw new Error('Interrupted domain write');
      }
      Object.assign(files, writes);
      for (const path of removes) delete files[path];
    },
  });
  const store = createSemesterStorage({ backend });
  if (Object.keys(initial).length) {
    await store.prepare();
    await assert.rejects(store.rename(store.read().activeId, 'Interrupted rename'), { code: 'RECOVERY_REQUIRED' });
  } else await assert.rejects(store.prepare(), { code: 'RECOVERY_REQUIRED' });
  return files;
}

// SAF/bridge boundary double: only the durable folder reference survives restart.
// File transactions, checksums, queuing and epoch guards use production code.
export function device(folders) {
  const disk = { folders: structuredClone(folders), reference: 'A', next: 'B', writes: [], backups: [], hooks: {} };
  disk.session = () => {
    let active = { name: disk.reference, token: crypto.randomUUID() };
    let candidate;
    function target(connection) {
      if (connection === candidate?.token) return candidate;
      if (connection === active.token) return active;
      throw new Error('The storage connection changed');
    }
    const plugin = {
      async status() { return { configured: Boolean(disk.reference), connection: active.token, folder: active.name, folderLocation: disk.reference ? `Internal storage / Documents/${active.name}` : null }; },
      async selectFolder() {
        await disk.hooks.select?.();
        if (!disk.next) return { cancelled: true };
        candidate = { name: disk.next, token: crypto.randomUUID() };
        return { connection: candidate.token, folder: candidate.name, folderLocation: `Internal storage / Documents/${candidate.name}` };
      },
      async read({ connection }) {
        const { name } = target(connection);
        await disk.hooks.read?.(name);
        return { files: structuredClone(disk.folders[name]) };
      },
      async apply({ connection, checks = {}, writes = {}, removes = [], inventory = false }) {
        const { name } = target(connection);
        await disk.hooks.apply?.(name);
        const files = disk.folders[name];
        if (inventory && (Object.keys(files).some(path => !Object.hasOwn(checks, path))
          || Object.entries(checks).some(([path, text]) => (files[path] ?? null) !== text))) {
          throw Object.assign(new Error('Storage files changed outside Bunkish.'), { code: 'RECOVERY_CONFLICT' });
        }
        for (const [path, text] of Object.entries(checks)) assert.equal(files[path] ?? null, text);
        Object.assign(files, writes);
        for (const path of removes) delete files[path];
        disk.writes.push(name);
      },
      async acceptFolder({ connection, files }) {
        const selected = target(connection);
        assert.equal(selected, candidate);
        await disk.hooks.beforeAccept?.(selected.name);
        assert.deepEqual(files, disk.folders[selected.name], 'target changed during validation');
        disk.reference = selected.name;
        active = selected;
        candidate = null;
        await disk.hooks.afterAccept?.();
      },
      async discardFolder({ connection }) { if (candidate?.token === connection) candidate = null; },
      async createBackup({ connection, files }) {
        const { name } = target(connection);
        await disk.hooks.backup?.(name);
        disk.backups.push({ name, files: structuredClone(files) });
        return disk.backupResult ?? { verified: true };
      },
    };
    return { plugin, store: createSemesterStorage({ backend: createAndroidStorage(plugin) }) };
  };
  return disk;
}

export async function fixture() {
  const original = await memoryRepository();
  const id = original.read().activeId;
  await original.stores(id).timetable.save(timetable('Original'));
  await original.stores(id).attendance.save(newAttendance('2026-12-01'));
  await original.stores(id).saveSubjectSettings({ 'subject-1': { color: 'blue' } });
  await original.saveSettings({ theme: 'dark' });
  const other = original.read();
  // Deliberately reuse semester IDs to exercise connection identity guards.
  other.datasetId = crypto.randomUUID();
  other.revision = crypto.randomUUID();
  other.semesters[0].name = 'Other semester';
  other.semesters[0].timetable = timetable('Other');
  other.semesters[0].attendance = newAttendance('2026-12-03');
  other.semesters[0].subjectSettings = { 'subject-1': { color: 'red' } };
  other.semesters[0].draft = { data: timetable('Other draft'), stage: 'schedule', day: 'Tuesday', initializedSchedule: true, baseSavedAt: other.semesters[0].timetable.savedAt };
  other.settings = { theme: 'light' };
  const disk = device({ A: await original.exportPortableFiles(), B: await createPortableFiles(other) });
  const session = disk.session();
  await session.store.prepare();
  return { disk, ...session };
}

