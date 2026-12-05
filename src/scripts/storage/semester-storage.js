import { newId } from '../timetable/model.js';
import { createTimetableStorage } from './timetable-storage.js';
import { createAttendanceStorage } from './attendance-storage.js';
import { createPortableFiles, parsePortableFiles } from './portable-storage.js';

const KEY = 'bunkish.semesters.v1';
const LEGACY_KEYS = ['bunkish.timetable.saved.v1', 'bunkish.timetable.draft.v1', 'bunkish.attendance.v1'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function validateName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 80) throw new Error('Use a semester name between 1 and 80 characters.');
  return name;
}

function newSemester(name, legacy = false) {
  return { id: newId(), name: validateName(name), legacy, values: {}, subjectSettings: {} };
}

/** Metadata and local data share one write so migration and local deletion are atomic. */
export function createSemesterStorage({ local = globalThis.localStorage, platform, plugin, onChange = () => {} } = {}) {
  function read() {
    const raw = local.getItem(KEY);
    if (!raw) {
      const semester = newSemester('Semester 1', true);
      for (const key of LEGACY_KEYS) {
        const value = local.getItem(key);
        if (value !== null) semester.values[key] = value;
      }
      const initial = { schemaVersion: 1, activeId: semester.id, semesters: [semester] };
      write(initial);
      // Only remove originals once a verified copy exists. Failed cleanup is safe.
      for (const key of LEGACY_KEYS) {
        try { local.removeItem(key); } catch { /* Migration is already committed. */ }
      }
      return initial;
    }
    const data = JSON.parse(raw);
    if (data.schemaVersion !== 1 || !Array.isArray(data.semesters) || !data.semesters.length) {
      throw new Error('The semester data has an unsupported format. Existing data was preserved.');
    }
    const ids = new Set();
    for (const semester of data.semesters) {
      if (!ID_PATTERN.test(semester.id) || ids.has(semester.id) || typeof semester.legacy !== 'boolean'
        || !isObject(semester.values) || !isObject(semester.subjectSettings)
        || Object.values(semester.values).some(value => typeof value !== 'string')) throw new Error('Invalid semester data.');
      validateName(semester.name);
      ids.add(semester.id);
    }
    if (data.semesters.filter(item => item.legacy).length > 1) throw new Error('Invalid legacy semester data.');
    if (!ids.has(data.activeId)) throw new Error('The active semester could not be found.');
    return data;
  }

  function write(data) {
    const json = JSON.stringify(data);
    local.setItem(KEY, json);
    if (local.getItem(KEY) !== json) throw new Error('Semester data could not be verified.');
    onChange(data);
  }

  function find(data, id) {
    const semester = data.semesters.find(item => item.id === id);
    if (!semester) throw new Error('This semester no longer exists.');
    return semester;
  }

  function scopedLocal(id) {
    return {
      getItem(key) { return find(read(), id).values[key] ?? null; },
      setItem(key, value) {
        const data = read();
        find(data, id).values[key] = value;
        write(data);
      },
      removeItem(key) {
        const data = read();
        delete find(data, id).values[key];
        write(data);
      },
    };
  }

  function stores(id) {
    const semester = find(read(), id);
    const scoped = scopedLocal(id);
    return {
      timetable: createTimetableStorage({ local: scoped, platform, plugin,
        semesterId: semester.legacy ? null : semester.id }),
      attendance: createAttendanceStorage({ local: scoped }),
      readSubjectSettings() { return structuredClone(find(read(), id).subjectSettings); },
      saveSubjectSettings(settings) {
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid subject settings.');
        const data = read();
        find(data, id).subjectSettings = structuredClone(settings);
        write(data);
      },
    };
  }

  read();
  return {
    read,
    stores,
    async exportPortableFiles() {
      const data = read();
      for (const semester of data.semesters) {
        const timetable = stores(semester.id).timetable;
        if (timetable.native) {
          const result = await timetable.read();
          if (result.data) semester.values['bunkish.timetable.portable.v1'] = JSON.stringify(result.data);
        }
      }
      return createPortableFiles(data);
    },
    async restorePortableFiles(files) {
      const imported = parsePortableFiles(files);
      const current = read();
      const recoveryKey = 'bunkish.recovery.v1';
      const recovery = JSON.stringify(current);
      local.setItem(recoveryKey, recovery);
      if (local.getItem(recoveryKey) !== recovery) throw new Error('The recovery copy could not be verified. Existing data was preserved.');
      for (const semester of imported.semesters) {
        const portableTimetable = semester.values['bunkish.timetable.portable.v1'];
        if (portableTimetable) semester.values['bunkish.timetable.saved.v1'] = portableTimetable;
      }
      write(imported);
      for (const semester of imported.semesters) {
        const timetable = stores(semester.id).timetable;
        if (timetable.native && semester.values['bunkish.timetable.saved.v1']) {
          await timetable.save(JSON.parse(semester.values['bunkish.timetable.saved.v1']));
        }
      }
      return imported;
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
      const data = read();
      find(data, id);
      // Delete native files (including backups) before dropping the local reference.
      const timetable = stores(id).timetable;
      if (timetable.native) await timetable.clear();
      const latest = read();
      latest.semesters = latest.semesters.filter(item => item.id !== id);
      if (!latest.semesters.length) latest.semesters.push(newSemester('Semester 1'));
      if (latest.activeId === id) latest.activeId = latest.semesters[0].id;
      write(latest);
    },
  };
}
