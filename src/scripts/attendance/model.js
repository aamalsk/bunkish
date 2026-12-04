import { DAYS, minutes, sortClasses } from '../timetable/model.js';

export const ATTENDANCE_SCHEMA_VERSION = 1;
export const MIN_ATTENDANCE_PERCENT = 75;
export const MORNING_CUTOFF_MINUTES = 12 * 60;
export const ATTENDANCE_STATUSES = ['verified', 'unverified', 'absent', 'cancelled'];

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function cloneAttendance(value) {
  return structuredClone(value);
}

export function localDateIso(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseIsoDate(iso) {
  if (!ISO_DATE_PATTERN.test(iso)) throw new Error('Invalid attendance date.');
  const [year, month, day] = iso.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year
    || parsed.getMonth() !== month - 1
    || parsed.getDate() !== day
  ) {
    throw new Error('Invalid attendance date.');
  }
  return parsed;
}

export function dayNameFromIso(iso) {
  return WEEKDAYS[parseIsoDate(iso).getDay()];
}

export function addDaysIso(iso, delta) {
  const date = parseIsoDate(iso);
  date.setDate(date.getDate() + delta);
  return localDateIso(date);
}

export function newAttendance(startedOn = localDateIso()) {
  parseIsoDate(startedOn);
  return {
    schemaVersion: ATTENDANCE_SCHEMA_VERSION,
    startedOn,
    records: {},
    updatedAt: null,
  };
}

export function validateAttendance(data) {
  if (!data || data.schemaVersion !== ATTENDANCE_SCHEMA_VERSION || typeof data.records !== 'object' || Array.isArray(data.records)) {
    throw new Error('This attendance file has an unsupported format.');
  }
  parseIsoDate(data.startedOn);
  for (const [dateIso, dayRecords] of Object.entries(data.records)) {
    parseIsoDate(dateIso);
    if (!dayRecords || typeof dayRecords !== 'object' || Array.isArray(dayRecords)) {
      throw new Error(`Invalid attendance records for ${dateIso}.`);
    }
    for (const [classId, status] of Object.entries(dayRecords)) {
      if (typeof classId !== 'string' || !classId || !ATTENDANCE_STATUSES.includes(status)) {
        throw new Error(`Invalid attendance status for ${dateIso}.`);
      }
    }
  }
  if (data.updatedAt !== null && (typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt)))) {
    throw new Error('The attendance data has an invalid update timestamp.');
  }
  return data;
}

export function resolveClassStatus(entry, dateIso, attendance, now = new Date()) {
  const explicit = attendance?.records?.[dateIso]?.[entry.id];
  if (ATTENDANCE_STATUSES.includes(explicit)) return explicit;

  const todayIso = localDateIso(now);
  if (dateIso < todayIso) return 'unverified';
  if (dateIso > todayIso) return 'pending';

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes >= minutes(entry.start) ? 'unverified' : 'pending';
}

export function markClassAttendance(attendance, dateIso, classId, status, now = new Date()) {
  parseIsoDate(dateIso);
  if (typeof classId !== 'string' || !classId) throw new Error('Invalid class identifier.');
  const next = attendance ? cloneAttendance(attendance) : newAttendance(dateIso);
  if (dateIso < next.startedOn) next.startedOn = dateIso;
  next.records[dateIso] ??= {};

  if (status === 'unverified') {
    delete next.records[dateIso][classId];
    if (!Object.keys(next.records[dateIso]).length) delete next.records[dateIso];
  } else {
    if (!ATTENDANCE_STATUSES.includes(status)) throw new Error('Unsupported attendance status.');
    next.records[dateIso][classId] = status;
  }

  next.updatedAt = now.toISOString();
  return validateAttendance(next);
}

function getStartedOn(timetable, attendance, todayIso) {
  if (attendance?.startedOn) return attendance.startedOn <= todayIso ? attendance.startedOn : todayIso;
  if (timetable?.savedAt) {
    const savedDate = localDateIso(new Date(timetable.savedAt));
    if (savedDate <= todayIso) return savedDate;
  }
  return todayIso;
}

function listTrackedDates(timetable, attendance, now) {
  const todayIso = localDateIso(now);
  const startIso = getStartedOn(timetable, attendance, todayIso);
  const dates = [];
  for (let current = startIso; current <= todayIso; current = addDaysIso(current, 1)) {
    dates.push(current);
  }
  return dates;
}

export function safeBunkCount(attendedUnits, totalUnits, minPercent = MIN_ATTENDANCE_PERCENT) {
  if (totalUnits <= 0) return 0;
  // Solve (attendedUnits) / (totalUnits + b) >= minPercent / 100
  const maxTotal = Math.floor((attendedUnits * 100) / minPercent);
  return Math.max(0, maxTotal - totalUnits);
}

export function computeSubjectStats(timetable, attendance, subjectId, now = new Date()) {
  let verified = 0;
  let unverified = 0;
  let absent = 0;
  let cancelled = 0;

  if (timetable) {
    for (const dateIso of listTrackedDates(timetable, attendance, now)) {
      const dayName = dayNameFromIso(dateIso);
      const entries = DAYS.includes(dayName) ? timetable.days[dayName] : [];
      for (const entry of entries) {
        if (entry.subjectId !== subjectId) continue;
        const status = resolveClassStatus(entry, dateIso, attendance, now);
        if (status === 'verified') verified++;
        else if (status === 'unverified') unverified++;
        else if (status === 'absent') absent++;
        else if (status === 'cancelled') cancelled++;
      }
    }
  }

  // Unverified classes count as attended by default.
  const attended = verified + unverified;
  const total = attended + absent;
  const percentage = total === 0 ? 100 : (attended / total) * 100;
  const safeLeaveClasses = safeBunkCount(attended, total, MIN_ATTENDANCE_PERCENT);

  return {
    verified,
    unverified,
    absent,
    cancelled,
    attended,
    total,
    percentage,
    safe: percentage >= MIN_ATTENDANCE_PERCENT,
    safeLeaveClasses,
  };
}

export function computeSemesterStats(timetable, attendance, now = new Date()) {
  let verifiedDays = 0;
  let unverifiedDays = 0;
  let absentDays = 0;

  if (timetable) {
    for (const dateIso of listTrackedDates(timetable, attendance, now)) {
      const dayName = dayNameFromIso(dateIso);
      const entries = DAYS.includes(dayName) ? timetable.days[dayName] : [];
      if (!entries.length) continue;

      const sessions = [
        entries.filter(entry => minutes(entry.start) < MORNING_CUTOFF_MINUTES),
        entries.filter(entry => minutes(entry.start) >= MORNING_CUTOFF_MINUTES),
      ];

      for (const sessionEntries of sessions) {
        const statuses = sessionEntries
          .map(entry => resolveClassStatus(entry, dateIso, attendance, now))
          .filter(status => status !== 'pending' && status !== 'cancelled');
        if (!statuses.length) continue;

        if (statuses.includes('absent')) {
          absentDays += 0.5;
        } else if (statuses.includes('unverified')) {
          unverifiedDays += 0.5;
        } else {
          verifiedDays += 0.5;
        }
      }
    }
  }

  const attendedDays = verifiedDays + unverifiedDays;
  const totalDays = attendedDays + absentDays;
  const percentage = totalDays === 0 ? 100 : (attendedDays / totalDays) * 100;
  const safeLeaveHalfDays = safeBunkCount(
    Math.round(attendedDays * 2),
    Math.round(totalDays * 2),
    MIN_ATTENDANCE_PERCENT,
  );

  return {
    verifiedDays,
    unverifiedDays,
    absentDays,
    attendedDays,
    totalDays,
    percentage,
    safe: percentage >= MIN_ATTENDANCE_PERCENT,
    safeLeaveDays: safeLeaveHalfDays * 0.5,
  };
}

export function getTodaySchedule(timetable, attendance, now = new Date()) {
  if (!timetable) return [];
  const todayIso = localDateIso(now);
  const dayName = dayNameFromIso(todayIso);
  const entries = DAYS.includes(dayName) ? sortClasses(timetable.days[dayName] || []) : [];

  return entries.map(entry => {
    const subject = timetable.subjects.find(item => item.id === entry.subjectId);
    return {
      entry,
      subject,
      status: resolveClassStatus(entry, todayIso, attendance, now),
    };
  });
}

export function selectOverviewTarget(timetable, now = new Date()) {
  if (!timetable) return { mode: 'preview' };
  const todayIso = localDateIso(now);
  const dayName = dayNameFromIso(todayIso);
  const entries = DAYS.includes(dayName) ? sortClasses(timetable.days[dayName] || []) : [];
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const current = entries.find(
    entry => minutes(entry.start) <= nowMinutes && nowMinutes < minutes(entry.end),
  );
  if (current) {
    const subject = timetable.subjects.find(item => item.id === current.subjectId);
    return { mode: 'subject', status: 'current', entry: current, subject };
  }

  const next = entries.find(entry => nowMinutes < minutes(entry.start));
  if (next) {
    const subject = timetable.subjects.find(item => item.id === next.subjectId);
    return { mode: 'subject', status: 'next', entry: next, subject };
  }

  return { mode: 'semester', status: 'semester' };
}
