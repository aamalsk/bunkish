import { validateTimetable } from '../timetable/model.js';
import { validateAttendance, validateTracking } from '../attendance/model.js';

export const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
export function validateDraft(draft) {
  if (!isObject(draft)) throw new Error('Invalid timetable draft.');
  validateTimetable(draft.data, { requireClasses: false });
  if (!['subjects', 'schedule', 'review'].includes(draft.stage)
    || !['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].includes(draft.day)
    || typeof draft.initializedSchedule !== 'boolean'
    || (draft.baseSavedAt !== null && (typeof draft.baseSavedAt !== 'string' || !Number.isFinite(Date.parse(draft.baseSavedAt))))) throw new Error('Invalid draft metadata.');
  return draft;
}
export function validateName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 80) throw new Error('Use a semester name between 1 and 80 characters.');
  return name;
}
export function validateJsonValue(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if ((!Array.isArray(value) && !isObject(value)) || seen.has(value)) throw new Error('Only finite, plain JSON values can be saved.');
  seen.add(value);
  for (const item of Object.values(value)) validateJsonValue(item, seen);
  seen.delete(value);
}
export function validateDatabase(data) {
  validateJsonValue(data);
  if (!isObject(data) || !ID_PATTERN.test(data.datasetId) || !ID_PATTERN.test(data.revision)
    || !Array.isArray(data.semesters) || !data.semesters.length || !isObject(data.settings)) throw new Error('Invalid dataset metadata.');
  const ids = new Set();
  for (const item of data.semesters) {
    if (!isObject(item) || !ID_PATTERN.test(item.id) || ids.has(item.id) || validateName(item.name) !== item.name
      || !isObject(item.subjectSettings)) throw new Error('Invalid semester data.');
    ids.add(item.id);
    if (item.tracking !== undefined) validateTracking(item.tracking);
    if (item.timetable !== null) validateTimetable(item.timetable);
    if (item.attendance !== null) validateAttendance(item.attendance);
    if (item.draft !== null) validateDraft(item.draft);
  }
  if (!ids.has(data.activeId)) throw new Error('The active semester could not be found.');
  return data;
}
