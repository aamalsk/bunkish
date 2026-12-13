import { DAYS, ICONS, minutes } from '../timetable/model.js';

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
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseIsoDate(iso) {
  if (typeof iso !== 'string' || iso.length !== 10 || !ISO_DATE_PATTERN.test(iso)) throw new Error('Invalid attendance date.');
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
  const next = localDateIso(date);
  parseIsoDate(next);
  return next;
}

export function validateTracking(tracking) {
  if (!tracking || typeof tracking !== 'object' || Array.isArray(tracking)) throw new Error('Invalid semester tracking dates.');
  parseIsoDate(tracking.startedOn);
  if (tracking.endedOn !== null) {
    parseIsoDate(tracking.endedOn);
    if (tracking.endedOn < tracking.startedOn) throw new Error('The semester end date cannot precede its start date.');
  }
  return tracking;
}

export function isTrackingDate(date, tracking) {
  return !tracking || (date >= tracking.startedOn && (!tracking.endedOn || date <= tracking.endedOn));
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
  if (!data || data.schemaVersion !== ATTENDANCE_SCHEMA_VERSION || (!data.records || typeof data.records !== 'object') || Array.isArray(data.records)) {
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
  for (const history of [data.history, data.historyPending]) {
    if (history === undefined) continue;
    if (!history || typeof history !== 'object' || Array.isArray(history)) throw new Error('Invalid attendance history.');
    for (const [date, classes] of Object.entries(history)) {
      parseIsoDate(date);
      if (!Array.isArray(classes)) throw new Error('Invalid historical classes.');
      const ids = new Set();
      for (const item of classes) {
        if ([item, item?.entry, item?.subject].some(value => !value || typeof value !== 'object' || Array.isArray(value))) {
          throw new Error('Invalid historical class.');
        }
        const { entry, subject } = item;
        const start = typeof entry.start === 'string' && entry.start.length === 5 ? minutes(entry.start) : NaN;
        const end = typeof entry.end === 'string' && entry.end.length === 5 ? minutes(entry.end) : NaN;
        if (typeof entry.id !== 'string' || !entry.id || ids.has(entry.id)
          || typeof entry.subjectId !== 'string' || !entry.subjectId || subject.id !== entry.subjectId
          || !Number.isFinite(start) || !Number.isFinite(end) || end <= start
          || typeof subject.name !== 'string' || !ICONS.includes(subject.icon)) throw new Error('Invalid historical class.');
        ids.add(entry.id);
      }
    }
  }
  return data;
}

export function resolveClassStatus(entry, dateIso, attendance, now = new Date(), tracking = null) {
  if (!isTrackingDate(dateIso, tracking)) return 'untracked';
  const explicit = attendance?.records?.[dateIso]?.[entry.id];
  if (ATTENDANCE_STATUSES.includes(explicit)) return explicit;

  const todayIso = localDateIso(now);
  if (dateIso < todayIso) return 'unverified';
  if (dateIso > todayIso) return 'pending';

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes >= minutes(entry.start) ? 'unverified' : 'pending';
}

function prunePendingDay(history, dateIso, attendance, now, { keepEmpty = true, classId = null } = {}) {
  const classes = history?.[dateIso];
  if (!classes) return;
  const kept = classes.filter(item => (classId && item.entry.id !== classId)
    || resolveClassStatus(item.entry, dateIso, attendance, now) !== 'pending');
  if (kept.length === classes.length) return;
  if (kept.length || (keepEmpty && dateIso <= localDateIso(now))) history[dateIso] = kept;
  else delete history[dateIso];
}

export function markClassAttendance(attendance, dateIso, classId, status, now = new Date()) {
  parseIsoDate(dateIso);
  if (typeof classId !== 'string' || !classId) throw new Error('Invalid class identifier.');
  const next = attendance ? cloneAttendance(attendance) : newAttendance(dateIso);
  if (dateIso < next.startedOn) next.startedOn = dateIso;
  next.records[dateIso] ??= {};

  if (status === 'unverified' && (
    !next.history
    || next.history[dateIso]?.some(item => item.entry.id === classId)
    || next.historyPending?.[dateIso]?.some(item => item.entry.id === classId)
  )) {
    delete next.records[dateIso][classId];
    if (!Object.keys(next.records[dateIso]).length) delete next.records[dateIso];
    prunePendingDay(next.history, dateIso, next, now, { classId });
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

function listTrackedDates(timetable, attendance, now, tracking) {
  const todayIso = localDateIso(now);
  const startIso = tracking?.startedOn || getStartedOn(timetable, attendance, todayIso);
  const endIso = tracking?.endedOn && tracking.endedOn < todayIso ? tracking.endedOn : todayIso;
  const dates = [];
  for (let current = startIso; current <= endIso; current = addDaysIso(current, 1)) {
    dates.push(current);
    if (current === endIso) break;
  }
  return dates;
}

// Freeze elapsed classes before a timetable can change.
export function captureAttendanceHistory(timetable, attendance, now = new Date(), tracking = null) {
  const hasPendingHistory = Object.entries(attendance?.history || {}).some(
    ([date, classes]) => isTrackingDate(date, tracking)
      && classes.some(item => resolveClassStatus(item.entry, date, attendance, now) === 'pending'),
  );
  if (!timetable && !attendance?.historyPending && !hasPendingHistory) return attendance;
  const next = cloneAttendance(attendance || newAttendance(tracking?.startedOn || getStartedOn(timetable, attendance, localDateIso(now))));
  next.history ??= {};
  next.historyPending ??= {};
  for (const date of Object.keys(next.history)) {
    if (!isTrackingDate(date, tracking)) continue;
    prunePendingDay(next.history, date, next, now, { keepEmpty: Boolean(timetable) });
  }
  // Finish a previously captured day's automatic attendance even if the app was closed.
  for (const [date, classes] of Object.entries(next.historyPending)) {
    if (!isTrackingDate(date, tracking)) continue;
    const remaining = [];
    for (const item of classes) {
      if (resolveClassStatus(item.entry, date, next, now) === 'pending') {
        remaining.push(item);
      } else {
        next.history[date] ??= [];
        if (!next.history[date].some(saved => saved.entry.id === item.entry.id)) next.history[date].push(item);
      }
    }
    if (remaining.length) next.historyPending[date] = remaining;
    else delete next.historyPending[date];
  }
  if (!timetable) return validateAttendance(next);
  const today = localDateIso(now);
  const timetableStart = timetable.savedAt ? localDateIso(new Date(timetable.savedAt)) : today;
  const dates = new Set([...listTrackedDates(timetable, next, now, tracking), ...Object.keys(next.records)]);
  for (const date of dates) {
    if (!isTrackingDate(date, tracking)) continue;
    const existing = next.history[date] || [];
    // Once captured, elapsed occurrences are immutable. Only the pending
    // snapshots above may become history; revised slots apply prospectively.
    if (Object.hasOwn(next.history, date)) continue;
    const day = dayNameFromIso(date);
    // An older timetable revision cannot be recovered from today's schedule.
    const classes = (date >= timetableStart ? timetable.days[day] || [] : []).filter(entry =>
      resolveClassStatus(entry, date, next, now) !== 'pending');
    next.history[date] = [...existing];
    for (const entry of classes) {
      if (existing.some(item => item.entry.id === entry.id)) continue;
      const subject = timetable.subjects.find(item => item.id === entry.subjectId);
      if (subject) next.history[date].push(cloneAttendance({ entry, subject }));
    }
  }
  const pending = (isTrackingDate(today, tracking) ? timetable.days[dayNameFromIso(today)] || [] : [])
    .filter(entry => resolveClassStatus(entry, today, next, now) === 'pending')
    .map(entry => ({ entry, subject: timetable.subjects.find(subject => subject.id === entry.subjectId) }))
    .filter(item => item.subject);
  if (pending.length) next.historyPending[today] = cloneAttendance(pending);
  else if (isTrackingDate(today, tracking)) delete next.historyPending[today];
  return validateAttendance(next);
}

export function reconcileAttendanceHistory(previousTimetable, timetable, attendance, now = new Date(), tracking = null) {
  if (!previousTimetable && !attendance) return attendance;
  // Freeze elapsed classes using their original schedule and subject details.
  const captured = captureAttendanceHistory(previousTimetable, attendance, now, tracking);
  // Today's future snapshots belong to the old timetable. Replace them before
  // they can become history, including when the timetable is cleared entirely.
  const today = localDateIso(now);
  if (captured?.historyPending && isTrackingDate(today, tracking)) delete captured.historyPending[today];
  return captureAttendanceHistory(timetable, captured, now, tracking);
}

export function attendanceHistoryDates(attendance) {
  return [...new Set([
    ...Object.keys(attendance?.records || {}).filter(date => Object.keys(attendance.records[date]).length),
    ...Object.keys(attendance?.history || {}).filter(date => attendance.history[date].length),
  ])].sort();
}

export function getHistoricalClasses(attendance, date, now = new Date()) {
  const classes = (attendance?.history?.[date] || []).map(item => ({
    ...item,
    status: item.entry?.start
      ? resolveClassStatus(item.entry, date, attendance, now)
      : (attendance?.records?.[date]?.[item.entry.id] || 'unverified'),
  }));
  // Keep overrides visible after their timetable entry has been removed.
  for (const [id, status] of Object.entries(attendance?.records?.[date] || {})) {
    if (!classes.some(item => item.entry.id === id)) classes.push({
      entry: { id }, subject: { name: 'Historical class', icon: 'calendar-check' }, status,
    });
  }
  return classes.sort((a, b) => (a.entry.start || '').localeCompare(b.entry.start || ''));
}

function statsEntries(timetable, attendance, date) {
  if (attendance?.history && Object.hasOwn(attendance.history, date)) {
    return attendance.history[date].map(item => item.entry);
  }
  return timetable?.days[dayNameFromIso(date)] || [];
}

function statsDates(timetable, attendance, now, tracking) {
  return [...new Set([...listTrackedDates(timetable, attendance, now, tracking), ...Object.keys(attendance?.history || {})])]
    .filter(date => date <= localDateIso(now) && isTrackingDate(date, tracking));
}

export function safeBunkCount(attendedUnits, totalUnits, minPercent = MIN_ATTENDANCE_PERCENT) {
  if (totalUnits <= 0) return 0;
  // Solve (attendedUnits) / (totalUnits + b) >= minPercent / 100
  const maxTotal = Math.floor((attendedUnits * 100) / minPercent);
  return Math.max(0, maxTotal - totalUnits);
}

export function computeSubjectStats(timetable, attendance, subjectId, now = new Date(), tracking = null, preferences = {}) {
  let verified = 0;
  let unverified = 0;
  let absent = 0;
  let cancelled = 0;

  if (timetable || attendance?.history) {
    for (const dateIso of statsDates(timetable, attendance, now, tracking)) {
      const entries = statsEntries(timetable, attendance, dateIso);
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

  const attended = verified + (preferences.treatUnverifiedAsPresent !== false ? unverified : 0);
  const total = verified + unverified + absent;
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

export function computeSemesterStats(timetable, attendance, now = new Date(), tracking = null, preferences = {}) {
  let verifiedDays = 0;
  let unverifiedDays = 0;
  let absentDays = 0;

  if (timetable || attendance?.history) {
    for (const dateIso of statsDates(timetable, attendance, now, tracking)) {
      const entries = statsEntries(timetable, attendance, dateIso);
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

  const attendedDays = verifiedDays + (preferences.treatUnverifiedAsPresent !== false ? unverifiedDays : 0);
  const totalDays = verifiedDays + unverifiedDays + absentDays;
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

export function getTodaySchedule(timetable, attendance, now = new Date(), tracking = null) {
  if (!timetable) return [];
  const todayIso = localDateIso(now);
  if (!isTrackingDate(todayIso, tracking)) return [];
  const dayName = dayNameFromIso(todayIso);
  const history = attendance?.history?.[todayIso];
  const classes = (history || []).map(item => ({
    ...item, status: resolveClassStatus(item.entry, todayIso, attendance, now),
  }));
  const entries = DAYS.includes(dayName) ? timetable.days[dayName] || [] : [];

  for (const entry of entries) {
    if (classes.some(item => item.entry.id === entry.id)) continue;
    const status = resolveClassStatus(entry, todayIso, attendance, now);
    // A captured day uses the same elapsed identities as statistics. New
    // timetable entries only describe upcoming occurrences on that day.
    if (history && status !== 'pending') continue;
    const subject = timetable.subjects.find(item => item.id === entry.subjectId);
    classes.push({ entry, subject, status });
  }
  return classes.sort((a, b) => minutes(a.entry.start) - minutes(b.entry.start));
}

export function selectOverviewTarget(timetable, now = new Date(), tracking = null, attendance = null) {
  if (!timetable) return { mode: 'preview' };
  const todayIso = localDateIso(now);
  if (!isTrackingDate(todayIso, tracking)) return { mode: 'semester', status: 'semester' };
  const classes = getTodaySchedule(timetable, attendance, now, tracking);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const current = classes.find(
    ({ entry }) => minutes(entry.start) <= nowMinutes && nowMinutes < minutes(entry.end),
  );
  if (current) {
    return { mode: 'subject', status: 'current', entry: current.entry, subject: current.subject };
  }

  const next = classes.find(({ entry }) => nowMinutes < minutes(entry.start));
  if (next) {
    return { mode: 'subject', status: 'next', entry: next.entry, subject: next.subject };
  }

  return { mode: 'semester', status: 'semester' };
}
