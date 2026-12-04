import assert from 'node:assert/strict';
import test from 'node:test';
import {
  newTimetable, validateTimetable, validateClass, validateSubject, defaultClasses,
  DAYS, copyDay, removeSubject, sortClasses, minutes, timeLabel,
} from '../src/scripts/timetable/model.js';
import { renderSubjects, renderSchedule, renderReview } from '../src/scripts/timetable/render.js';

export function scheduledTimetable() {
  const data = newTimetable();
  data.subjects = [
    'Data Structures', 'Database Systems', 'Business Communication',
    'Discrete Mathematics', 'Computer Networks', 'Operating Systems',
  ].map((name, index) => ({ id: `subject-${index + 1}`, name, icon: ['code', 'database', 'calendar-check', 'sigma', 'chart', 'sliders'][index] }));
  DAYS.forEach(day => { data.days[day] = defaultClasses(data.subjects); });
  return data;
}

test('a timetable survives JSON round trips with six days and valid class references', () => {
  const data = scheduledTimetable();
  data.savedAt = new Date().toISOString();
  const restored = validateTimetable(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(restored, data);
});

test('class scheduling rejects overlaps and invalid ranges but accepts adjacent slots', () => {
  const data = scheduledTimetable();
  const entries = data.days.Monday;
  assert.doesNotThrow(() => validateClass({ ...entries[0], start: '09:00', end: '10:00' }, entries, data.subjects));
  assert.throws(() => validateClass({ ...entries[0], end: '10:01' }, entries, data.subjects), /overlaps/);
  for (const [start, end] of [['10:00', '09:00'], ['10:00', '10:00'], ['24:00', '25:00']]) {
    assert.throws(() => validateClass({ ...entries[0], start, end }, entries, data.subjects), /end time/);
  }
  assert.throws(() => validateClass({ ...entries[0], subjectId: 'missing' }, entries, data.subjects), /Choose a subject/);
});

test('copying a day replaces only selected days and creates independent class IDs', () => {
  const data = scheduledTimetable();
  data.days.Monday[0].start = '08:00';
  const wednesday = structuredClone(data.days.Wednesday);
  copyDay(data, 'Monday', ['Tuesday', 'Saturday']);
  assert.equal(data.days.Tuesday[0].start, '08:00');
  assert.notEqual(data.days.Tuesday[0].id, data.days.Monday[0].id);
  assert.notEqual(data.days.Tuesday[0].id, data.days.Saturday[0].id);
  data.days.Tuesday[0].start = '07:00';
  assert.equal(data.days.Monday[0].start, '08:00');
  assert.deepEqual(data.days.Wednesday, wednesday);
  assert.doesNotThrow(() => validateTimetable(data));
  assert.throws(() => copyDay(data, 'Monday', ['Monday']), /different days/);
});

test('removing a subject removes its classes without leaving broken references', () => {
  const data = scheduledTimetable();
  const id = data.subjects[0].id;
  removeSubject(data, id);
  assert.equal(data.subjects.length, 5);
  DAYS.forEach(day => assert.ok(data.days[day].every(entry => entry.subjectId !== id)));
  assert.doesNotThrow(() => validateTimetable(data));
});

test('subject editing rejects blank, long, and duplicate names', () => {
  const data = scheduledTimetable();
  assert.equal(validateSubject('  New Subject  ', data.subjects), 'New Subject');
  assert.throws(() => validateSubject(' ', data.subjects), /subject name/);
  assert.throws(() => validateSubject('x'.repeat(81), data.subjects), /subject name/);
  assert.throws(() => validateSubject('data structures', data.subjects), /already/);
  assert.doesNotThrow(() => validateSubject('Data Structures', data.subjects, data.subjects[0].id));
});

test('validation rejects unsupported, broken, empty, and duplicate data', () => {
  const data = scheduledTimetable();
  assert.throws(() => validateTimetable({ ...data, schemaVersion: 2 }), /unsupported/);
  assert.throws(() => validateTimetable({ ...data, days: {} }), /Invalid class list/);
  const emptyClasses = scheduledTimetable();
  DAYS.forEach(day => { emptyClasses.days[day] = []; });
  assert.throws(() => validateTimetable(emptyClasses), /at least one class/);
  data.days.Tuesday[0].id = data.days.Monday[0].id;
  assert.throws(() => validateTimetable(data), /invalid class/);
});

test('empty subject selection can be preserved as a draft but cannot be saved', () => {
  const data = newTimetable();
  data.subjects = [];
  assert.doesNotThrow(() => validateTimetable(data, { requireClasses: false }));
  assert.throws(() => validateTimetable(data), /subjects/);
});

test('time formatting and ordering handle noon, midnight, and later classes', () => {
  assert.equal(timeLabel('00:30'), '12:30 AM');
  assert.equal(timeLabel('12:00'), '12:00 PM');
  assert.equal(timeLabel('15:05'), '3:05 PM');
  assert.equal(minutes('23:59'), 1439);
  assert.ok(Number.isNaN(minutes('9:00')));
  const entries = defaultClasses(scheduledTimetable().subjects).reverse();
  assert.equal(sortClasses(entries)[0].start, '09:00');
});

test('workflow HTML escapes edited subject names and reflects actual counts', () => {
  const data = scheduledTimetable();
  data.subjects[0].name = '<img src=x onerror=alert(1)>';
  for (const html of [renderSubjects(data), renderSchedule(data, 'Monday')]) {
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('&lt;img'));
  }
  data.days.Saturday = [];
  assert.ok(renderReview(data).includes('Edit Saturday, 0 classes'));
  assert.ok(renderSchedule(data, 'Saturday').includes('No classes.'));
});


test('ID generation supports WebViews without randomUUID', async () => {
  const { newId } = await import('../src/scripts/timetable/model.js');
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    const first = newId();
    assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.notEqual(newId(), first);
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, 'randomUUID', original);
    else delete globalThis.crypto.randomUUID;
  }
});
