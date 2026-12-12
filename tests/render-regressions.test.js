import assert from 'node:assert/strict';
import test from 'node:test';
import { newTimetable, validateTimetable } from '../src/scripts/timetable/model.js';
import { icon, renderSchedule } from '../src/scripts/timetable/render.js';
import { renderAttendance } from '../src/scripts/attendance/render.js';
import { renderManagement } from '../src/scripts/attendance/management-render.js';
import { newAttendance } from '../src/scripts/attendance/model.js';

function fixture(name = 'Mathematics', start = '11:30', end = '12:30') {
  const data = newTimetable();
  data.subjects = [{ id: 'subject-1', name, icon: 'sigma' }];
  data.days.Monday = [{ id: 'class-1', subjectId: 'subject-1', start, end }];
  data.savedAt = '2026-12-07T00:00:00.000Z';
  return validateTimetable(data);
}

test('shared icon rendering escapes both attributes and preserves ordinary icon markup', () => {
  assert.equal(icon('calendar-check', 'subject-icon'), '<svg class="subject-icon" aria-hidden="true"><use href="#calendar-check"/></svg>');
  // These strings contain only inert text/metacharacters, with no executable payload.
  const value = `badge" & < > '`;
  const escaped = 'badge&quot; &amp; &lt; &gt; &#39;';
  assert.equal(icon(value), `<svg class="" aria-hidden="true"><use href="#${escaped}"/></svg>`);
  assert.equal(icon('sigma', value), `<svg class="${escaped}" aria-hidden="true"><use href="#sigma"/></svg>`);
});

test('historical icons stay escaped in management and today rendering even without prior validation', () => {
  const timetable = fixture();
  const attendance = newAttendance('2026-12-07');
  attendance.history = { '2026-12-07': [{
    entry: timetable.days.Monday[0],
    subject: { ...timetable.subjects[0], icon: `sigma" & < > '` },
  }] };
  const before = structuredClone(attendance);
  const expected = '<use href="#sigma&quot; &amp; &lt; &gt; &#39;"/>';
  for (const html of [renderManagement(attendance, '2026-12-07'), renderAttendance(timetable, attendance, new Date(2026, 11, 7, 11, 45))]) {
    assert.ok(html.includes(expected), 'Historical icon metacharacters must remain inside one escaped attribute');
  }
  assert.deepEqual(attendance, before, 'Escaping must not alter historical data');
});

test('BUG-001: timetable preserves differing meridiems and abbreviates matching ones', () => {
  for (const [start, end, expected] of [
    ['11:30', '12:30', '11:30 AM –<br>12:30 PM'],
    ['09:00', '10:00', '9:00 –<br>10:00 AM'],
    ['13:00', '14:00', '1:00 –<br>2:00 PM'],
    ['00:00', '01:00', '12:00 –<br>1:00 AM'],
  ]) {
    const data = fixture('Mathematics', start, end);
    const before = structuredClone(data);
    const html = renderSchedule(data, 'Monday');
    assert.equal(html.match(/<button class="class-time"[^>]*>(.*?)<\/button>/s)[1], expected);
    assert.deepEqual(data, before);
  }
});

test('BUG-002: attendance inserts literal escaped names in their intended sections', () => {
  const now = new Date(2026, 11, 7, 11, 45);
  const attendance = newAttendance('2026-12-07');
  const control = renderAttendance(fixture(), attendance, now);
  for (const [name, escaped] of [
    ['Mathematics', 'Mathematics'],
    ['Finance $&', 'Finance $&amp;'],
    ["Tokens $$ $` $'", 'Tokens $$ $` $&#39;'],
    ['TODAY_PLACEHOLDER', 'TODAY_PLACEHOLDER'],
    ['<Math & "Logic">', '&lt;Math &amp; &quot;Logic&quot;&gt;'],
  ]) {
    const data = fixture(name);
    const before = structuredClone({ data, attendance });
    const html = renderAttendance(data, attendance, now);
    assert.equal(html.match(/<h2 id="subject-heading">(.*?)<\/h2>/s)[1], escaped);
    const today = html.match(/<section class="today"[^>]*>(.*?)<\/section>/s)[1];
    assert.equal(today.match(/<h3>(.*?)<\/h3>/s)[1], escaped);
    assert.ok(today.includes(`aria-label="${escaped}, 11:30 AM – 12:30 PM, unverified"`));
    assert.equal((html.match(/class="class-row class-row-button"/g) || []).length, 1);
    assert.ok(today.includes('<h2 id="today-heading">Today’s Classes</h2>'));
    assert.equal(html.match(/<div class="stats">(.*?)<\/section>/s)[1], control.match(/<div class="stats">(.*?)<\/section>/s)[1]);
    assert.deepEqual({ data, attendance }, before);
  }
});
