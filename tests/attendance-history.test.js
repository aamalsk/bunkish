import assert from 'node:assert/strict';
import test from 'node:test';
import { DAYS } from '../src/scripts/timetable/model.js';
import { captureAttendanceHistory, newAttendance, getHistoricalClasses, markClassAttendance,
  computeSubjectStats, computeSemesterStats, attendanceHistoryDates, validateAttendance,
  getTodaySchedule, resolveClassStatus, selectOverviewTarget, validateTracking } from '../src/scripts/attendance/model.js';
import { renderManagement } from '../src/scripts/attendance/management-render.js';

function schedule() {
  const days = Object.fromEntries(DAYS.map(day => [day, []]));
  days.Wednesday = [
    { id: 'a', subjectId: 'math', start: '09:00', end: '10:00' },
    { id: 'b', subjectId: 'math', start: '13:00', end: '14:00' },
  ];
  return { days, subjects: [{ id: 'math', name: 'Mathematics', icon: 'sigma' }], savedAt: '2026-12-02T00:00:00Z' };
}

test('automatic history freezes repeated classes and statistics through timetable removal and reload', () => {
  const timetable = schedule();
  const now = new Date(2026, 11, 2, 16);
  let attendance = captureAttendanceHistory(timetable, null, now);
  assert.deepEqual(attendanceHistoryDates(attendance), ['2026-12-02']);
  assert.equal(getHistoricalClasses(attendance, '2026-12-02').length, 2);
  attendance = markClassAttendance(attendance, '2026-12-02', 'a', 'cancelled', now);
  timetable.days.Wednesday = [];
  timetable.subjects = [];
  attendance = captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(attendance)), new Date(2026, 11, 3, 16));
  const classes = getHistoricalClasses(attendance, '2026-12-02');
  assert.deepEqual(classes.map(item => item.subject.name), ['Mathematics', 'Mathematics']);
  assert.deepEqual(classes.map(item => item.status), ['cancelled', 'unverified']);
  assert.equal(computeSubjectStats(timetable, attendance, 'math', now).total, 1);
  assert.equal(computeSemesterStats(timetable, attendance, now).totalDays, .5);
  assert.deepEqual(captureAttendanceHistory(timetable, attendance, now), attendance);
});

test('pending classes do not create history until started or manually marked', () => {
  const timetable = schedule();
  const now = new Date(2026, 11, 2, 8);
  let attendance = captureAttendanceHistory(timetable, null, now);
  assert.deepEqual(attendanceHistoryDates(attendance), []);
  attendance = markClassAttendance(attendance, '2026-12-02', 'b', 'absent', now);
  attendance = captureAttendanceHistory(timetable, attendance, now);
  assert.equal(getHistoricalClasses(attendance, '2026-12-02')[0].entry.id, 'b');
  attendance = captureAttendanceHistory(timetable, attendance, new Date(2026, 11, 2, 10));
  assert.equal(getHistoricalClasses(attendance, '2026-12-02').length, 2);
});

test('orphan records remain editable without fabricating class details', () => {
  let attendance = newAttendance('2025-01-01');
  attendance.records = { '2025-01-01': { missing: 'absent' } };
  attendance.history = { '2025-01-01': [] };
  assert.equal(getHistoricalClasses(attendance, '2025-01-01')[0].entry.start, undefined);
  attendance = markClassAttendance(attendance, '2025-01-01', 'missing', 'unverified');
  assert.deepEqual(attendanceHistoryDates(attendance), ['2025-01-01']);
  assert.equal(getHistoricalClasses(attendance, '2025-01-01')[0].status, 'unverified');
  assert.throws(() => validateAttendance({ ...attendance, history: { '2025-01-01': [{ entry: {} }] } }));
});

test('records predating the saved timetable never borrow its class details', () => {
  const timetable = schedule();
  let attendance = newAttendance('2026-11-25');
  attendance = markClassAttendance(attendance, '2026-11-25', 'a', 'absent');
  attendance = captureAttendanceHistory(timetable, attendance, new Date(2026, 11, 2, 16));
  const older = getHistoricalClasses(attendance, '2026-11-25');
  assert.equal(older.length, 1);
  assert.equal(older[0].subject.name, 'Historical class');
  assert.equal(older[0].entry.start, undefined);
  assert.equal(older[0].status, 'absent');
});

test('classes finish automatic tracking across midnight while the app is closed', () => {
  const timetable = schedule();
  const morning = captureAttendanceHistory(timetable, null, new Date(2026, 11, 2, 10));
  assert.equal(getHistoricalClasses(morning, '2026-12-02').length, 1);
  assert.equal(morning.historyPending['2026-12-02'].length, 1);
  const restarted = captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(morning)), new Date(2026, 11, 3, 8));
  assert.equal(getHistoricalClasses(restarted, '2026-12-02').length, 2);
  assert.equal(restarted.historyPending['2026-12-02'], undefined);
  assert.equal(computeSubjectStats(timetable, restarted, 'math', new Date(2026, 11, 3, 8)).total, 2);
});

test('revisiting a completed semester years later does not invent attendance or inflate safe leave', () => {
  const timetable = schedule();
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-09' };
  const ended = new Date(2026, 11, 9, 16);
  let attendance = captureAttendanceHistory(timetable, null, ended, tracking);
  attendance = markClassAttendance(attendance, '2026-12-02', 'a', 'absent', ended);
  const subject = computeSubjectStats(timetable, attendance, 'math', ended, tracking);
  const semester = computeSemesterStats(timetable, attendance, ended, tracking);
  const reopenedApp = new Date(2030, 11, 11, 16);
  const revisited = captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(attendance)), reopenedApp, tracking);
  assert.deepEqual(attendanceHistoryDates(revisited), ['2026-12-02', '2026-12-09']);
  assert.deepEqual(revisited, attendance);
  assert.deepEqual(computeSubjectStats(timetable, revisited, 'math', reopenedApp, tracking), subject);
  assert.deepEqual(computeSemesterStats(timetable, revisited, reopenedApp, tracking), semester);
});

test('tracking dates are inclusive and constrain uncaptured statistics and today’s classes', () => {
  const timetable = schedule();
  const tracking = { startedOn: '2026-12-09', endedOn: '2026-12-16' };
  const attendance = newAttendance('2026-12-02');
  const later = new Date(2026, 11, 23, 10);
  // Verify calculations before history capture as well as after it.
  assert.equal(computeSubjectStats(timetable, attendance, 'math', later, tracking).total, 4);
  assert.equal(computeSemesterStats(timetable, attendance, later, tracking).totalDays, 2);
  const captured = captureAttendanceHistory(timetable, attendance, later, tracking);
  assert.deepEqual(attendanceHistoryDates(captured), ['2026-12-09', '2026-12-16']);
  assert.deepEqual(captured.historyPending, {});
  assert.deepEqual(computeSubjectStats(timetable, captured, 'math', later, tracking),
    computeSubjectStats(timetable, attendance, 'math', later, tracking));
  for (const day of [2, 23]) {
    const now = new Date(2026, 11, day, 10);
    assert.deepEqual(getTodaySchedule(timetable, captured, now, tracking), []);
    assert.equal(selectOverviewTarget(timetable, now, tracking).mode, 'semester');
    assert.equal(resolveClassStatus(timetable.days.Wednesday[0], `2026-12-${day === 2 ? '02' : day}`, captured, now, tracking), 'untracked');
  }
  for (const day of [9, 16]) assert.equal(getTodaySchedule(timetable, captured, new Date(2026, 11, day, 10), tracking).length, 2);
});

test('ending retroactively preserves all saved statuses, history and pending snapshots outside the dates', () => {
  const timetable = schedule();
  const now = new Date(2026, 11, 16, 10);
  let attendance = captureAttendanceHistory(timetable, newAttendance('2026-12-02'), now);
  for (const [date, id, status] of [
    ['2026-12-02', 'a', 'verified'], ['2026-12-02', 'b', 'absent'],
    ['2026-12-09', 'a', 'cancelled'], ['2026-12-16', 'a', 'verified'],
  ]) attendance = markClassAttendance(attendance, date, id, status, now);
  const original = structuredClone(attendance);
  const tracking = { startedOn: '2026-12-09', endedOn: '2026-12-09' };
  const captured = captureAttendanceHistory(timetable, attendance, new Date(2030, 11, 11, 16), tracking);
  assert.deepEqual(captured, original);
  assert.deepEqual(attendance, original);
  assert.deepEqual(attendanceHistoryDates(captured), ['2026-12-02', '2026-12-09', '2026-12-16']);
  assert.match(renderManagement(captured, '2026-12-16', tracking), /outside this semester’s tracking dates/);
  const stats = computeSubjectStats(timetable, captured, 'math', now, tracking);
  assert.equal(stats.cancelled, 1);
  assert.equal(stats.unverified, 1);
  assert.equal(stats.total, 1);
  assert.equal(stats.verified, 0);
  assert.equal(stats.absent, 0);
  assert.equal(computeSemesterStats(null, captured, now, tracking).totalDays, .5);
});

test('pending classes on the inclusive end date finish after restart without tracking later dates', () => {
  const timetable = schedule();
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-02' };
  const morning = captureAttendanceHistory(timetable, null, new Date(2026, 11, 2, 10), tracking);
  assert.equal(morning.historyPending['2026-12-02'].length, 1);
  const restarted = captureAttendanceHistory(null, JSON.parse(JSON.stringify(morning)), new Date(2030, 11, 11, 16), tracking);
  assert.equal(getHistoricalClasses(restarted, '2026-12-02').length, 2);
  assert.deepEqual(restarted.historyPending, {});
  assert.deepEqual(attendanceHistoryDates(restarted), ['2026-12-02']);
});

test('open semesters still catch up across long inactivity and reopening removes only the end boundary', () => {
  const timetable = schedule();
  const now = new Date(2027, 11, 1, 16);
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-09' };
  let attendance = captureAttendanceHistory(timetable, null, new Date(2026, 11, 9, 16), tracking);
  attendance = markClassAttendance(attendance, '2026-12-02', 'a', 'verified');
  const reopened = { ...tracking, endedOn: null };
  const actual = captureAttendanceHistory(timetable, attendance, now, reopened);
  const expected = captureAttendanceHistory(timetable, attendance, now);
  assert.deepEqual(actual, expected);
  assert.ok(attendanceHistoryDates(actual).length > 50);
  assert.equal(actual.records['2026-12-02'].a, 'verified');
  assert.deepEqual(computeSubjectStats(timetable, actual, 'math', now, reopened), computeSubjectStats(timetable, expected, 'math', now));
  assert.deepEqual(computeSemesterStats(timetable, actual, now, reopened), computeSemesterStats(timetable, expected, now));
});

test('tracking validation rejects invalid dates and inverted ranges', () => {
  for (const value of [null, {}, { startedOn: '2026-02-30', endedOn: null },
    { startedOn: '2026-12-02' }, { startedOn: '2026-12-02', endedOn: '2026-12-01' },
    { startedOn: '2026-12-02', endedOn: 'invalid' }]) assert.throws(() => validateTracking(value));
});
