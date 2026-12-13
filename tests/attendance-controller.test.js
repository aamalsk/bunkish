import assert from 'node:assert/strict';
import test from 'node:test';
import { setupBackNavigation } from '../src/scripts/back-navigation.js';
import { DAYS } from '../src/scripts/timetable/model.js';
import { setupAttendance } from '../src/scripts/attendance/controller.js';
import { newAttendance, computeSubjectStats, getHistoricalClasses } from '../src/scripts/attendance/model.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend } from './helpers/storage.js';
import { memoryAttendance as memoryStorage, memoryRepository } from './helpers/storage.js';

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

function screen({ now, getPreferences = () => ({}), onOpenTimetable = () => {}, onBackStateChange = () => {}, storage = memoryStorage() }) {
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

  const historyContent = element();
  const historyDialog = element();
  const historyDialogContent = element();
  const historyError = element();
  historyDialog.querySelector = selector => ({
    '[data-dialog-content]': historyDialogContent, '[data-dialog-error]': historyError,
    '[data-close-dialog]': element(), h2: element(),
  })[selector];
  const management = { querySelector: selector => ({
    '[data-management-content]': historyContent, '[data-attendance-dialog]': historyDialog,
  })[selector] };
  const root = {
    querySelector: selector => ({ '#attendance-view': view, '#management-view': management })[selector],
    defaultView: null,
  };

  const controller = setupAttendance(root, storage, { onOpenTimetable, now, onBackStateChange, getPreferences });

  return {
    ...controller,
    content,
    dialog,
    dialogContent,
    dialogTitle,
    historyContent, historyDialog, historyError,
    async history(action, dataset = {}) {
      await historyContent.events.click({ target: { closest: () => ({ dataset: { historyAction: action, ...dataset } }) } });
    },
    async historyMonth(value) {
      await historyContent.events.change({ target: { matches: () => true, value } });
    },
    async historyModal(status, id) {
      await historyDialogContent.events.click({ target: { closest: () => ({ dataset: { modalAction: `mark-${status}`, id } }) } });
    },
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

test('a committed timetable snapshot prevents stale UI attendance from resurrecting a class as its start time passes', async () => {
  let currentNow = new Date(2026, 11, 2, 9, 59);
  const store = createSemesterStorage({ backend: memoryBackend(), now: () => currentNow });
  await store.prepare();
  const id = store.read().activeId;
  await store.setTracking(id, { startedOn: '2026-12-02', endedOn: null });
  const scoped = store.stores(id);
  const previous = sampleTimetable();
  await scoped.timetable.save(previous);
  const app = screen({ now: () => currentNow, storage: scoped.attendance });
  await app.ready;
  app.setTimetable(previous);
  await app.flushHistory();
  const edited = structuredClone(previous);
  edited.days.Wednesday.shift();
  const committed = await scoped.timetable.save(edited);
  currentNow = new Date(2026, 11, 2, 10, 1);
  app.setTimetable(edited, committed);
  await app.flushHistory();
  currentNow = new Date(2026, 11, 3, 8);
  await app.flushHistory();
  const attendance = (await scoped.attendance.read()).data;
  assert.deepEqual(getHistoricalClasses(attendance, '2026-12-02').map(item => item.entry.id), ['c-ec', 'c-fp']);
  assert.equal(attendance.historyPending['2026-12-02'], undefined);
  app.destroy();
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

test('elapsed cards, overview and popup edits share the historical subject after reassignment and restart', async () => {
  const now = () => new Date(2026, 11, 2, 10, 30);
  const backend = memoryBackend();
  const store = createSemesterStorage({ backend, now });
  await store.prepare();
  const id = store.read().activeId;
  const tracking = { startedOn: '2026-12-02', endedOn: null };
  await store.setTracking(id, tracking);
  const scoped = store.stores(id);
  const previous = sampleTimetable();
  await scoped.timetable.save(previous);
  const app = screen({ now, storage: scoped.attendance });
  try {
    await app.ready;
    app.setTimetable(previous);
    await app.flushHistory();
    const edited = structuredClone(previous);
    edited.days.Wednesday[0].subjectId = 's-ec';
    edited.savedAt = now().toISOString();
    const committed = await scoped.timetable.save(edited);
    app.setTimetable(edited, committed);
    await app.flushHistory();
    assert.match(app.content.innerHTML, /<h2 id="subject-heading">Business Communication<\/h2>/);
    assert.match(app.content.innerHTML, /aria-label="Business Communication, 10:00 – 11:00 AM, unverified"/);
    for (const [status, field] of [['absent', 'absent'], ['cancelled', 'cancelled'], ['verified', 'verified'], ['unverified', 'unverified']]) {
      await app.click('inspect-class', { id: 'c-bc' });
      assert.equal(app.dialogTitle.textContent, 'Business Communication');
      assert.match(app.dialogContent.innerHTML, /10:00 – 11:00 AM/);
      await app.modal(`mark-${status}`, { id: 'c-bc' });
      const attendance = (await scoped.attendance.read()).data;
      assert.equal(computeSubjectStats(edited, attendance, 's-bc', now(), tracking)[field], 1);
      assert.equal(computeSubjectStats(edited, attendance, 's-ec', now(), tracking).total, 0);
    }
    const restarted = createSemesterStorage({ backend: memoryBackend(await backend.snapshot()), now });
    await restarted.prepare();
    const reloaded = screen({ now, storage: restarted.stores(id).attendance });
    try {
      await reloaded.ready;
      reloaded.setTimetable((await restarted.stores(id).timetable.read()).data);
      await reloaded.flushHistory();
      await reloaded.click('inspect-class', { id: 'c-bc' });
      assert.equal(reloaded.dialogTitle.textContent, 'Business Communication');
      await reloaded.modal('mark-absent', { id: 'c-bc' });
      const attendance = (await restarted.stores(id).attendance.read()).data;
      assert.equal(computeSubjectStats(edited, attendance, 's-bc', now(), tracking).absent, 1);
      assert.equal(computeSubjectStats(edited, attendance, 's-ec', now(), tracking).total, 0);
    } finally { reloaded.destroy(); }
  } finally { app.destroy(); }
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

function sparseHistory() {
  const data = newAttendance('2025-12-31');
  data.history = {};
  for (const date of ['2025-12-31', '2026-03-04', '2026-12-02']) {
    data.history[date] = sampleTimetable().days.Wednesday.map(entry => ({
      entry, subject: sampleTimetable().subjects.find(subject => subject.id === entry.subjectId),
    }));
  }
  return data;
}

test('management defaults to latest records, skips empty months, crosses years, and selects dates', async () => {
  const storage = memoryStorage();
  await storage.save(sparseHistory());
  const app = screen({ storage, now: () => new Date(2026, 11, 4, 16) });
  await app.ready;
  app.onNavigate('management');
  assert.match(app.historyContent.innerHTML, /value="2026-12" selected/);
  assert.match(app.historyContent.innerHTML, /data-month="2026-03"/);
  assert.doesNotMatch(app.historyContent.innerHTML, /option value="2026-11"/);
  await app.history('month', { month: '2026-03' });
  assert.match(app.historyContent.innerHTML, /value="2026-03" selected/);
  await app.history('month', { month: '2025-12' });
  assert.match(app.historyContent.innerHTML, /value="2025-12" selected/);
  assert.match(app.historyContent.innerHTML, /31 December 2025/);
  await app.historyMonth('2026-12');
  await app.history('date', { date: '2026-12-01' });
  assert.match(app.historyContent.innerHTML, /2 December 2026/);
  app.destroy();
});

test('historical edits persist all four statuses without duplicates and survive restart', async () => {
  const storage = memoryStorage();
  await storage.save(sparseHistory());
  const now = () => new Date(2026, 11, 4, 16);
  const app = screen({ storage, now });
  await app.ready;
  app.onNavigate('management');
  for (const status of ['absent', 'cancelled', 'verified', 'unverified']) {
    await app.history('inspect', { date: '2026-03-04', id: 'c-bc' });
    assert.equal(app.historyDialog.open, true);
    await app.historyModal(status, 'c-bc');
    assert.equal(app.historyDialog.open, false);
    const saved = (await storage.read()).data;
    assert.equal(saved.records['2026-03-04']?.['c-bc'] || 'unverified', status);
    assert.equal(saved.history['2026-03-04'].length, 3);
    const stats = computeSubjectStats(null, saved, 's-bc', now());
    assert.equal(stats.absent, status === 'absent' ? 1 : 0);
    assert.equal(stats.cancelled, status === 'cancelled' ? 1 : 0);
    assert.equal(stats.total, status === 'cancelled' ? 2 : 3);
  }
  const restarted = screen({ storage, now });
  await restarted.ready;
  assert.match(restarted.historyContent.innerHTML, /Business Communication/);
  app.destroy(); restarted.destroy();
});

test('history save failures keep the editor open and preserve persisted attendance', async () => {
  const storage = memoryStorage();
  await storage.save(sparseHistory());
  const app = screen({ now: () => new Date(2026, 11, 4), storage: {
    read: () => storage.read(), save: async () => { throw new Error('Storage full'); },
  } });
  await app.ready;
  app.onNavigate('management');
  await app.history('inspect', { date: '2026-03-04', id: 'c-bc' });
  await app.historyModal('absent', 'c-bc');
  assert.equal(app.historyDialog.open, true);
  assert.match(app.historyError.textContent, /Storage full/);
  assert.deepEqual((await storage.read()).data.records, {});
  app.destroy();
});

test('management remounts with only active semester history and isolates edits with identical class IDs', async () => {
  const semesters = await memoryRepository();
  const first = semesters.read().activeId;
  await semesters.stores(first).attendance.save(sparseHistory());
  const second = await semesters.create('Second');
  await semesters.activate(second);
  const now = () => new Date(2026, 11, 4);
  const empty = screen({ now, storage: semesters.stores(second).attendance });
  await empty.ready;
  assert.match(empty.historyContent.innerHTML, /No attendance history yet/);
  empty.destroy();
  const secondData = sparseHistory();
  delete secondData.history['2025-12-31'];
  await semesters.stores(second).attendance.save(secondData);
  const app = screen({ now, storage: semesters.stores(second).attendance });
  await app.ready;
  app.onNavigate('management');
  assert.doesNotMatch(app.historyContent.innerHTML, /option value="2025-12"/);
  await app.history('inspect', { date: '2026-03-04', id: 'c-bc' });
  await app.historyModal('cancelled', 'c-bc');
  assert.deepEqual((await semesters.stores(first).attendance.read()).data, sparseHistory());
  assert.equal((await semesters.stores(second).attendance.read()).data.records['2026-03-04']['c-bc'], 'cancelled');
  app.destroy();
});

test('suspending waits for history writes and old controllers stop background captures and actions', async () => {
  const storage = memoryStorage();
  let current = new Date(2026, 11, 2, 16);
  let opened = 0;
  const app = screen({ storage, now: () => current, onOpenTimetable: () => { opened++; } });
  await app.ready;
  let complete;
  let started = false;
  const save = storage.save;
  storage.save = async value => { started = true; await new Promise(resolve => { complete = resolve; }); return save(value); };
  app.setTimetable(sampleTimetable());
  while (!started) await new Promise(resolve => setImmediate(resolve));
  let paused = false;
  const pausing = app.suspend().then(() => { paused = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(paused, false);
  complete();
  await pausing;
  const saved = (await storage.read()).data;
  current = new Date(2026, 11, 9, 16);
  await app.flushHistory();
  app.onNavigate('attendance');
  await app.click('open-timetable');
  assert.equal(opened, 0);
  assert.deepEqual((await storage.read()).data, saved);
  app.resume();
  await app.click('open-timetable');
  assert.equal(opened, 1);
  app.destroy();
  app.setTimetable(sampleTimetable());
  await app.flushHistory();
  await app.click('open-timetable');
  assert.equal(opened, 1);
  assert.deepEqual((await storage.read()).data, saved);
});


test('automatic history saves release native Back only after the entire queue settles', async () => {
  let current = new Date(2026, 11, 2, 10, 30);
  const releases = [];
  const enabled = [];
  let back;
  const app = screen({ now: () => current,
    storage: { async read() { return { data: null }; }, save() { return new Promise(resolve => releases.push(resolve)); } },
    onBackStateChange: () => back?.sync(),
  });
  await app.ready;
  back = setupBackNavigation({ plugin: { async addListener() { return { remove() {} }; },
    async setEnabled({ enabled: value }) { enabled.push(value); } },
  isBusy: () => app.isBusy(), handlers: { attendance: () => app } });
  try {
    await back.ready;
    app.setTimetable(sampleTimetable());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(enabled.at(-1), true);
    current = new Date(2026, 11, 2, 11, 30);
    app.setTimetable(sampleTimetable());
    releases.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.isSaving(), true);
    assert.equal(enabled.at(-1), true);
    releases.shift()();
    await app.flushHistory();
    assert.equal(app.isBusy(), false);
    assert.equal(enabled.at(-1), false, 'Normal Android exit must be restored without another Back press');
  } finally { app.destroy(); back.destroy(); }
});

test('manual attendance saves release native Back after closing the popup', async () => {
  const enabled = [];
  let back;
  const app = screen({ now: () => new Date(2026, 11, 2, 10, 30), onBackStateChange: () => back?.sync() });
  await app.ready;
  app.setTimetable(sampleTimetable());
  await app.flushHistory();
  back = setupBackNavigation({ plugin: { async addListener() { return { remove() {} }; },
    async setEnabled({ enabled: value }) { enabled.push(value); } },
  isBusy: () => app.isBusy(), handlers: { attendance: () => app } });
  try {
    await back.ready;
    await app.click('inspect-class', { id: 'c-bc' });
    assert.equal(enabled.at(-1), true);
    await app.modal('mark-absent', { id: 'c-bc' });
    assert.equal(app.dialog.open, false);
    assert.equal(app.isBusy(), false);
    assert.equal(enabled.at(-1), false);
  } finally { app.destroy(); back.destroy(); }
});

test('failed history saves keep native Back intercepted until a successful retry', async () => {
  let fail = true;
  const enabled = [];
  let back;
  const app = screen({ now: () => new Date(2026, 11, 2, 10, 30),
    storage: { async read() { return { data: null }; }, async save() { if (fail) throw new Error('Unavailable'); } },
    onBackStateChange: () => back?.sync(),
  });
  await app.ready;
  back = setupBackNavigation({ plugin: { async addListener() { return { remove() {} }; },
    async setEnabled({ enabled: value }) { enabled.push(value); } },
  isBusy: () => app.isBusy(), handlers: { attendance: () => app } });
  try {
    await back.ready;
    app.setTimetable(sampleTimetable());
    await assert.rejects(app.flushHistory(), /Unavailable/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.isBusy(), true);
    assert.equal(enabled.at(-1), true);
    fail = false;
    await app.flushHistory();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.isBusy(), false);
    assert.equal(enabled.at(-1), false);
  } finally { app.destroy(); back.destroy(); }
});

test('preference refresh updates overview and open subject statistics without writing attendance', async () => {
  const now = () => new Date(2026, 11, 2, 14);
  const storage = memoryStorage();
  await storage.save(newAttendance('2026-12-02'));
  let preferences = {};
  const app = screen({ now, storage, getPreferences: () => preferences });
  await app.ready;
  app.setTimetable(sampleTimetable());
  await app.flushHistory();
  const before = await storage.read();
  let saves = 0;
  const save = storage.save;
  storage.save = async data => { saves++; return save(data); };
  await app.click('inspect-class', { id: 'c-bc' });
  assert.match(app.dialogContent.innerHTML, /100.0%/);
  assert.match(app.dialogContent.innerHTML, /counts as present/);
  preferences = { treatUnverifiedAsPresent: false };
  app.refreshPreferences();
  assert.match(app.content.innerHTML, /0.0%/);
  assert.match(app.dialogContent.innerHTML, /0.0%/);
  assert.match(app.dialogContent.innerHTML, /does not count as present/);
  assert.match(app.dialogContent.innerHTML, /risk-value">0 classes/);
  assert.equal(app.dialog.open, true);
  preferences = { treatUnverifiedAsPresent: true };
  app.refreshPreferences();
  assert.match(app.dialogContent.innerHTML, /100.0%/);
  assert.match(app.content.innerHTML, /100.0%/);
  assert.equal(saves, 0);
  assert.deepEqual(await storage.read(), before);
  app.destroy();
});

test('resetting a prematurely marked upcoming class updates Preview, Management, popup and survives start-time crossing and removal', async () => {
  let currentNow = new Date(2026, 11, 2, 10, 30); // c-bc (10:00) elapsed; c-ec (11:10) and c-fp (12:20) pending
  const store = createSemesterStorage({ backend: memoryBackend(), now: () => currentNow });
  await store.prepare();
  const id = store.read().activeId;
  await store.setTracking(id, { startedOn: '2026-12-02', endedOn: null });
  const scoped = store.stores(id);
  const previous = sampleTimetable();
  await scoped.timetable.save(previous);
  const app = screen({ now: () => currentNow, storage: scoped.attendance });
  try {
    await app.ready;
    app.setTimetable(previous);
    await app.flushHistory();

    // Mark upcoming Economics (11:10) prematurely at 10:30.
    await app.click('inspect-class', { id: 'c-ec' });
    await app.modal('mark-verified', { id: 'c-ec' });
    assert.match(app.content.innerHTML, /aria-label="Economics, 11:10 AM – 12:10 PM, verified"/);
    app.onNavigate('management');
    assert.match(app.historyContent.innerHTML, /data-id="c-ec"[^>]*>.*?Marked<\/span>/s);

    // Reset it to unverified from Management before 11:10.
    await app.history('inspect', { date: '2026-12-02', id: 'c-ec' });
    await app.historyModal('unverified', 'c-ec');
    assert.doesNotMatch(app.historyContent.innerHTML, /Economics/);
    assert.match(app.historyContent.innerHTML, /Business Communication.*Unverified/s);
    app.onNavigate('attendance');
    assert.match(app.content.innerHTML, /aria-label="Economics, 11:10 AM – 12:10 PM, pending"/);
    await app.click('inspect-class', { id: 'c-ec' });
    assert.match(app.dialogContent.innerHTML, /Upcoming today/);
    assert.doesNotMatch(app.dialogContent.innerHTML, /Reset to Unverified/);
    app.handleBack();

    // Mark Fundamentals of programming (12:20) prematurely, reset it, then remove it from timetable before 12:20.
    await app.click('inspect-class', { id: 'c-fp' });
    await app.modal('mark-absent', { id: 'c-fp' });
    await app.click('inspect-class', { id: 'c-fp' });
    await app.modal('mark-unverified', { id: 'c-fp' });
    const edited = structuredClone(previous);
    edited.days.Wednesday = edited.days.Wednesday.filter(entry => entry.id !== 'c-fp');
    edited.savedAt = currentNow.toISOString();
    const committed = await scoped.timetable.save(edited);
    app.setTimetable(edited, committed);
    await app.flushHistory();

    // Advance past both 11:10 (Economics starts) and 12:20 (removed Fundamentals old start).
    currentNow = new Date(2026, 11, 2, 12, 30);
    app.onNavigate('attendance');
    await app.flushHistory();
    assert.match(app.content.innerHTML, /aria-label="Economics, 11:10 AM – 12:10 PM, unverified"/);
    assert.doesNotMatch(app.content.innerHTML, /Fundamentals of programming/);
    app.onNavigate('management');
    assert.match(app.historyContent.innerHTML, /Economics.*Unverified/s);
    assert.doesNotMatch(app.historyContent.innerHTML, /Fundamentals of programming/);
    const saved = (await scoped.attendance.read()).data;
    assert.equal(computeSubjectStats(edited, saved, 's-ec', currentNow).unverified, 1);
    assert.equal(computeSubjectStats(edited, saved, 's-fp', currentNow).total, 0);
  } finally { app.destroy(); }
});

test('preference refresh updates open pending-class and historical popups without re-opening modal', async () => {
  const currentNow = new Date(2026, 11, 9, 10, 30); // 2026-12-09: c-bc elapsed, c-ec (11:10) pending
  const storage = memoryStorage();
  const base = newAttendance('2026-11-11');
  await storage.save(base);
  let preferences = { treatUnverifiedAsPresent: true };
  const app = screen({ now: () => currentNow, storage, getPreferences: () => preferences });
  try {
    await app.ready;
    // Give s-ec 4 unverified classes (e.g. 4 weeks of timetable or 1 unverified is 100% -> 0%,
    // and with 4 unverified, safeLeaveClasses goes from 1 class to 0 classes).
    const timetable = sampleTimetable();
    timetable.savedAt = '2026-11-11T08:00:00.000Z';
    app.setTimetable(timetable);
    await app.flushHistory();

    let showModalCalls = 0;
    const originalShowModal = app.dialog.showModal.bind(app.dialog);
    app.dialog.showModal = () => { showModalCalls++; return originalShowModal(); };

    // Open upcoming (pending) Economics class today.
    await app.click('inspect-class', { id: 'c-ec' });
    assert.equal(app.dialog.open, true);
    assert.equal(showModalCalls, 1);
    assert.match(app.dialogContent.innerHTML, /Upcoming today/);
    assert.match(app.dialogContent.innerHTML, /100\.0%/);
    assert.match(app.dialogContent.innerHTML, /safe-value">1 class/);

    preferences = { treatUnverifiedAsPresent: false };
    app.refreshPreferences();
    assert.equal(app.dialog.open, true);
    assert.equal(showModalCalls, 1);
    assert.match(app.dialogContent.innerHTML, /Upcoming today/);
    assert.match(app.dialogContent.innerHTML, /0\.0%/);
    assert.match(app.dialogContent.innerHTML, /risk-value">0 classes/);

    preferences = { treatUnverifiedAsPresent: true };
    app.refreshPreferences();
    assert.equal(showModalCalls, 1);
    assert.match(app.dialogContent.innerHTML, /100\.0%/);
    assert.match(app.dialogContent.innerHTML, /safe-value">1 class/);

    // Navigate to Management and open a historical popup for today's elapsed class (2026-12-09).
    app.onNavigate('management');
    await app.history('inspect', { date: '2026-12-09', id: 'c-bc' });
    assert.equal(app.historyDialog.open, true);
    assert.match(app.historyDialog.querySelector('[data-dialog-content]').innerHTML, /Unverified \(counts as present\)/);
    assert.match(app.historyDialog.querySelector('[data-dialog-content]').innerHTML, /100\.0%/);

    preferences = { treatUnverifiedAsPresent: false };
    app.refreshPreferences();
    assert.equal(app.historyDialog.open, true);
    assert.match(app.historyDialog.querySelector('[data-dialog-content]').innerHTML, /Unverified \(does not count as present\)/);
    assert.match(app.historyDialog.querySelector('[data-dialog-content]').innerHTML, /0\.0%/);
    assert.match(app.historyDialog.querySelector('[data-dialog-content]').innerHTML, /risk-value">0 classes/);
  } finally { app.destroy(); }
});
