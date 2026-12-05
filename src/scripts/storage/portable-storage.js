import { validateDatabase, ID_PATTERN } from './validation.js';
const FORMAT = 'bunkish-portable-folder';
const SCHEMA_VERSION = 1;
const MANIFEST_PATH = 'manifest.json';
const SAVED_KEY = 'bunkish.timetable.saved.v1';
const DRAFT_KEY = 'bunkish.timetable.draft.v1';
const ATTENDANCE_KEY = 'bunkish.attendance.v1';
const PORTABLE_KEY = 'bunkish.timetable.portable.v1';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseJson(value, label) {
  if (typeof value !== 'string') throw new Error(`${label} is missing or invalid.`);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} contains invalid JSON.`);
  }
}

function parseObject(value, label) {
  const parsed = parseJson(value, label);
  if (!isObject(parsed)) throw new Error(`${label} is invalid.`);
  return parsed;
}

export function createPortableFiles(data) {
  if (!isObject(data) || data.schemaVersion !== 1 || !Array.isArray(data.semesters) || !data.semesters.length) {
    throw new Error('The current semester data is invalid.');
  }
  validateDatabase(data);
  const files = {};
  const semesters = data.semesters.map(semester => {
    const values = semester.values ?? {};
    const filesForSemester = [];
    function add(name, value) {
      const path = `semesters/${semester.id}/${name}.json`;
      files[path] = JSON.stringify(value, null, 2);
      filesForSemester.push(path);
    }
    if (values[SAVED_KEY] !== undefined) add('timetable', parseJson(values[SAVED_KEY], 'Timetable'));
    else if (values[PORTABLE_KEY] !== undefined) add('timetable', parseJson(values[PORTABLE_KEY], 'Timetable'));
    if (values[ATTENDANCE_KEY] !== undefined) add('attendance', parseJson(values[ATTENDANCE_KEY], 'Attendance'));
    if (values[DRAFT_KEY] !== undefined) add('draft', parseJson(values[DRAFT_KEY], 'Timetable draft'));
    add('subject-settings', semester.subjectSettings ?? {});
    const extras = Object.fromEntries(Object.entries(values).filter(([key]) => ![SAVED_KEY, PORTABLE_KEY, ATTENDANCE_KEY, DRAFT_KEY].includes(key)));
    if (Object.keys(extras).length) add('extra-data', extras);
    return { id: semester.id, name: semester.name, legacy: semester.legacy, files: filesForSemester };
  });
  const manifest = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...(data.datasetId ? { datasetId: data.datasetId } : {}),
    ...(data.revision ? { revision: data.revision } : {}),
    activeSemesterId: data.activeId,
    semesters,
  };
  files[MANIFEST_PATH] = JSON.stringify(manifest, null, 2);
  return files;
}

export function parsePortableFiles(files) {
  if (!isObject(files) || typeof files[MANIFEST_PATH] !== 'string') throw new Error('The storage folder does not contain manifest.json.');
  const manifest = parseObject(files[MANIFEST_PATH], 'Manifest');
  if (manifest.format !== FORMAT) throw new Error('The selected folder is not a Bunkish storage folder.');
  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Storage schema version ${manifest.schemaVersion} is not supported. Existing data was preserved.`);
  }
  if (!Array.isArray(manifest.semesters) || !manifest.semesters.length) throw new Error('The storage folder contains no semesters.');
  const ids = new Set();
  const referenced = new Set([MANIFEST_PATH]);
  const semesters = manifest.semesters.map(entry => {
    if (!isObject(entry) || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id) || ids.has(entry.id)
      || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80
      || typeof entry.legacy !== 'boolean' || !Array.isArray(entry.files)) {
      throw new Error('The storage folder contains invalid semester metadata.');
    }
    ids.add(entry.id);
    const values = {};
    let subjectSettings = {};
    const names = new Set();
    for (const path of entry.files) {
      if (typeof path !== 'string' || !new RegExp(`^semesters/${entry.id}/(timetable|attendance|draft|subject-settings|extra-data)\\.json$`).test(path)) {
        throw new Error('The storage folder contains an invalid file reference.');
      }
      if (files[path] === undefined) throw new Error(`Storage file ${path} is missing.`);
      referenced.add(path);
      const value = parseJson(files[path], path);
      const name = path.slice(path.lastIndexOf('/') + 1, -5);
      if (names.has(name)) throw new Error('Duplicate storage file.');
      names.add(name);
      if (name === 'timetable') values[PORTABLE_KEY] = JSON.stringify(value);
      else if (name === 'attendance') values[ATTENDANCE_KEY] = JSON.stringify(value);
      else if (name === 'draft') values[DRAFT_KEY] = JSON.stringify(value);
      else if (name === 'subject-settings') {
        if (!isObject(value)) throw new Error('Subject settings are invalid.');
        subjectSettings = value;
      } else if (name === 'extra-data') {
        if (!isObject(value)) throw new Error('Extra semester data is invalid.');
        for (const [key, item] of Object.entries(value)) {
          if ([SAVED_KEY, PORTABLE_KEY, ATTENDANCE_KEY, DRAFT_KEY, '__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Extra semester data conflicts with a reserved key.');
          if (typeof item !== 'string') throw new Error('Extra semester values must be strings.');
          values[key] = item;
        }
      } else throw new Error(`Unknown storage file ${path}.`);
    }
    if (!names.has('subject-settings')) throw new Error('The backup is missing subject settings.');
    return { id: entry.id, name: entry.name, legacy: entry.legacy, values, subjectSettings };
  });
  if (Object.keys(files).some(path => !referenced.has(path))) throw new Error('The backup contains an unreferenced file.');
  if (!ids.has(manifest.activeSemesterId)) throw new Error('The active semester could not be found in the storage folder.');
  return validateDatabase({ schemaVersion: 1, activeId: manifest.activeSemesterId, semesters,
    ...(manifest.datasetId !== undefined ? { datasetId: manifest.datasetId } : {}),
    ...(manifest.revision !== undefined ? { revision: manifest.revision } : {}) });
}

export const PORTABLE_STORAGE = { format: FORMAT, schemaVersion: SCHEMA_VERSION, manifestPath: MANIFEST_PATH };
