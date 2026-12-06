import { validateDatabase, ID_PATTERN, isObject } from './validation.js';
import { localDateIso } from '../attendance/model.js';

// Older folders have no lifecycle metadata. Keep their original tracking start
// and known earlier records; there is no reliable evidence to infer an end date.
function legacyTracking(item) {
  const attendance = item.attendance;
  const dates = [attendance?.startedOn, ...Object.keys(attendance?.records || {}), ...Object.keys(attendance?.history || {}),
    ...Object.keys(attendance?.historyPending || {})].filter(Boolean).sort();
  return { startedOn: dates[0] || (item.timetable?.savedAt ? localDateIso(new Date(item.timetable.savedAt)) : localDateIso()), endedOn: null };
}

export const FORMAT = 'bunkish-folder';
// Transport-only representation of damaged bytes; never a valid portable document.
export const CORRUPT_PREFIX = '\u0000bunkish-invalid-utf8:';
export function contentBytes(text) {
  return text.startsWith(CORRUPT_PREFIX) ? Uint8Array.from(atob(text.slice(CORRUPT_PREFIX.length)), value => value.charCodeAt(0)) : new TextEncoder().encode(text);
}
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_FILES = 4096;
export const json = value => JSON.stringify(value, null, 2) + '\n';
export const byteLength = text => new TextEncoder().encode(text).length;
export async function digest(text) {
  if (!globalThis.crypto?.subtle) throw new Error('Secure storage integrity checks require HTTPS or localhost.');
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
function object(text, path) {
  if (typeof text === 'string' && text.startsWith(CORRUPT_PREFIX)) throw new Error(`${path} contains damaged UTF-8. Existing bytes were preserved.`);
  try {
    const value = JSON.parse(text);
    if (!isObject(value)) throw new Error();
    return value;
  } catch { throw new Error(`${path} contains invalid JSON or an invalid object.`); }
}
export async function createPortableFiles(data, previous = {}) {
  // Validate the serialized representation too (reject NaN, Dates, undefined, etc.).
  validateDatabase(data);
  const serialized = JSON.parse(JSON.stringify(data));
  validateDatabase(serialized);
  if (JSON.stringify(serialized) !== JSON.stringify(data)) throw new Error('Data cannot be serialized safely.');
  const files = {};
  files['app-settings.json'] = json({ schemaVersion: 1, activeSemesterId: data.activeId, preferences: data.settings });
  files['semesters/index.json'] = json({ schemaVersion: 1, semesters: data.semesters.map(item => ({ id: item.id, name: item.name, tracking: item.tracking ?? legacyTracking(item) })) });
  for (const semester of data.semesters) {
    for (const [name, value] of [['timetable', semester.timetable], ['attendance', semester.attendance], ['draft', semester.draft], ['subject-settings', semester.subjectSettings]]) {
      if (value !== null) files[`semesters/${semester.id}/${name}.json`] = json(value);
    }
  }
  const priorInventory = previous['manifest.json'] ? JSON.parse(previous['manifest.json']).files : {};
  const inventory = {};
  let total = 0;
  for (const [path, text] of Object.entries(files)) {
    const bytes = byteLength(text);
    if (bytes > MAX_FILE_BYTES) throw new Error(`${path} exceeds the supported file size.`);
    total += bytes;
    inventory[path] = previous[path] === text && priorInventory?.[path] ? priorInventory[path] : { bytes, sha256: await digest(text) };
  }
  files['manifest.json'] = json({ format: FORMAT, schemaVersion: 1, datasetId: data.datasetId, revision: data.revision, files: inventory });
  if (total + byteLength(files['manifest.json']) > MAX_TOTAL_BYTES || Object.keys(files).length > MAX_FILES) throw new Error('The dataset exceeds the supported size limit.');
  return files;
}
export async function validatePortableInventory(files) {
  if (!isObject(files) || typeof files['manifest.json'] !== 'string') throw new Error('The folder does not contain a Bunkish manifest.json.');
  const manifest = object(files['manifest.json'], 'manifest.json');
  if (manifest.format !== FORMAT || manifest.schemaVersion !== 1) throw new Error('Unsupported Bunkish storage format. Existing data was preserved.');
  if (!ID_PATTERN.test(manifest.datasetId) || !ID_PATTERN.test(manifest.revision) || !isObject(manifest.files)) throw new Error('Invalid manifest metadata.');
  const paths = Object.keys(files);
  if (paths.length > MAX_FILES || paths.length !== Object.keys(manifest.files).length + 1) throw new Error('The folder contains missing or unreferenced files.');
  let total = 0;
  for (const path of paths) {
    const text = files[path];
    if (typeof text !== 'string' || text.startsWith(CORRUPT_PREFIX) || byteLength(text) > MAX_FILE_BYTES) throw new Error(`Invalid or oversized file: ${path}`);
    total += byteLength(text);
    if (path === 'manifest.json') continue;
    const info = manifest.files[path];
    if (!isObject(info) || info.bytes !== byteLength(text) || info.sha256 !== await digest(text)) throw new Error(`Missing file or checksum mismatch: ${path}`);
  }
  if (total > MAX_TOTAL_BYTES) throw new Error('The dataset exceeds the supported size limit.');
  return manifest;
}
export async function parsePortableFiles(files) {
  const manifest = await validatePortableInventory(files);
  const paths = Object.keys(files);
  const settings = object(files['app-settings.json'], 'app-settings.json');
  const index = object(files['semesters/index.json'], 'semesters/index.json');
  if (settings.schemaVersion !== 1 || index.schemaVersion !== 1 || !Array.isArray(index.semesters)) throw new Error('Invalid settings or semester index.');
  const allowed = new Set(['manifest.json', 'app-settings.json', 'semesters/index.json']);
  const semesters = index.semesters.map(entry => {
    if (!isObject(entry) || !ID_PATTERN.test(entry.id)) throw new Error('Invalid semester identifier.');
    const item = { id: entry.id, name: entry.name, tracking: entry.tracking };
    for (const [name, key] of [['timetable', 'timetable'], ['attendance', 'attendance'], ['draft', 'draft'], ['subject-settings', 'subjectSettings']]) {
      const path = `semesters/${entry.id}/${name}.json`;
      allowed.add(path);
      item[key] = files[path] === undefined ? null : object(files[path], path);
    }
    item.tracking = entry.tracking === undefined ? legacyTracking(item) : entry.tracking;
    return item;
  });
  if (paths.some(path => !allowed.has(path))) throw new Error('The dataset contains an unsafe or unknown file reference.');
  return validateDatabase({ datasetId: manifest.datasetId, revision: manifest.revision, activeId: settings.activeSemesterId, settings: settings.preferences, semesters });
}
