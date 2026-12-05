import assert from 'node:assert/strict';
import test from 'node:test';
import { setupBackNavigation } from '../src/scripts/back-navigation.js';
import { setupNavigation } from '../src/scripts/navigation.js';
import { setupAttendance } from '../src/scripts/attendance/controller.js';
import { setupTimetable } from '../src/scripts/timetable/controller.js';
import { setupSettings } from '../src/scripts/settings/controller.js';
import { createAttendanceStorage } from '../src/scripts/storage/attendance-storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createTimetableStorage } from '../src/scripts/storage/timetable-storage.js';
import { DAYS } from '../src/scripts/timetable/model.js';

function element() {
  return {
    events: {},
    dataset: {},
    hidden: false,
    innerHTML: '',
    textContent: '',
    open: false,
    attributes: {},
    classList: { toggle() {} },
    addEventListener(name, handler) { this.events[name] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() {},
    scrollTo() {},
  };
}

function createFakePlugin() {
  const listeners = new Map();
  const enabledCalls = [];
  return {
    enabledCalls,
    async addListener(event, callback) {
      listeners.set(event, callback);
      return { remove() { listeners.delete(event); } };
    },
    async setEnabled({ enabled }) {
      enabledCalls.push(enabled);
    },
    triggerBack() {
      listeners.get('backPressed')?.();
    },
    hasListener(event) {
      return listeners.has(event);
    },
  };
}

function memoryStore() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
}

function sampleTimetable() {
  const days = Object.fromEntries(DAYS.map(day => [day, []]));
  days.Wednesday = [{ id: 'c-1', subjectId: 's-1', start: '10:00', end: '11:00' }];
  return {
    schemaVersion: 1,
    subjects: [{ id: 's-1', name: 'Algorithms', icon: 'code' }],
    days,
    savedAt: '2026-12-02T08:00:00.000Z',
  };
}

async function createHarness({ timetable = null, nativeTimetable = false } = {}) {
  const local = memoryStore();
  const attendanceContent = element();
  attendanceContent.innerHTML = '<section>Preview</section>';
  const attendanceDialog = element();
  const attendanceBody = element();
  const attendanceError = element();
  const attendanceTitle = element();
  const attendanceClose = element();
  attendanceDialog.querySelector = selector => ({
    '[data-dialog-content]': attendanceBody,
    '[data-dialog-error]': attendanceError,
    '[data-close-dialog]': attendanceClose,
    h2: attendanceTitle,
  })[selector];
  const attendanceView = element();
  attendanceView.querySelector = selector => ({
    '[data-attendance-content]': attendanceContent,
    '[data-attendance-dialog]': attendanceDialog,
  })[selector];

  const managementContent = element();
  const managementDialog = element();
  const managementBody = element();
  const managementError = element();
  const managementTitle = element();
  const managementClose = element();
  managementDialog.querySelector = selector => ({
    '[data-dialog-content]': managementBody,
    '[data-dialog-error]': managementError,
    '[data-close-dialog]': managementClose,
    h2: managementTitle,
  })[selector];
  const managementView = element();
  managementView.hidden = true;
  managementView.querySelector = selector => ({
    '[data-management-content]': managementContent,
    '[data-attendance-dialog]': managementDialog,
  })[selector];

  const timetableContent = element();
  const timetableDialog = element();
  const timetableBody = element();
  const timetableError = element();
  const timetableTitle = element();
  const timetableClose = element();
  timetableDialog.querySelector = selector => ({
    '[data-dialog-content]': timetableBody,
    '[data-dialog-error]': timetableError,
    '[data-close-dialog]': timetableClose,
    h2: timetableTitle,
  })[selector];
  const timetableView = element();
  timetableView.hidden = true;
  timetableView.querySelector = selector => ({
    '[data-timetable-content]': timetableContent,
    '[data-timetable-dialog]': timetableDialog,
  })[selector];

  const settingsContent = element();
  settingsContent.querySelector = () => element();
  const settingsDialog = element();
  const settingsBody = element();
  const settingsError = element();
  const settingsTitle = element();
  const settingsClose = element();
  settingsDialog.querySelector = selector => ({
    '[data-dialog-content]': settingsBody,
    '[data-dialog-error]': settingsError,
    '[data-close-dialog]': settingsClose,
    h2: settingsTitle,
  })[selector];
  const settingsView = element();
  settingsView.hidden = true;
  settingsView.querySelector = selector => ({
    '[data-settings-content]': settingsContent,
    '[data-settings-dialog]': settingsDialog,
  })[selector];

  const navButtons = ['attendance', 'timetable', 'management', 'settings'].map(view => {
    const btn = element();
    btn.dataset = { view };
    return btn;
  });

  const root = {
    title: '',
    defaultView: { FormData: class {} },
    querySelectorAll: () => navButtons,
    querySelector: selector => ({
      '#attendance-view': attendanceView,
      '#timetable-view': timetableView,
      '#management-view': managementView,
      '#settings-view': settingsView,
    })[selector],
  };

  let currentView = 'attendance';
  let backNavigation;
  const plugin = createFakePlugin();
  const semesters = createSemesterStorage({ platform: 'web', local });
  const attendanceStorage = createAttendanceStorage({ local });
  const timetableStorage = createTimetableStorage({
    local,
    platform: nativeTimetable ? 'android' : 'web',
    plugin: nativeTimetable ? {
      async connectFolder() { return { connected: true }; },
      async readTimetable() { return { found: Boolean(timetable), data: timetable }; },
      async writeTimetable() { return { saved: true }; },
    } : undefined,
  });

  if (timetable && !nativeTimetable) {
    await timetableStorage.save(timetable);
  }

  const attendance = setupAttendance(root, attendanceStorage, {
    now: () => new Date('2026-12-02T10:30:00'),
    onBackStateChange: () => backNavigation?.sync(),
  });
  const timetableController = setupTimetable(root, timetableStorage, {
    onChange: saved => attendance.setTimetable(saved),
    onBackStateChange: () => backNavigation?.sync(),
  });
  const settings = setupSettings(root, semesters, {
    onBackStateChange: () => backNavigation?.sync(),
  });

  const navigation = setupNavigation(root, { scrollTo() {} }, name => {
    currentView = name;
    timetableController.onNavigate(name);
    attendance.onNavigate(name);
    settings.onNavigate(name);
    if (name === 'settings') settings.refresh();
    backNavigation?.sync();
  });

  backNavigation = setupBackNavigation({
    platform: 'android',
    plugin,
    getCurrentView: () => currentView,
    showRootView: () => navigation.showView('attendance'),
    handlers: {
      attendance: () => attendance,
      management: () => attendance,
      timetable: () => timetableController,
      settings: () => settings,
    },
  });

  return {
    plugin,
    semesters,
    navigation,
    backNavigation,
    attendance,
    timetable: timetableController,
    settings,
    getCurrentView: () => currentView,
    dialogs: { attendanceDialog, managementDialog, timetableDialog, settingsDialog },
    contents: { attendanceContent, timetableContent, settingsContent },
    async ready() {
      await Promise.all([attendance.ready, timetableController.ready]);
      backNavigation.sync();
    },
  };
}

test('browser platform leaves back navigation disabled and registers no native listener', () => {
  const plugin = createFakePlugin();
  const back = setupBackNavigation({ platform: 'web', plugin });
  assert.equal(plugin.hasListener('backPressed'), false);
  assert.deepEqual(plugin.enabledCalls, []);
  back.destroy();
});

test('back dismisses setup prompt overlay first, then allows Android exit on root screen', async () => {
  const app = await createHarness();
  await app.ready();

  // Setup prompt overlay is visible in preview mode -> native back is enabled.
  assert.equal(app.plugin.hasListener('backPressed'), true);
  assert.equal(app.plugin.enabledCalls.at(-1), true);
  assert.match(app.contents.attendanceContent.innerHTML, /setup-prompt/);

  app.plugin.triggerBack();
  assert.doesNotMatch(app.contents.attendanceContent.innerHTML, /setup-prompt/);
  assert.equal(app.getCurrentView(), 'attendance');
  assert.equal(app.plugin.enabledCalls.at(-1), false);
});

test('back closes open dialogs before stepping through sub-screens and returning to Attendance Preview', async () => {
  const app = await createHarness({ timetable: sampleTimetable() });
  await app.ready();

  // Root screen with saved timetable has no overlay -> native back disabled for normal exit.
  assert.equal(app.plugin.enabledCalls.at(-1), false);

  // Open class popup on Attendance Preview, then dismiss with back.
  await app.contents.attendanceContent.events.click({
    target: { closest: () => ({ dataset: { action: 'inspect-class', id: 'c-1' } }) },
  });
  assert.equal(app.dialogs.attendanceDialog.open, true);
  assert.equal(app.plugin.enabledCalls.at(-1), true);

  app.plugin.triggerBack();
  assert.equal(app.dialogs.attendanceDialog.open, false);
  assert.equal(app.getCurrentView(), 'attendance');
  assert.equal(app.plugin.enabledCalls.at(-1), false);

  // Navigate to Settings -> Semesters -> Options dialog, then step back cleanly.
  app.navigation.showView('settings');
  assert.equal(app.plugin.enabledCalls.at(-1), true);
  await app.contents.settingsContent.events.click({
    target: { closest: () => ({ dataset: { settingsAction: 'semesters' } }) },
  });
  await app.contents.settingsContent.events.click({
    target: { closest: () => ({ dataset: { settingsAction: 'options', id: app.semesters.read().activeId } }) },
  });
  assert.equal(app.dialogs.settingsDialog.open, true);

  app.plugin.triggerBack();
  assert.equal(app.dialogs.settingsDialog.open, false);
  assert.equal(app.getCurrentView(), 'settings');
  assert.match(app.contents.settingsContent.innerHTML, /Semesters/);

  app.plugin.triggerBack();
  assert.equal(app.getCurrentView(), 'settings');
  assert.match(app.contents.settingsContent.innerHTML, /Manage your semesters/);

  app.plugin.triggerBack();
  assert.equal(app.getCurrentView(), 'attendance');
  assert.equal(app.plugin.enabledCalls.at(-1), false);
});

test('back navigates Timetable workflow stages in reverse and returns to Attendance Preview', async () => {
  const app = await createHarness({ timetable: sampleTimetable() });
  await app.ready();

  app.navigation.showView('timetable');
  await app.contents.timetableContent.events.click({
    target: { closest: () => ({ dataset: { action: 'edit-timetable' } }) },
  });
  assert.match(app.contents.timetableContent.innerHTML, /Monday/);

  // Advance to Review, open a dialog, then step back through every screen.
  await app.contents.timetableContent.events.click({
    target: { closest: () => ({ dataset: { action: 'day', day: 'Saturday' } }) },
  });
  await app.contents.timetableContent.events.click({
    target: { closest: () => ({ dataset: { action: 'next-day' } }) },
  });
  assert.match(app.contents.timetableContent.innerHTML, /Check your timetable and save/);

  // Review -> Schedule (Saturday) -> Subjects -> Saved -> Attendance Preview
  app.plugin.triggerBack();
  assert.match(app.contents.timetableContent.innerHTML, /Saturday/);

  app.plugin.triggerBack();
  assert.match(app.contents.timetableContent.innerHTML, /Add the subjects for this semester/);

  app.plugin.triggerBack();
  assert.match(app.contents.timetableContent.innerHTML, /Your weekly class schedule/);
  assert.equal(app.getCurrentView(), 'timetable');

  app.plugin.triggerBack();
  assert.equal(app.getCurrentView(), 'attendance');
  assert.equal(app.plugin.enabledCalls.at(-1), false);
});

test('back steps out of Timetable storage screen to empty state before returning to Attendance Preview', async () => {
  const app = await createHarness({ nativeTimetable: true });
  await app.ready();

  app.navigation.showView('timetable');
  await app.contents.timetableContent.events.click({
    target: { closest: () => ({ dataset: { action: 'setup' } }) },
  });
  assert.match(app.contents.timetableContent.innerHTML, /Storage location/);

  app.plugin.triggerBack();
  assert.match(app.contents.timetableContent.innerHTML, /No timetable yet/);
  assert.equal(app.getCurrentView(), 'timetable');

  app.plugin.triggerBack();
  assert.equal(app.getCurrentView(), 'attendance');
});

test('back returns from Attendance Management to Attendance Preview after dismissing open popup', async () => {
  const app = await createHarness({ timetable: sampleTimetable() });
  await app.ready();

  app.navigation.showView('management');
  assert.equal(app.plugin.enabledCalls.at(-1), true);

  app.dialogs.managementDialog.open = true;
  app.plugin.triggerBack();
  assert.equal(app.dialogs.managementDialog.open, false);
  assert.equal(app.getCurrentView(), 'management');

  app.plugin.triggerBack();
  assert.equal(app.getCurrentView(), 'attendance');
  assert.equal(app.plugin.enabledCalls.at(-1), false);
});
