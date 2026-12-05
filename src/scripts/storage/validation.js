import { validateTimetable } from '../timetable/model.js';
import { validateAttendance } from '../attendance/model.js';

export const SAVED_KEY = 'bunkish.timetable.saved.v1';
export const PORTABLE_KEY = 'bunkish.timetable.portable.v1';
export const DRAFT_KEY = 'bunkish.timetable.draft.v1';
export const ATTENDANCE_KEY = 'bunkish.attendance.v1';
export const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validateDraft(draft) {
  if (!isObject(draft)) throw new Error('Invalid timetable draft.');
  validateTimetable(draft.data, { requireClasses: false });
  if (draft.stage !== undefined && !['subjects', 'schedule', 'review'].includes(draft.stage)) throw new Error('Invalid draft stage.');
  return draft;
}

export function validateDatabase(data, { contents = true } = {}) {
  if (!isObject(data) || data.schemaVersion !== 1 || !Array.isArray(data.semesters) || !data.semesters.length) {
    throw new Error('The semester data has an unsupported format. Existing data was preserved.');
  }
  if (data.datasetId !== undefined && !ID_PATTERN.test(data.datasetId)) throw new Error('Invalid dataset identifier.');
  if (data.revision !== undefined && !ID_PATTERN.test(data.revision)) throw new Error('Invalid database revision.');
  const ids = new Set();
  for (const semester of data.semesters) {
    if (!isObject(semester) || !ID_PATTERN.test(semester.id) || ids.has(semester.id)
      || typeof semester.name !== 'string' || !semester.name.trim() || semester.name.length > 80
      || typeof semester.legacy !== 'boolean' || !isObject(semester.values) || !isObject(semester.subjectSettings)
      || Object.values(semester.values).some(value => typeof value !== 'string')) throw new Error('Invalid semester data.');
    ids.add(semester.id);
    if (contents) {
      const values = semester.values;
      if (values[SAVED_KEY] !== undefined) validateTimetable(JSON.parse(values[SAVED_KEY]));
      if (values[PORTABLE_KEY] !== undefined) validateTimetable(JSON.parse(values[PORTABLE_KEY]));
      if (values[DRAFT_KEY] !== undefined) validateDraft(JSON.parse(values[DRAFT_KEY]));
      if (values[ATTENDANCE_KEY] !== undefined) validateAttendance(JSON.parse(values[ATTENDANCE_KEY]));
    }
  }
  if (data.semesters.filter(item => item.legacy).length > 1) throw new Error('Invalid legacy semester data.');
  if (!ids.has(data.activeId)) throw new Error('The active semester could not be found.');
  return data;
}
