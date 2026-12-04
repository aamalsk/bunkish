export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const ICONS = ['code', 'database', 'calendar-check', 'sigma', 'chart', 'sliders'];
export const SCHEMA_VERSION = 1;

export function clone(value) {
  return structuredClone(value);
}

export function newTimetable() {
  return {
    schemaVersion: SCHEMA_VERSION,
    subjects: [],
    days: Object.fromEntries(DAYS.map(day => [day, []])),
    savedAt: null,
  };
}

export function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function minutes(value) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}

export function timeLabel(value) {
  const [hours, mins] = value.split(':').map(Number);
  return `${hours % 12 || 12}:${String(mins).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
}

export function validateSubject(name, subjects, exceptId = null) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80) throw new Error('Use a subject name between 1 and 80 characters.');
  if (subjects.some(subject => subject.id !== exceptId && subject.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error('This subject is already in your list.');
  }
  return trimmed;
}

export function validateClass(entry, entries, subjects) {
  if (!subjects.some(subject => subject.id === entry.subjectId)) throw new Error('Choose a subject from your list.');
  const start = minutes(entry.start);
  const end = minutes(entry.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error('The end time must be later than the start time.');
  }
  if (entries.some(item => item.id !== entry.id && start < minutes(item.end) && end > minutes(item.start))) {
    throw new Error('This class overlaps another class on this day.');
  }
}

export function validateTimetable(data, { requireClasses = true } = {}) {
  if (!data || data.schemaVersion !== SCHEMA_VERSION || !Array.isArray(data.subjects) || !data.days || typeof data.days !== 'object') {
    throw new Error('This timetable file has an unsupported format.');
  }
  if ((requireClasses && !data.subjects.length) || data.subjects.length > 50) throw new Error('Add between 1 and 50 subjects.');
  const subjectIds = new Set();
  data.subjects.forEach(subject => {
    if (!subject || typeof subject.id !== 'string' || !subject.id || subjectIds.has(subject.id) || typeof subject.name !== 'string' || !ICONS.includes(subject.icon)) {
      throw new Error('The timetable contains an invalid subject.');
    }
    validateSubject(subject.name, data.subjects, subject.id);
    subjectIds.add(subject.id);
  });
  let count = 0;
  const classIds = new Set();
  DAYS.forEach(day => {
    const entries = data.days[day];
    if (!Array.isArray(entries) || entries.length > 30) throw new Error(`Invalid class list for ${day}.`);
    entries.forEach(entry => {
      if (!entry || typeof entry.id !== 'string' || !entry.id || classIds.has(entry.id)) throw new Error('The timetable contains an invalid class.');
      validateClass(entry, entries, data.subjects);
      classIds.add(entry.id);
      count++;
    });
  });
  if (requireClasses && !count) throw new Error('Add at least one class before saving your timetable.');
  if (data.savedAt !== null && (typeof data.savedAt !== 'string' || !Number.isFinite(Date.parse(data.savedAt)))) {
    throw new Error('The timetable has an invalid save date.');
  }
  return data;
}

export function sortClasses(entries) {
  return [...entries].sort((a, b) => minutes(a.start) - minutes(b.start));
}

export function defaultClasses(subjects) {
  const slots = [['09:00', '10:00'], ['10:00', '11:00'], ['11:15', '12:15'], ['12:15', '13:15'], ['14:00', '15:00'], ['15:00', '16:00']];
  return subjects.slice(0, slots.length).map((subject, index) => ({
    id: newId(), subjectId: subject.id, start: slots[index][0], end: slots[index][1],
  }));
}

export function copyDay(data, from, destinations) {
  if (!DAYS.includes(from) || destinations.some(day => !DAYS.includes(day) || day === from)) {
    throw new Error('Choose different days to copy to.');
  }
  destinations.forEach(day => {
    data.days[day] = data.days[from].map(entry => ({ ...entry, id: newId() }));
  });
}

export function removeSubject(data, id) {
  data.subjects = data.subjects.filter(subject => subject.id !== id);
  DAYS.forEach(day => { data.days[day] = data.days[day].filter(entry => entry.subjectId !== id); });
}
