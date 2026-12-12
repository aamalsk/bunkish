import assert from 'node:assert/strict';
import test from 'node:test';
import { DAYS } from '../src/scripts/timetable/model.js';
import {
  ATTENDANCE_SCHEMA_VERSION,
  computeSemesterStats,
  computeSubjectStats,
  getTodaySchedule,
  markClassAttendance,
  newAttendance,
  resolveClassStatus,
  safeBunkCount,
  selectOverviewTarget,
  validateAttendance,
} from '../src/scripts/attendance/model.js';

function sampleTimetable() {
  const days = Object.fromEntries(DAYS.map(day => [day, []]));
  // 2026-12-02 is a Wednesday
  days.Wednesday = [
    { id: 'c-bc', subjectId: 's-bc', start: '10:00', end: '11:00' },
    { id: 'c-ec', subjectId: 's-ec', start: '11:10', end: '12:10' },
    { id: 'c-fp', subjectId: 's-fp', start: '12:20', end: '13:30' },
  ];
  return {
    schemaVersion: 1,
    subjects: [
      { id: 's-bc', name: 'Business Communication', icon: 'calendar-check' },
      { id: 's-ec', name: 'Economics', icon: 'chart' },
      { id: 's-fp', name: 'Fundamentals of programming', icon: 'code' },
    ],
    days,
    savedAt: '2026-12-02T08:00:00.000Z',
  };
}

test('selectOverviewTarget tracks current period, break-time next period, and post-day semester', () => {
  const timetable = sampleTimetable();

  const duringFirst = selectOverviewTarget(timetable, new Date(2026, 11, 2, 10, 30));
  assert.equal(duringFirst.mode, 'subject');
  assert.equal(duringFirst.status, 'current');
  assert.equal(duringFirst.subject.name, 'Business Communication');

  // Break from 11:00 to 11:09 shows next period (Economics)
  const duringBreak = selectOverviewTarget(timetable, new Date(2026, 11, 2, 11, 5));
  assert.equal(duringBreak.mode, 'subject');
  assert.equal(duringBreak.status, 'next');
  assert.equal(duringBreak.subject.name, 'Economics');

  const duringSecond = selectOverviewTarget(timetable, new Date(2026, 11, 2, 11, 45));
  assert.equal(duringSecond.mode, 'subject');
  assert.equal(duringSecond.status, 'current');
  assert.equal(duringSecond.subject.name, 'Economics');

  const afterDay = selectOverviewTarget(timetable, new Date(2026, 11, 2, 13, 30));
  assert.equal(afterDay.mode, 'semester');

  // Sunday has no classes -> semester overview
  const sunday = selectOverviewTarget(timetable, new Date(2026, 11, 6, 10, 30));
  assert.equal(sunday.mode, 'semester');
});

test('unverified classes auto-populate as attended and safe bunk uses 75% threshold', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 2, 11, 15); // 10:00 and 11:10 started; 12:20 pending
  let attendance = newAttendance('2026-12-02');

  const schedule = getTodaySchedule(timetable, attendance, now);
  assert.deepEqual(schedule.map(item => item.status), ['unverified', 'unverified', 'pending']);

  // Unverified counts as attended by default -> 100%
  const bcStats = computeSubjectStats(timetable, attendance, 's-bc', now);
  assert.equal(bcStats.verified, 0);
  assert.equal(bcStats.unverified, 1);
  assert.equal(bcStats.absent, 0);
  assert.equal(bcStats.percentage, 100);
  assert.equal(bcStats.safeLeaveClasses, 0); // 1/1 -> 1/2 would be 50% < 75%

  // Mark 4 consecutive classes verified -> can safely bunk 1 (4/5 = 80% >= 75%)
  assert.equal(safeBunkCount(4, 4, 75), 1);
  assert.equal(safeBunkCount(3, 4, 75), 0);
  assert.equal(safeBunkCount(2, 4, 75), 0);

  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'absent', now);
  const absentStats = computeSubjectStats(timetable, attendance, 's-bc', now);
  assert.equal(absentStats.absent, 1);
  assert.equal(absentStats.percentage, 0);
  assert.equal(absentStats.safe, false);

  // Resetting back to unverified removes override and restores time-based status
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'unverified', now);
  assert.equal(resolveClassStatus(timetable.days.Wednesday[0], '2026-12-02', attendance, now), 'unverified');
});

test('semester attendance deducts 0.5 days per missed session without double-counting', () => {
  const timetable = sampleTimetable();
  // Wednesday: 2 morning classes (10:00, 11:10) and 1 afternoon class (12:20)
  const endOfDay = new Date(2026, 11, 2, 16, 0);
  let attendance = newAttendance('2026-12-02');

  // Missing 1 morning class -> loses 0.5 days (0.5 attended, 0.5 absent out of 1.0)
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'absent', endOfDay);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-ec', 'verified', endOfDay);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-fp', 'verified', endOfDay);
  let sem = computeSemesterStats(timetable, attendance, endOfDay);
  assert.equal(sem.totalDays, 1);
  assert.equal(sem.attendedDays, 0.5);
  assert.equal(sem.absentDays, 0.5);
  assert.equal(sem.percentage, 50);

  // Missing BOTH morning classes still only deducts 0.5 days
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-ec', 'absent', endOfDay);
  sem = computeSemesterStats(timetable, attendance, endOfDay);
  assert.equal(sem.absentDays, 0.5);
  assert.equal(sem.attendedDays, 0.5);

  // Missing morning AND afternoon deducts 1.0 full day
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-fp', 'absent', endOfDay);
  sem = computeSemesterStats(timetable, attendance, endOfDay);
  assert.equal(sem.absentDays, 1);
  assert.equal(sem.attendedDays, 0);
  assert.equal(sem.percentage, 0);
});

test('validateAttendance rejects unsupported schema or invalid status', () => {
  assert.throws(() => validateAttendance({ schemaVersion: 99, startedOn: '2026-12-02', records: {}, updatedAt: null }));
  assert.throws(() => validateAttendance({
    schemaVersion: ATTENDANCE_SCHEMA_VERSION,
    startedOn: '2026-12-02',
    records: { '2026-12-02': { 'c-1': 'bogus' } },
    updatedAt: null,
  }));
});


test('cancelled classes persist as overrides, stay out of subject totals, and can be reset', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 2, 16);
  const original = newAttendance('2026-12-02');
  let attendance = markClassAttendance(original, '2026-12-02', 'c-bc', 'cancelled', now);
  assert.deepEqual(original.records, {});
  assert.equal(validateAttendance(attendance), attendance);
  assert.equal(getTodaySchedule(timetable, attendance, now)[0].status, 'cancelled');
  const stats = computeSubjectStats(timetable, attendance, 's-bc', now);
  assert.equal(stats.cancelled, 1);
  assert.equal(stats.total, 0);
  assert.equal(stats.attended, 0);
  assert.equal(stats.absent, 0);
  assert.equal(stats.unverified, 0);
  assert.equal(stats.percentage, 100);
  assert.equal(stats.safeLeaveClasses, 0);

  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'verified', now);
  assert.equal(computeSubjectStats(timetable, attendance, 's-bc', now).verified, 1);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'cancelled', now);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'unverified', now);
  assert.deepEqual(attendance.records, {});
  assert.equal(getTodaySchedule(timetable, attendance, now)[0].status, 'unverified');
});

test('semester statistics ignore cancelled classes within mixed and fully cancelled sessions', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 2, 16);
  let attendance = newAttendance('2026-12-02');
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'cancelled', now);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-ec', 'verified', now);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-fp', 'absent', now);
  let stats = computeSemesterStats(timetable, attendance, now);
  assert.equal(stats.verifiedDays, 0.5);
  assert.equal(stats.absentDays, 0.5);
  assert.equal(stats.percentage, 50);

  attendance = markClassAttendance(attendance, '2026-12-02', 'c-ec', 'cancelled', now);
  stats = computeSemesterStats(timetable, attendance, now);
  assert.equal(stats.verifiedDays, 0);
  assert.equal(stats.totalDays, 0.5);
  assert.equal(stats.percentage, 0);

  attendance = markClassAttendance(attendance, '2026-12-02', 'c-fp', 'cancelled', now);
  stats = computeSemesterStats(timetable, attendance, now);
  assert.equal(stats.totalDays, 0);
  assert.equal(stats.percentage, 100);
  assert.equal(stats.safeLeaveDays, 0);
});

test('unverified preference recalculates subject and half-day attendance without changing statuses', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 2, 14);
  const attendance = markClassAttendance(newAttendance('2026-12-02'), '2026-12-02', 'c-bc', 'verified', now);
  const before = structuredClone(attendance);
  const off = { treatUnverifiedAsPresent: false };
  const subjectOn = computeSubjectStats(timetable, attendance, 's-ec', now);
  const subjectOff = computeSubjectStats(timetable, attendance, 's-ec', now, null, off);
  assert.equal(subjectOn.percentage, 100);
  assert.equal(subjectOff.percentage, 0);
  assert.equal(subjectOff.unverified, 1);
  assert.equal(subjectOff.absent, 0);
  assert.equal(subjectOff.total, 1);
  assert.equal(subjectOff.attended, 0);
  assert.equal(subjectOff.safe, false);
  const semesterOn = computeSemesterStats(timetable, attendance, now);
  const semesterOff = computeSemesterStats(timetable, attendance, now, null, off);
  assert.equal(semesterOn.percentage, 100);
  assert.equal(semesterOff.percentage, 0);
  assert.equal(semesterOff.unverifiedDays, 1);
  assert.equal(semesterOff.totalDays, 1);
  assert.equal(semesterOff.absentDays, 0);
  assert.equal(semesterOff.safeLeaveDays, 0);
  // One unverified class makes the mixed morning session unverified.
  assert.equal(semesterOff.verifiedDays, 0);
  assert.deepEqual(attendance, before);
  assert.deepEqual(computeSemesterStats(timetable, attendance, now, null, { treatUnverifiedAsPresent: true }), semesterOn);
});

test('unverified preference preserves cancelled exclusions, tracking bounds and empty totals', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 2, 14);
  let attendance = newAttendance('2026-12-02');
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-bc', 'cancelled', now);
  attendance = markClassAttendance(attendance, '2026-12-02', 'c-ec', 'absent', now);
  const off = { treatUnverifiedAsPresent: false };
  assert.equal(computeSubjectStats(timetable, attendance, 's-bc', now, null, off).total, 0);
  const stats = computeSemesterStats(timetable, attendance, now, null, off);
  assert.equal(stats.absentDays, 0.5);
  assert.equal(stats.unverifiedDays, 0.5);
  assert.equal(stats.percentage, 0);
  const future = { startedOn: '2026-12-03', endedOn: null };
  assert.equal(computeSemesterStats(timetable, attendance, now, future, off).totalDays, 0);
  assert.equal(computeSemesterStats(timetable, attendance, now, future, off).percentage, 100);
});

test('unverified preference changes safe bunk recommendations for subjects and semester', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 23, 14);
  const attendance = newAttendance('2026-12-02');
  const off = { treatUnverifiedAsPresent: false };
  const subject = computeSubjectStats(timetable, attendance, 's-bc', now);
  assert.equal(subject.unverified, 4);
  assert.equal(subject.safeLeaveClasses, 1);
  assert.equal(computeSubjectStats(timetable, attendance, 's-bc', now, null, off).safeLeaveClasses, 0);
  assert.equal(computeSemesterStats(timetable, attendance, now).safeLeaveDays, 1);
  assert.equal(computeSemesterStats(timetable, attendance, now, null, off).safeLeaveDays, 0);
});

test('disabling unverified preserves verified credit and the 75 percent threshold', () => {
  const timetable = sampleTimetable();
  const now = new Date(2026, 11, 23, 14);
  let attendance = newAttendance('2026-12-02');
  for (const date of ['2026-12-02', '2026-12-09', '2026-12-16']) {
    for (const id of ['c-bc', 'c-ec', 'c-fp']) attendance = markClassAttendance(attendance, date, id, 'verified', now);
  }
  const off = { treatUnverifiedAsPresent: false };
  const subject = computeSubjectStats(timetable, attendance, 's-bc', now, null, off);
  assert.equal(subject.percentage, 75);
  assert.equal(subject.attended, 3);
  assert.equal(subject.total, 4);
  assert.equal(subject.safe, true);
  assert.equal(subject.safeLeaveClasses, 0);
  const semester = computeSemesterStats(timetable, attendance, now, null, off);
  assert.equal(semester.percentage, 75);
  assert.equal(semester.attendedDays, 3);
  assert.equal(semester.totalDays, 4);
  assert.equal(semester.safe, true);
  assert.equal(semester.safeLeaveDays, 0);
});
