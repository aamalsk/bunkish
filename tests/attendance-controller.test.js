import assert from 'node:assert/strict';
import test from 'node:test';
import { DAYS } from '../src/scripts/timetable/model.js';
import { setupAttendance } from '../src/scripts/attendance/controller.js';
import { createAttendanceStorage } from '../src/scripts/storage/attendance-storage.js';

function element() {
  return {
    events: {},
    dataset: {},
    hidden: false,
    innerHTML: '',
    textContent: '',
    open: false,
    addEventListener(name, handler) { this.events[name] = handler; },
    showModal() { this.open = true; },
    close() { this.open = false; },
  };
}

function memoryStorage() {
  const map = new Map();
  return createAttendanceStorage({
    local: {
      getItem: key => map.get(key) ?? null,
      setItem: (key, value) => map.set(key, value),
      removeItem: key => map.delete(key),
    },
  });
}

function sampleTimetable() {
  const days = Object.fromEntries(DAYS.map(day => [day, []]));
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

function screen({ now, onOpenTimetable = () => {}, storage = memoryStorage() }) {
  const content = element();
  content.innerHTML = '<section class="panel overview">Preview Static</section>';
  const dialog = element();
  const dialogContent = element();
  const dialogError = element();
  const dialogTitle = element();
  const dialogClose = element();
  const view = element();

  dialog.querySelector = selector => ({
    '[data-dialog-content]': dialogContent,
    '[data-dialog-error]': dialogError,
    '[data-close-dialog]': dialogClose,
    h2: dialogTitle,
  })[selector];
  view.querySelector = selector => ({
    '[data-attendance-content]': content,
    '[data-attendance-dialog]': dialog,
  })[selector];

  const root = {
    querySelector: selector => (selector === '#attendance-view' ? view : null),
    defaultView: null,
  };

  const controller = setupAttendance(root, storage, { onOpenTimetable, now });

  return {
    ...controller,
    content,
    dialog,
    dialogContent,
    dialogTitle,
    async click(action, dataset = {}) {
      const button = { dataset: { action, ...dataset } };
      await content.events.click({ target: { closest: () => button } });
    },
    async modal(action, dataset = {}) {
      const button = { dataset: { modalAction: action, ...dataset } };
      await dialogContent.events.click({ target: { closest: () => button } });
    },
  };
}

test('attendance shows preview with setup encouragement until timetable is added', async () => {
  let openedTimetable = false;
  const app = screen({
    now: () => new Date(2026, 11, 2, 10, 15),
    onOpenTimetable: () => { openedTimetable = true; },
  });
  await app.ready;

  assert.ok(app.content.innerHTML.includes('Preview Static'));
  assert.ok(app.content.innerHTML.includes('Add Timetable'));

  await app.click('dismiss-setup-prompt');
  assert.ok(app.content.innerHTML.includes('Preview Static'));
  assert.equal(app.content.innerHTML.includes('Add Timetable'), false);
});

test('attendance setup prompt navigates to timetable when clicked', async () => {
  let openedTimetable = false;
  const app = screen({
    now: () => new Date(2026, 11, 2, 10, 15),
    onOpenTimetable: () => { openedTimetable = true; },
  });
  await app.ready;
  await app.click('open-timetable');
  assert.equal(openedTimetable, true);
});

test('attendance updates overview by clock time and supports popup marking in Today’s Classes', async () => {
  let currentNow = new Date(2026, 11, 2, 11, 5); // break before Economics (11:10)
  const app = screen({ now: () => currentNow });
  await app.ready;

  app.setTimetable(sampleTimetable());
  assert.ok(app.content.innerHTML.includes('Next class · 11:10 AM – 12:10 PM'));
  assert.ok(app.content.innerHTML.includes('Economics'));

  // Clicking Business Communication in Today's Classes opens subject info popup
  await app.click('inspect-class', { id: 'c-bc' });
  assert.equal(app.dialog.open, true);
  assert.equal(app.dialogTitle.textContent, 'Business Communication');
  assert.ok(app.dialogContent.innerHTML.includes('Attendance percentage'));
  assert.ok(app.dialogContent.innerHTML.includes('100.0%'));
  assert.ok(app.dialogContent.innerHTML.includes('Verified'));
  assert.ok(app.dialogContent.innerHTML.includes('Unverified'));
  assert.ok(app.dialogContent.innerHTML.includes('Absent'));
  assert.ok(app.dialogContent.innerHTML.includes('Classes safely bunkable'));

  // Mark Business Communication absent -> updates Today's Classes and Overview
  await app.modal('mark-absent', { id: 'c-bc' });
  assert.equal(app.dialog.open, false);
  assert.ok(app.content.innerHTML.includes('Absent'));

  // Advance clock after day ends -> Overall Semester Attendance (half-day basis)
  currentNow = new Date(2026, 11, 2, 15, 0);
  app.onNavigate('attendance');
  assert.ok(app.content.innerHTML.includes('Overall Semester'));
  assert.ok(app.content.innerHTML.includes('50.0%'));

  app.destroy();
});


test('class cancellation updates the popup and card, survives restart, and can be undone', async () => {
  const storage = memoryStorage();
  const now = () => new Date(2026, 11, 2, 10, 30);
  const app = screen({ now, storage });
  await app.ready;
  app.setTimetable(sampleTimetable());
  await app.click('inspect-class', { id: 'c-bc' });
  assert.ok(app.dialogContent.innerHTML.includes('Class Cancelled'));
  await app.modal('mark-cancelled', { id: 'c-bc' });
  assert.equal(app.dialog.open, false);
  assert.equal((await storage.read()).data.records['2026-12-02']['c-bc'], 'cancelled');
  assert.ok(app.content.innerHTML.includes('class-status cancelled-status'));

  const restarted = screen({ now, storage });
  await restarted.ready;
  restarted.setTimetable(sampleTimetable());
  await restarted.click('inspect-class', { id: 'c-bc' });
  assert.ok(restarted.dialogContent.innerHTML.includes('Cancelled (excluded from attendance)'));
  assert.ok(restarted.dialogContent.innerHTML.includes('Reset to Unverified'));
  assert.ok(restarted.dialogContent.innerHTML.includes('Cancelled</dt><dd>1</dd>'));
  await restarted.modal('mark-unverified', { id: 'c-bc' });
  assert.deepEqual((await storage.read()).data.records, {});
  assert.ok(!restarted.content.innerHTML.includes('class-status cancelled-status'));
  app.destroy();
  restarted.destroy();
});
