import assert from 'node:assert/strict';
import test from 'node:test';
import { DAYS } from '../src/scripts/timetable/model.js';
import { captureAttendanceHistory, newAttendance, getHistoricalClasses, markClassAttendance,
  computeSubjectStats, computeSemesterStats, attendanceHistoryDates, validateAttendance } from '../src/scripts/attendance/model.js';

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

test('legacy orphan records remain editable without fabricating class details', () => {
  let attendance = newAttendance('2025-01-01');
  attendance.records = { '2025-01-01': { missing: 'absent' } };
  attendance.history = { '2025-01-01': [] };
  assert.equal(getHistoricalClasses(attendance, '2025-01-01')[0].entry.start, undefined);
  attendance = markClassAttendance(attendance, '2025-01-01', 'missing', 'unverified');
  assert.deepEqual(attendanceHistoryDates(attendance), ['2025-01-01']);
  assert.equal(getHistoricalClasses(attendance, '2025-01-01')[0].status, 'unverified');
  assert.throws(() => validateAttendance({ ...attendance, history: { '2025-01-01': [{ entry: {} }] } }));
});

test('legacy records predating the saved timetable never borrow its class details', () => {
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
