import assert from 'node:assert/strict';
import test from 'node:test';
import { DAYS, ICONS, copyDay } from '../src/scripts/timetable/model.js';
import { captureAttendanceHistory, reconcileAttendanceHistory, newAttendance, getHistoricalClasses, markClassAttendance,
  computeSubjectStats, computeSemesterStats, attendanceHistoryDates, validateAttendance,
  getTodaySchedule, resolveClassStatus, selectOverviewTarget, validateTracking,
  localDateIso, parseIsoDate, addDaysIso } from '../src/scripts/attendance/model.js';
import { renderManagement } from '../src/scripts/attendance/management-render.js';

function schedule() {
  const days = Object.fromEntries(DAYS.map(day => [day, []]));
  days.Wednesday = [
    { id: 'a', subjectId: 'math', start: '09:00', end: '10:00' },
    { id: 'b', subjectId: 'math', start: '13:00', end: '14:00' },
  ];
  return { days, subjects: [{ id: 'math', name: 'Mathematics', icon: 'sigma' }], savedAt: '2026-12-02T00:00:00Z' };
}

test('accepted calendar years retain four digits through local formatting and day arithmetic', () => {
  for (let year = 100; year <= 9999; year++) {
    const prefix = String(year).padStart(4, '0');
    const iso = `${prefix}-01-01`;
    assert.equal(localDateIso(parseIsoDate(iso)), iso);
    assert.equal(addDaysIso(iso, 1), `${prefix}-01-02`);
  }
  for (const [date, next] of [
    ['0100-02-28', '0100-03-01'], ['0400-02-28', '0400-02-29'],
    ['0999-12-31', '1000-01-01'], ['1900-02-28', '1900-03-01'],
    ['2000-02-28', '2000-02-29'], ['2026-12-31', '2027-01-01'],
  ]) {
    assert.equal(addDaysIso(date, 1), next);
    assert.equal(addDaysIso(next, -1), date);
  }
});

test('date parsing and arithmetic keep the existing supported range and canonical string format', () => {
  for (const date of ['0000-01-01', '0099-12-31', '10000-01-01', '100-01-01', '0100-02-29',
    '2026-12-02\n', ['2026-12-02'], null]) {
    assert.throws(() => parseIsoDate(date), /Invalid attendance date/);
  }
  assert.throws(() => addDaysIso('0100-01-01', -1), /Invalid attendance date/);
  assert.throws(() => addDaysIso('9999-12-31', 1), /Invalid attendance date/);
});

for (const [start, end] of [
  ['0100-01-01', '0100-01-03'], ['0999-12-30', '1000-01-02'],
  ['2026-12-02', '2026-12-04'], ['9999-12-29', '9999-12-31'],
]) {
  test(`tracking ${start} through ${end} captures every date and agrees with uncaptured statistics`, () => {
    const timetable = schedule();
    for (const day of DAYS) timetable.days[day] = [{ id: `class-${day}`, subjectId: 'math', start: '09:00', end: '10:00' }];
    const first = parseIsoDate(start);
    first.setHours(8);
    timetable.savedAt = first.toISOString();
    const now = parseIsoDate(end);
    now.setHours(16);
    const tracking = validateTracking({ startedOn: start, endedOn: end });
    const attendance = newAttendance(start);
    // Independently enumerate the local calendar rather than using the helper under test.
    const expected = [];
    let expectedClasses = 0;
    for (const date = new Date(first); date <= now; date.setDate(date.getDate() + 1)) {
      expected.push(`${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
      if (date.getDay() !== 0) expectedClasses++;
    }
    const subjectStats = computeSubjectStats(timetable, attendance, 'math', now, tracking);
    const semesterStats = computeSemesterStats(timetable, attendance, now, tracking);
    const captured = captureAttendanceHistory(timetable, attendance, now, tracking);
    assert.deepEqual(Object.keys(captured.history), expected);
    assert.equal(subjectStats.total, expectedClasses);
    assert.equal(semesterStats.totalDays, expectedClasses * .5);
    assert.deepEqual(computeSubjectStats(timetable, captured, 'math', now, tracking), subjectStats);
    assert.deepEqual(computeSemesterStats(timetable, captured, now, tracking), semesterStats);
    assert.deepEqual(captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(captured)), now, tracking), captured);
    const date = attendanceHistoryDates(captured)[0];
    const marked = markClassAttendance(captured, date, captured.history[date][0].entry.id, 'absent', now);
    assert.equal(computeSubjectStats(timetable, marked, 'math', now, tracking).absent, 1);
    assert.equal(computeSubjectStats(timetable, marked, 'math', now, tracking).total, expectedClasses);
    assert.doesNotThrow(() => renderManagement(marked, date, tracking));
  });
}

test('historical validation preserves every supported icon in elapsed and pending snapshots', () => {
  for (const icon of ICONS) {
    const attendance = newAttendance('2026-12-02');
    for (const field of ['history', 'historyPending']) attendance[field] = {
      '2026-12-02': [{ entry: schedule().days.Wednesday[0], subject: { ...schedule().subjects[0], icon } }],
    };
    const before = structuredClone(attendance);
    assert.equal(validateAttendance(attendance), attendance);
    assert.deepEqual(attendance, before, 'Valid historical data must not be normalized or rewritten');
  }
});

for (const field of ['history', 'historyPending']) {
  for (const time of ['start', 'end']) {
    test(`${field} rejects non-string historical ${time} values before consumers split them`, () => {
      for (const value of [['09:00'], [], null, 900, {}, '24:00', '09:60', '9:00', '09:00\n']) {
        const attendance = newAttendance('2026-12-02');
        const item = { entry: schedule().days.Wednesday[0], subject: schedule().subjects[0] };
        item.entry[time] = value;
        attendance[field] = { '2026-12-02': [item] };
        const before = structuredClone(attendance);
        assert.throws(() => validateAttendance(attendance), /Invalid historical class/);
        assert.deepEqual(attendance, before);
      }
    });
  }

  test(`${field} rejects malformed snapshot shapes and non-string identifiers`, () => {
    for (const change of [
      () => null, () => [], item => ({ ...item, entry: null }), item => ({ ...item, subject: [] }),
      item => ({ ...item, entry: { ...item.entry, id: 42 } }),
      item => ({ ...item, entry: { ...item.entry, subjectId: 42 }, subject: { ...item.subject, id: 42 } }),
      item => ({ ...item, entry: { ...item.entry, start: '10:00', end: '09:00' } }),
      item => ({ ...item, entry: { ...item.entry, end: item.entry.start } }),
    ]) {
      const attendance = newAttendance('2026-12-02');
      attendance[field] = { '2026-12-02': [change({ entry: schedule().days.Wednesday[0], subject: schedule().subjects[0] })] };
      const before = structuredClone(attendance);
      assert.throws(() => validateAttendance(attendance), /Invalid historical class/);
      assert.deepEqual(attendance, before);
    }
  });

  test(`${field} rejects unsupported historical icons without changing attendance`, () => {
    // Only inert text and HTML metacharacters, never executable markup.
    for (const icon of ['', 'unknown-icon', `sigma" & < > '`, null, 42, ['sigma'], {}]) {
      const attendance = newAttendance('2026-12-02');
      attendance[field] = {
        '2026-12-02': [{ entry: schedule().days.Wednesday[0], subject: { ...schedule().subjects[0], icon } }],
      };
      const before = structuredClone(attendance);
      assert.throws(() => validateAttendance(attendance), /Invalid historical class/);
      assert.deepEqual(attendance, before, 'Rejection must preserve the original data');
    }
  });
}

test('repeated same-day copies preserve elapsed absences and only replace future occurrences', () => {
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-02' };
  for (const hour of [9, 10, 16]) {
    const now = new Date(2026, 11, 2, hour);
    let timetable = schedule();
    timetable.days.Thursday = timetable.days.Wednesday.map(entry => ({ ...entry, id: `source-${entry.id}` }));
    let attendance = markClassAttendance(captureAttendanceHistory(timetable, null, now, tracking), '2026-12-02', 'a', 'absent', now);
    const before = computeSubjectStats(timetable, attendance, 'math', now, tracking);
    for (let repeat = 0; repeat < 3; repeat++) {
      const edited = structuredClone(timetable);
      copyDay(edited, 'Thursday', ['Wednesday']);
      edited.savedAt = now.toISOString();
      attendance = reconcileAttendanceHistory(timetable, edited, attendance, now, tracking);
      assert.deepEqual(computeSubjectStats(edited, attendance, 'math', now, tracking), before);
      assert.deepEqual(getHistoricalClasses(attendance, '2026-12-02').map(item => item.entry.id), hour < 13 ? ['a'] : ['a', 'b']);
      attendance = captureAttendanceHistory(edited, JSON.parse(JSON.stringify(attendance)), now, tracking);
      assert.deepEqual(computeSubjectStats(edited, attendance, 'math', now, tracking), before);
      timetable = edited;
    }
    const tomorrow = new Date(2026, 11, 3, 8);
    const restarted = captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(attendance)), tomorrow, tracking);
    const classes = getHistoricalClasses(restarted, '2026-12-02');
    assert.deepEqual(classes.map(item => item.entry.id), ['a', hour < 13 ? timetable.days.Wednesday[1].id : 'b']);
    assert.equal(classes[0].status, 'absent');
    const stats = computeSubjectStats(timetable, restarted, 'math', tomorrow, tracking);
    assert.equal(stats.total, 2);
    assert.equal(stats.percentage, 50);
    assert.equal(stats.safeLeaveClasses, 0);
    const nextWeek = captureAttendanceHistory(timetable, restarted, new Date(2026, 11, 9, 16), { startedOn: '2026-12-09', endedOn: null });
    assert.deepEqual(getHistoricalClasses(nextWeek, '2026-12-09').map(item => item.entry.id), timetable.days.Wednesday.map(entry => entry.id));
  }
});

test('replacement slots with different subjects or past times never invent elapsed occurrences', () => {
  const previous = schedule();
  const now = new Date(2026, 11, 2, 10);
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-02' };
  const base = markClassAttendance(captureAttendanceHistory(previous, null, now, tracking), '2026-12-02', 'a', 'absent', now);
  const edited = structuredClone(previous);
  edited.subjects.push({ id: 'physics', name: 'Physics', icon: 'code' });
  edited.days.Wednesday = [{ id: 'replacement', subjectId: 'physics', start: '08:00', end: '09:00' }];
  edited.savedAt = now.toISOString();
  const reconciled = reconcileAttendanceHistory(previous, edited, base, now, tracking);
  const restarted = captureAttendanceHistory(edited, JSON.parse(JSON.stringify(reconciled)), new Date(2026, 11, 3, 8), tracking);
  assert.deepEqual(getHistoricalClasses(restarted, '2026-12-02'), getHistoricalClasses(base, '2026-12-02'));
  assert.equal(computeSubjectStats(edited, restarted, 'physics', now, tracking).total, 0);
  assert.equal(computeSubjectStats(edited, restarted, 'math', now, tracking).percentage, 0);
});

test('today and its overview use frozen elapsed identities while future classes use revised details', () => {
  const previous = schedule();
  const now = new Date(2026, 11, 2, 9, 30);
  const tracking = { startedOn: '2026-12-02', endedOn: null };
  const base = captureAttendanceHistory(previous, null, now, tracking);
  for (const change of ['reassign', 'rename', 'remove-subject', 'reschedule', 'remove-day']) {
    const edited = structuredClone(previous);
    edited.subjects.push({ id: 'physics', name: 'Physics', icon: 'code' });
    edited.days.Wednesday[1].subjectId = 'physics';
    if (change === 'reassign') edited.days.Wednesday[0].subjectId = 'physics';
    if (change === 'rename') Object.assign(edited.subjects[0], { name: 'Renamed', icon: 'database' });
    if (change === 'remove-subject') { edited.subjects.shift(); edited.days.Wednesday.shift(); }
    if (change === 'reschedule') Object.assign(edited.days.Wednesday[0], { start: '15:00', end: '16:00' });
    if (change === 'remove-day') edited.days.Wednesday = [];
    edited.savedAt = now.toISOString();
    const attendance = reconcileAttendanceHistory(previous, edited, base, now, tracking);
    const original = structuredClone(attendance);
    const today = getTodaySchedule(edited, attendance, now, tracking);
    assert.deepEqual(today[0], { ...base.history['2026-12-02'][0], status: 'unverified' }, change);
    assert.equal(today.length, change === 'remove-day' ? 1 : 2, change);
    if (today.length > 1) assert.equal(today[1].subject.id, 'physics', change);
    const target = selectOverviewTarget(edited, now, tracking, attendance);
    assert.equal(target.status, 'current', change);
    assert.deepEqual(target.entry, today[0].entry, change);
    assert.deepEqual(target.subject, today[0].subject, change);
    assert.deepEqual(attendance, original, 'Display selection must not mutate history');
  }
});

test('today excludes retroactive replacement IDs but displays future replacements and the revised next week', () => {
  const previous = schedule();
  const now = new Date(2026, 11, 2, 10);
  const base = captureAttendanceHistory(previous, null, now);
  const edited = structuredClone(previous);
  edited.days.Thursday = edited.days.Wednesday.map(entry => ({ ...entry, id: `source-${entry.id}` }));
  copyDay(edited, 'Thursday', ['Wednesday']);
  const attendance = reconcileAttendanceHistory(previous, edited, base, now);
  assert.deepEqual(getTodaySchedule(edited, attendance, now).map(item => item.entry.id), ['a', edited.days.Wednesday[1].id]);
  const nextWeek = new Date(2026, 11, 9, 16);
  const restarted = captureAttendanceHistory(edited, JSON.parse(JSON.stringify(attendance)), nextWeek);
  assert.deepEqual(getTodaySchedule(edited, restarted, nextWeek).map(item => item.entry.id), edited.days.Wednesday.map(entry => entry.id));
});

test('timetable reconciliation preserves elapsed history and replaces future snapshots', () => {
  const previous = schedule();
  previous.savedAt = new Date(2026, 10, 25, 8).toISOString();
  const morning = new Date(2026, 11, 2, 8);
  const saveTime = new Date(2026, 11, 2, 10);
  const tracking = { startedOn: '2026-11-25', endedOn: null };
  const base = markClassAttendance(captureAttendanceHistory(previous, null, morning, tracking), '2026-11-25', 'a', 'verified', morning);
  const original = structuredClone(base);
  for (const change of ['remove', 'reschedule', 'move', 'remove-subject', 'clear']) {
    const edited = structuredClone(previous);
    edited.savedAt = saveTime.toISOString();
    if (change === 'remove') edited.days.Wednesday = [];
    if (change === 'reschedule') Object.assign(edited.days.Wednesday[1], { start: '15:00', end: '16:00' });
    if (change === 'move') { edited.days.Thursday = edited.days.Wednesday; edited.days.Wednesday = []; }
    if (change === 'remove-subject') { edited.subjects = []; edited.days.Wednesday = []; }
    const next = change === 'clear' ? null : edited;
    const reconciled = reconcileAttendanceHistory(previous, next, base, saveTime, tracking);
    assert.deepEqual(getHistoricalClasses(reconciled, '2026-11-25'), getHistoricalClasses(base, '2026-11-25'), change);
    assert.deepEqual(reconciled.records, base.records, change);
    assert.deepEqual(getHistoricalClasses(reconciled, '2026-12-02').map(item => item.entry.id), ['a'], change);
    assert.deepEqual(reconciled.historyPending['2026-12-02']?.map(item => item.entry.start) || [], change === 'reschedule' ? ['15:00'] : [], change);
    const restarted = captureAttendanceHistory(next, reconciled, new Date(2026, 11, 3, 8), tracking);
    assert.deepEqual(getHistoricalClasses(restarted, '2026-12-02').map(item => item.entry.id), change === 'reschedule' ? ['a', 'b'] : ['a'], change);
    assert.deepEqual(base, original, 'Reconciliation must not mutate the original attendance');
  }
});

test('timetable reconciliation leaves attendance outside semester boundaries unchanged', () => {
  const previous = schedule();
  const morning = new Date(2026, 11, 2, 8);
  const base = captureAttendanceHistory(previous, null, morning);
  for (const tracking of [
    { startedOn: '2026-12-03', endedOn: null },
    { startedOn: '2026-11-01', endedOn: '2026-12-01' },
  ]) {
    const reconciled = reconcileAttendanceHistory(previous, null, base, morning, tracking);
    assert.deepEqual(reconciled.history['2026-12-02'], base.history['2026-12-02']);
    assert.deepEqual(reconciled.historyPending, base.historyPending);
    assert.deepEqual(reconciled.records, base.records);
  }
  const tracking = { startedOn: '2026-12-02', endedOn: '2026-12-02' };
  const edited = { ...previous, days: { ...previous.days, Wednesday: [] } };
  const reconciled = reconcileAttendanceHistory(previous, edited, base, morning, tracking);
  const restarted = captureAttendanceHistory(edited, reconciled, new Date(2026, 11, 3, 8), tracking);
  assert.deepEqual(getHistoricalClasses(restarted, '2026-12-02'), []);
  assert.equal(computeSubjectStats(edited, restarted, 'math', new Date(2026, 11, 3, 8), tracking).total, 0);
});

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

test('resetting a prematurely marked upcoming class restores pending state across views and crosses start time', () => {
  const tracking = { startedOn: '2026-12-02', endedOn: null };
  const morning = new Date(2026, 11, 2, 9, 30); // a (09:00) elapsed, b (13:00) pending
  const resetAt = new Date(2026, 11, 2, 9, 40);
  const startedAt = new Date(2026, 11, 2, 13, 0);

  for (const status of ['verified', 'absent', 'cancelled']) {
    const timetable = schedule();
    let attendance = captureAttendanceHistory(timetable, null, morning, tracking);
    attendance = markClassAttendance(attendance, '2026-12-02', 'b', status, morning);
    attendance = captureAttendanceHistory(timetable, attendance, morning, tracking);
    assert.deepEqual(getHistoricalClasses(attendance, '2026-12-02', morning).map(item => [item.entry.id, item.status]),
      [['a', 'unverified'], ['b', status]], status);

    attendance = markClassAttendance(attendance, '2026-12-02', 'b', 'unverified', resetAt);
    attendance = captureAttendanceHistory(timetable, attendance, resetAt, tracking);
    assert.equal(attendance.records['2026-12-02'], undefined, status);
    assert.deepEqual(attendance.history['2026-12-02'].map(item => item.entry.id), ['a'], status);
    assert.deepEqual(attendance.historyPending['2026-12-02'].map(item => item.entry.id), ['b'], status);
    assert.deepEqual(getTodaySchedule(timetable, attendance, resetAt, tracking).map(item => [item.entry.id, item.status]),
      [['a', 'unverified'], ['b', 'pending']], status);
    assert.deepEqual(getHistoricalClasses(attendance, '2026-12-02', resetAt).map(item => [item.entry.id, item.status]),
      [['a', 'unverified']], status);
    assert.equal(computeSubjectStats(timetable, attendance, 'math', resetAt, tracking).total, 1, status);

    const matured = captureAttendanceHistory(timetable, JSON.parse(JSON.stringify(attendance)), startedAt, tracking);
    assert.deepEqual(getTodaySchedule(timetable, matured, startedAt, tracking).map(item => [item.entry.id, item.status]),
      [['a', 'unverified'], ['b', 'unverified']], status);
    assert.deepEqual(getHistoricalClasses(matured, '2026-12-02', startedAt).map(item => [item.entry.id, item.status]),
      [['a', 'unverified'], ['b', 'unverified']], status);
    assert.equal(matured.historyPending['2026-12-02'], undefined, status);
  }

  // Single upcoming class day leaves no history dates once reset before start time.
  const single = schedule();
  single.days.Wednesday = [single.days.Wednesday[1]];
  let singleAtt = captureAttendanceHistory(single, null, morning, tracking);
  singleAtt = captureAttendanceHistory(single, markClassAttendance(singleAtt, '2026-12-02', 'b', 'verified', morning), morning, tracking);
  assert.deepEqual(attendanceHistoryDates(singleAtt), ['2026-12-02']);
  singleAtt = captureAttendanceHistory(single, markClassAttendance(singleAtt, '2026-12-02', 'b', 'unverified', resetAt), resetAt, tracking);
  assert.deepEqual(attendanceHistoryDates(singleAtt), []);
  assert.deepEqual(getHistoricalClasses(singleAtt, '2026-12-02', resetAt), []);

  // Legacy unpruned pre-start entry in history still reports Pending rather than Unverified.
  const legacy = newAttendance('2026-12-02');
  legacy.history = { '2026-12-02': [{ entry: schedule().days.Wednesday[1], subject: schedule().subjects[0] }] };
  assert.equal(getHistoricalClasses(legacy, '2026-12-02', resetAt)[0].status, 'pending');
  assert.match(renderManagement(legacy, '2026-12-02', tracking, resetAt), /Pending/);
  assert.doesNotMatch(renderManagement(legacy, '2026-12-02', tracking, resetAt), /Unverified/);
});

test('pre-start removal or rescheduling after reset leaves no ghost occurrence while elapsed and marked classes stay immutable', () => {
  const tracking = { startedOn: '2026-12-02', endedOn: null };
  const at0930 = new Date(2026, 11, 2, 9, 30);
  const at0935 = new Date(2026, 11, 2, 9, 35);
  const at0940 = new Date(2026, 11, 2, 9, 40);
  const at1305 = new Date(2026, 11, 2, 13, 5);
  const at1500 = new Date(2026, 11, 2, 15, 0);

  // 1. Pre-start mark -> reset -> remove before 13:00 -> no ghost at 13:05.
  const previous = schedule();
  let removedAtt = captureAttendanceHistory(previous, null, at0930, tracking);
  removedAtt = captureAttendanceHistory(previous, markClassAttendance(removedAtt, '2026-12-02', 'b', 'verified', at0930), at0930, tracking);
  removedAtt = captureAttendanceHistory(previous, markClassAttendance(removedAtt, '2026-12-02', 'b', 'unverified', at0935), at0935, tracking);
  const withoutB = structuredClone(previous);
  withoutB.days.Wednesday = [withoutB.days.Wednesday[0]];
  withoutB.savedAt = at0940.toISOString();
  removedAtt = reconcileAttendanceHistory(previous, withoutB, removedAtt, at0940, tracking);
  const afterOldStart = captureAttendanceHistory(withoutB, JSON.parse(JSON.stringify(removedAtt)), at1305, tracking);
  assert.deepEqual(getTodaySchedule(withoutB, afterOldStart, at1305, tracking).map(item => item.entry.id), ['a']);
  assert.deepEqual(getHistoricalClasses(afterOldStart, '2026-12-02', at1305).map(item => item.entry.id), ['a']);
  assert.equal(computeSubjectStats(withoutB, afterOldStart, 'math', at1305, tracking).total, 1);

  // 2. Pre-start mark -> reset -> reschedule 13:00 to 15:00 -> pending at 13:05, unverified at 15:00.
  let movedAtt = captureAttendanceHistory(previous, null, at0930, tracking);
  movedAtt = captureAttendanceHistory(previous, markClassAttendance(movedAtt, '2026-12-02', 'b', 'absent', at0930), at0930, tracking);
  movedAtt = captureAttendanceHistory(previous, markClassAttendance(movedAtt, '2026-12-02', 'b', 'unverified', at0935), at0935, tracking);
  const moved = structuredClone(previous);
  Object.assign(moved.days.Wednesday[1], { start: '15:00', end: '16:00' });
  moved.savedAt = at0940.toISOString();
  movedAtt = reconcileAttendanceHistory(previous, moved, movedAtt, at0940, tracking);
  const atOld = captureAttendanceHistory(moved, JSON.parse(JSON.stringify(movedAtt)), at1305, tracking);
  assert.deepEqual(getTodaySchedule(moved, atOld, at1305, tracking).map(item => [item.entry.id, item.entry.start, item.status]),
    [['a', '09:00', 'unverified'], ['b', '15:00', 'pending']]);
  assert.deepEqual(getHistoricalClasses(atOld, '2026-12-02', at1305).map(item => item.entry.id), ['a']);
  assert.equal(computeSubjectStats(moved, atOld, 'math', at1305, tracking).total, 1);
  const atNew = captureAttendanceHistory(moved, JSON.parse(JSON.stringify(atOld)), at1500, tracking);
  assert.deepEqual(getHistoricalClasses(atNew, '2026-12-02', at1500).map(item => [item.entry.id, item.entry.start, item.status]),
    [['a', '09:00', 'unverified'], ['b', '15:00', 'unverified']]);
  assert.equal(computeSubjectStats(moved, atNew, 'math', at1500, tracking).total, 2);

  // 3. Explicitly marked upcoming class stays immutable through removal unless reset before start.
  let markedAtt = captureAttendanceHistory(previous, null, at0930, tracking);
  markedAtt = captureAttendanceHistory(previous, markClassAttendance(markedAtt, '2026-12-02', 'b', 'verified', at0930), at0930, tracking);
  const keptMarked = reconcileAttendanceHistory(previous, withoutB, markedAtt, at0940, tracking);
  assert.deepEqual(getHistoricalClasses(keptMarked, '2026-12-02', at0940).map(item => [item.entry.id, item.status]),
    [['a', 'unverified'], ['b', 'verified']]);

  // 4. Genuinely elapsed class (a at 09:00) stays immutable when reset after start time and then removed.
  let elapsedAtt = captureAttendanceHistory(previous, null, at0930, tracking);
  elapsedAtt = captureAttendanceHistory(previous, markClassAttendance(elapsedAtt, '2026-12-02', 'a', 'absent', at0930), at0930, tracking);
  elapsedAtt = captureAttendanceHistory(previous, markClassAttendance(elapsedAtt, '2026-12-02', 'a', 'unverified', at0935), at0935, tracking);
  const withoutA = structuredClone(previous);
  withoutA.days.Wednesday = [withoutA.days.Wednesday[1]];
  withoutA.savedAt = at0940.toISOString();
  elapsedAtt = reconcileAttendanceHistory(previous, withoutA, elapsedAtt, at0940, tracking);
  assert.deepEqual(getHistoricalClasses(elapsedAtt, '2026-12-02', at0940).map(item => [item.entry.id, item.status]),
    [['a', 'unverified']]);
});
