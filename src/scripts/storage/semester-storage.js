import { Capacitor } from '@capacitor/core';
import { newId } from '../timetable/model.js';
import { createTimetableStorage, createLegacyTimetableReader } from './timetable-storage.js';
import { createAttendanceStorage } from './attendance-storage.js';
import { createPortableFiles, parsePortableFiles } from './portable-storage.js';
import { validateDatabase, SAVED_KEY, PORTABLE_KEY, isObject, ID_PATTERN } from './validation.js';

const KEY = 'bunkish.semesters.v1';
const RECOVERY_PREFIX = 'bunkish.recovery.v2.';
const LEGACY_KEYS = [SAVED_KEY, 'bunkish.timetable.draft.v1', 'bunkish.attendance.v1'];

function validateName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 80) throw new Error('Use a semester name between 1 and 80 characters.');
  return name;
}
function newSemester(name, legacy = false) {
  return { id: newId(), name: validateName(name), legacy, values: {}, subjectSettings: {} };
}

// One atomic Web Storage record is authoritative. SAF is a versioned backup/import source.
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
  function protect(data, reason) {
    const id = newId();
    const record = JSON.stringify({ id, reason, createdAt: new Date().toISOString(), data });
    if (local.getItem(RECOVERY_PREFIX + id) !== null) throw new Error('Recovery copy already exists.');
    local.setItem(RECOVERY_PREFIX + id, record);
    if (local.getItem(RECOVERY_PREFIX + id) !== record) throw new Error('The recovery copy could not be verified. Existing data was preserved.');
    return id;
  }
  function recoveryRecord(key) {
    const record = JSON.parse(local.getItem(key));
    if (!record || !ID_PATTERN.test(record.id) || key !== RECOVERY_PREFIX + record.id
      || typeof record.reason !== 'string' || typeof record.createdAt !== 'string'
      || !Number.isFinite(Date.parse(record.createdAt))) throw new Error('Invalid recovery copy.');
    validateDatabase(record.data, { contents: false });
    return record;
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
      protect(data, 'Before storage migration');
    } else {
      const semester = newSemester('Semester 1', true);
      for (const key of LEGACY_KEYS) {
        const value = local.getItem(key);
        if (value !== null) semester.values[key] = value;
      }
      data = { schemaVersion: 1, activeId: semester.id, semesters: [semester] };
      existingNativeSource = Object.keys(semester.values).length > 0;
      if (existingNativeSource) protect(data, 'Before legacy migration');
    }
    const oldRecovery = local.getItem('bunkish.recovery.v1');
    if (oldRecovery) {
      let recovered;
      try { recovered = validateDatabase(JSON.parse(oldRecovery), { contents: false }); }
      catch { /* Preserve an unreadable old recovery verbatim. */ }
      if (recovered) protect(recovered, 'Legacy restore recovery');
    }
    data.storageVersion = 2;
    data.epoch = newId();
    data.datasetId = newId();
    data.nativePending = platform === 'android' ? data.semesters.map(item => item.id) : [];
    data.nativeRequired = existingNativeSource ? [...data.nativePending] : [];
    write(data, { expected: raw, notifyChange: false });
    // Sources are retained: an interrupted migration can always be retried or rolled back.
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
      protect(data, 'Before native timetable migration');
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
      if (!(await migrate(id)).connected) throw new Error('Reconnect the old timetable folder to finish migration. Backups are paused.');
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
  function protectCurrent(reason) {
    const raw = local.getItem(KEY);
    let current;
    try { current = validateDatabase(JSON.parse(raw), { contents: false }); }
    catch { /* Preserve unreadable bytes separately; never initialize over them. */ }
    if (current) return protect(current, reason);
    const key = 'bunkish.damaged.v2.' + newId();
    const copy = JSON.stringify({ reason, raw, createdAt: new Date().toISOString() });
    if (local.getItem(key) !== null) throw new Error('Damaged database copy already exists.');
    local.setItem(key, copy);
    if (local.getItem(key) !== copy) throw new Error('Could not preserve the damaged database. Restore was cancelled.');
  }
  function replacement(imported, reason) {
    const expected = local.getItem(KEY);
    validateDatabase(imported);
    protectCurrent(reason);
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
  return {
    read, stores, prepare,
    portableState() {
      const raw = local.getItem('bunkish.portable.state.v2');
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    setPortableState(state) { local.setItem('bunkish.portable.state.v2', JSON.stringify(state)); },
    async exportPortableFiles() {
      await prepare();
      return createPortableFiles(read());
    },
    async restorePortableFiles(files) {
      const imported = parsePortableFiles(files);
      // Pending migration markers and untouched native sources remain in the recovery copy.
      // Restoring a complete portable snapshot never requires old SAF permissions.
      return replacement(imported, 'Before portable restore');
    },
    listRecovery() {
      const records = [];
      for (let index = 0; index < local.length; index++) {
        const key = local.key(index);
        if (!key?.startsWith(RECOVERY_PREFIX)) continue;
        try {
          const record = recoveryRecord(key);
          records.push(record);
        } catch { /* A damaged recovery never replaces current data. */ }
      }
      return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async restoreRecovery(id) {
      if (!ID_PATTERN.test(id)) throw new Error('Invalid recovery identifier.');
      const record = recoveryRecord(RECOVERY_PREFIX + id);
      const expected = local.getItem(KEY);
      const data = structuredClone(record.data);
      validateDatabase(data, { contents: false });
      if (data.storageVersion !== undefined && data.storageVersion !== 2) throw new Error('Unsupported recovery database version.');
      if (data.storageVersion !== 2) {
        data.nativePending = platform === 'android' ? data.semesters.map(item => item.id) : [];
        data.nativeRequired = [...data.nativePending];
      }
      data.storageVersion = 2;
      data.epoch = newId();
      data.datasetId ??= newId();
      const complete = data.semesters.filter(item => !data.nativePending.includes(item.id));
      if (complete.length) validateDatabase({ ...data, semesters: complete, activeId: complete[0].id });
      protectCurrent('Before recovery rollback');
      write(data, { expected });
      return data;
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
      protect(data, 'Before semester deletion');
      data.semesters = data.semesters.filter(item => item.id !== id);
      if (!data.semesters.length) data.semesters.push(newSemester('Semester 1'));
      if (data.activeId === id) data.activeId = data.semesters[0].id;
      write(data);
      // Old SAF files and immutable backups are retained for recovery, never destructively cleaned up.
    },
  };
}
