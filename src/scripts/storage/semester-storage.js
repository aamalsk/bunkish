import { Capacitor } from '@capacitor/core';
import { newId } from '../timetable/model.js';
import { createTimetableStorage, createLegacyTimetableReader } from './timetable-storage.js';
import { createAttendanceStorage } from './attendance-storage.js';
import { createPortableFiles, parsePortableFiles } from './portable-storage.js';
import { validateDatabase, SAVED_KEY, PORTABLE_KEY, isObject } from './validation.js';

const KEY = 'bunkish.semesters.v1';
const LEGACY_KEYS = [SAVED_KEY, 'bunkish.timetable.draft.v1', 'bunkish.attendance.v1'];

function validateName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 80) throw new Error('Use a semester name between 1 and 80 characters.');
  return name;
}
function newSemester(name, legacy = false) {
  return { id: newId(), name: validateName(name), legacy, values: {}, subjectSettings: {} };
}

// One atomic Web Storage record is authoritative. Imports only replace it after validation.
export function createSemesterStorage({ local = globalThis.localStorage,
  platform = Capacitor.getPlatform(), plugin, onChange = () => {}, recoveryOnly = false } = {}) {
  const migrations = new Map();
  function read() {
    const data = validateDatabase(JSON.parse(local.getItem(KEY)), { contents: false });
    if (data.storageVersion !== 2 || typeof data.epoch !== 'string' || !Array.isArray(data.nativePending)
      || data.nativePending.some(id => !data.semesters.some(item => item.id === id))) throw new Error('Invalid local database version.');
    return data;
  }
  function notify(data) {
    // Notification failures must never turn a committed transaction into a failed save.
    try { onChange(data); } catch (error) { console.error('Storage notification failed', error); }
  }
  function write(data, { expected = local.getItem(KEY), notifyChange = true } = {}) {
    validateDatabase(data, { contents: false });
    data.revision = newId();
    const json = JSON.stringify(data);
    validateDatabase(JSON.parse(json), { contents: false });
    if (local.getItem(KEY) !== expected) throw new Error('Data changed during this operation. Try again.');
    // setItem is the sole commit point. No fallible work follows it.
    local.setItem(KEY, json);
    if (notifyChange) notify(data);
  }
  function find(data, id) {
    const semester = data.semesters.find(item => item.id === id);
    if (!semester) throw new Error('This semester no longer exists.');
    return semester;
  }
  function initialize() {
    const raw = local.getItem(KEY);
    let data;
    let existingNativeSource = Boolean(raw);
    if (raw) {
      data = validateDatabase(JSON.parse(raw), { contents: false });
      if (data.storageVersion === 2) { read(); return; }
      if (data.storageVersion !== undefined) throw new Error('Unsupported local database version.');
    } else {
      const semester = newSemester('Semester 1', true);
      for (const key of LEGACY_KEYS) {
        const value = local.getItem(key);
        if (value !== null) semester.values[key] = value;
      }
      data = { schemaVersion: 1, activeId: semester.id, semesters: [semester] };
      existingNativeSource = Object.keys(semester.values).length > 0;
    }
    data.storageVersion = 2;
    data.epoch = newId();
    data.datasetId = newId();
    data.nativePending = platform === 'android' ? data.semesters.map(item => item.id) : [];
    data.nativeRequired = existingNativeSource ? [...data.nativePending] : [];
    write(data, { expected: raw, notifyChange: false });
    // Sources are retained: an interrupted migration can always be retried.
  }
  if (!recoveryOnly) initialize();

  function migrate(id, select = false) {
    if (!read().nativePending.includes(id)) return Promise.resolve({ connected: true });
    if (migrations.has(id)) return migrations.get(id);
    const task = (async () => {
      const sourceEpoch = read().epoch;
      const source = find(read(), id);
      const reader = createLegacyTimetableReader({ semesterId: source.legacy ? null : id, plugin });
      const result = await (select ? reader.connect() : reader.read());
      if (!result.connected && (result.needsAccess !== false || select || read().nativeRequired?.includes(id))) return { connected: false, needsAccess: true };
      const data = read();
      // A restore/deletion while the native read was in flight must not import into the replacement.
      if (data.epoch !== sourceEpoch || !data.nativePending.includes(id)) return { connected: true };
      const semester = find(data, id);
      if (result.data) semester.values[SAVED_KEY] = JSON.stringify(result.data);
      else if (semester.values[SAVED_KEY] === undefined && semester.values[PORTABLE_KEY] !== undefined) {
        semester.values[SAVED_KEY] = semester.values[PORTABLE_KEY];
      }
      // If no native file exists, a valid old local timetable is the only source.
      delete semester.values[PORTABLE_KEY];
      validateDatabase({ ...data, semesters: [semester], activeId: id });
      data.nativePending = data.nativePending.filter(item => item !== id);
      data.nativeRequired = (data.nativeRequired || []).filter(item => item !== id);
      write(data);
      return { connected: true, recovered: result.recovered };
    })();
    migrations.set(id, task);
    task.finally(() => migrations.delete(id)).catch(() => {});
    return task;
  }
  async function prepare() {
    for (const id of read().nativePending) {
      if (!(await migrate(id)).connected) throw new Error('Reconnect the old timetable folder to finish migration.');
    }
  }
  function scopedLocal(id) {
    const epoch = read().epoch;
    function current() {
      const data = read();
      if (data.epoch !== epoch) throw new Error('The database was restored. Reload this view before saving.');
      find(data, id);
      return data;
    }
    return {
      current,
      getItem(key) { return find(current(), id).values[key] ?? null; },
      setItem(key, value) {
        const data = current();
        find(data, id).values[key] = value;
        write(data);
      },
      saveTimetable(json) {
        const data = current();
        const values = find(data, id).values;
        values[SAVED_KEY] = json;
        delete values[PORTABLE_KEY];
        delete values['bunkish.timetable.draft.v1'];
        write(data);
      },
      removeItem(key) {
        const data = current();
        if (find(data, id).values[key] === undefined) return;
        delete find(data, id).values[key];
        write(data);
      },
    };
  }
  function stores(id) {
    find(read(), id);
    const scoped = scopedLocal(id);
    return {
      timetable: createTimetableStorage({ local: scoped, platform: 'web', migration: {
        pending: () => read().nativePending.includes(id), run: select => migrate(id, select),
      } }),
      attendance: createAttendanceStorage({ local: scoped }),
      readSubjectSettings() { return structuredClone(find(scoped.current(), id).subjectSettings); },
      saveSubjectSettings(settings) {
        if (!isObject(settings)) throw new Error('Invalid subject settings.');
        const data = scoped.current();
        find(data, id).subjectSettings = structuredClone(settings);
        write(data);
      },
    };
  }
  function replacement(imported, expected) {
    if (local.getItem(KEY) !== expected) throw new Error('Data changed while confirmation was open. Cancel and select the backup again.');
    validateDatabase(imported);
    const data = structuredClone(imported);
    for (const semester of data.semesters) {
      if (semester.values[PORTABLE_KEY] !== undefined) semester.values[SAVED_KEY] = semester.values[PORTABLE_KEY];
      delete semester.values[PORTABLE_KEY];
    }
    data.storageVersion = 2;
    data.epoch = newId();
    data.datasetId ??= newId();
    data.nativePending = [];
    data.nativeRequired = [];
    write(data, { expected });
    return data;
  }
  function prepareRestoreFiles(files) {
    const expected = local.getItem(KEY);
    const imported = parsePortableFiles(files);
    // The validated data stays private; confirmation commits these exact bytes only.
    return {
      semesters: imported.semesters.length,
      restore: () => replacement(imported, expected),
    };
  }
  return {
    read, stores, prepare,
    async exportPortableFiles() {
      await prepare();
      return createPortableFiles(read());
    },
    prepareRestoreFiles,
    async restorePortableFiles(files) {
      return prepareRestoreFiles(files).restore();
    },
    create(name) {
      const semester = newSemester(name);
      const data = read();
      data.semesters.push(semester);
      write(data);
      return semester.id;
    },
    rename(id, name) {
      const data = read();
      find(data, id).name = validateName(name);
      write(data);
    },
    activate(id) {
      const data = read();
      find(data, id);
      data.activeId = id;
      write(data);
    },
    async remove(id) {
      if (!(await migrate(id)).connected) throw new Error('Reconnect the old timetable folder before deleting this semester.');
      const data = read();
      find(data, id);
      data.semesters = data.semesters.filter(item => item.id !== id);
      if (!data.semesters.length) data.semesters.push(newSemester('Semester 1'));
      if (data.activeId === id) data.activeId = data.semesters[0].id;
      write(data);
      // Legacy native files are retained and never written or deleted.
    },
  };
}
