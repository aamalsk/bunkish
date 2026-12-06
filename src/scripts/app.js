import { loadPartials } from './partials.js';
import { setupNavigation } from './navigation.js';
import { templates } from './templates.js';
import { setupTimetable } from './timetable/controller.js';
import { setupAttendance } from './attendance/controller.js';
import { setupSettings } from './settings/controller.js';
import { createSemesterStorage } from './storage/semester-storage.js';
import { createRestoreManager } from './storage/restore.js';
import { openStorage } from './storage/recovery.js';
import { setupBackNavigation } from './back-navigation.js';

async function startApp() {
  const status = document.querySelector('.loading-status');

  try {
    loadPartials(templates);
    const semesters = createSemesterStorage();
    if (window.location.hash === '#storage') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      await openStorage(document, status, semesters, { prompt: true });
    } else await openStorage(document, status, semesters, { allowUnconfigured: true });
    const restoration = createRestoreManager(semesters);
    let navigation;
    let backNavigation;
    let settings;
    let attendance;
    let timetable;
    let mountedId;
    let loading = true;
    let currentView = 'attendance';
    let storageRequest = false;
    let cancelStorage = null;

    async function selectStorage({ startTimetable = false } = {}) {
      if (storageRequest) return false;
      storageRequest = true;
      backNavigation?.sync();
      try {
        const connected = await openStorage(document, status, semesters, {
          prompt: true, cancellable: true,
          onStateChange: state => { cancelStorage = state?.cancel || null; },
        });
        if (!connected) return false;
        await mount(semesters.read().activeId, { force: true });
        settings.refresh();
        if (startTimetable) await timetable.startSetup();
        return true;
      } finally {
        storageRequest = false;
        cancelStorage = null;
        backNavigation?.sync();
      }
    }

    function updateLabels() {
      const data = semesters.read();
      const name = data.semesters.find(item => item.id === data.activeId).name;
      for (const id of ['attendance', 'timetable', 'management']) {
        const view = document.querySelector(`#${id}-view`);
        let label = view.querySelector('.active-semester-label');
        if (!label) {
          label = document.createElement('p');
          label.className = 'active-semester-label';
          view.prepend(label);
        }
        label.textContent = semesters.configured ? `${name} · Active semester` : 'Preview mode · No storage folder selected';
      }
    }

    async function mount(id, { force = false } = {}) {
      if (id === mountedId && !force) { updateLabels(); return; }
      loading = true;
      attendance?.destroy();
      if (mountedId) {
        for (const name of ['attendance', 'timetable', 'management']) {
          const template = document.createElement('template');
          template.innerHTML = templates[`src/views/${name}.html`];
          document.querySelector(`#${name}-view`).replaceWith(template.content.firstElementChild);
        }
      }
      const storage = semesters.stores(id);
      const nextAttendance = setupAttendance(document, storage.attendance, {
        onOpenTimetable: () => {
          navigation?.showView('timetable');
          void timetable.startSetup();
        },
        onBackStateChange: () => backNavigation?.sync(),
      });
      const nextTimetable = setupTimetable(document, storage.timetable, {
        onBeforeSetup: async () => {
          if (semesters.configured) return true;
          await selectStorage({ startTimetable: true });
          // Folder selection mounts fresh controllers for the selected dataset.
          return false;
        },
        onChange: saved => nextAttendance.setTimetable(saved),
        onBeforeSave: () => nextAttendance.flushHistory(),
        onBackStateChange: () => backNavigation?.sync(),
      });
      attendance = nextAttendance;
      timetable = nextTimetable;
      attendance.onNavigate(currentView);
      timetable.onNavigate(currentView);
      navigation?.showView(currentView);
      await Promise.all([attendance.ready, timetable.ready]);
      mountedId = id;
      updateLabels();
      loading = false;
      backNavigation?.sync();
    }

    const ready = mount(semesters.read().activeId);
    settings = setupSettings(document, semesters, {
      restoration,
      onChange: (id, options) => mount(id, options),
      isBusy: () => storageRequest || loading || semesters.isBusy() || attendance.isBusy() || timetable.isBusy(),
      onReconnect: async () => {
        if (!semesters.native) throw new Error('Folder selection is available in the Android app.');
        if (loading || semesters.isBusy() || attendance.isSaving()) throw new Error('Wait for the current save to finish.');
        if (!semesters.configured) { await selectStorage(); return; }
        if (!window.confirm('Reopen storage setup? Any changes still marked unsaved will be lost. Saved folder data will be preserved.')) return;
        window.location.hash = 'storage';
        window.location.reload();
      },
      onBackStateChange: () => backNavigation?.sync(),
    });
    navigation = setupNavigation(document, window, name => {
      currentView = name;
      timetable.onNavigate(name);
      attendance.onNavigate(name);
      settings.onNavigate(name);
      if (name === 'settings') settings.refresh();
      backNavigation?.sync();
    });
    backNavigation = setupBackNavigation({
      getCurrentView: () => currentView,
      isBusy: () => storageRequest || semesters.isBusy() || timetable.isBusy() || attendance.isBusy(),
      onBusyBack: () => {
        if (storageRequest) { cancelStorage?.(); return; }
        void timetable.flushDraft().catch(() => navigation.showView('timetable'));
        void attendance.flushHistory().catch(() => navigation.showView('attendance'));
      },
      showRootView: () => navigation.showView('attendance'),
      handlers: {
        attendance: () => attendance,
        management: () => attendance,
        timetable: () => timetable,
        settings: () => settings,
      },
    });
    await ready;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void timetable.flushDraft().catch(() => {});
    });
    window.addEventListener('beforeunload', event => {
      if (timetable.isBusy()) { event.preventDefault(); event.returnValue = ''; }
    });
    backNavigation.sync();
    status.remove();
  } catch (error) {
    status.textContent = `Bunkish could not load. ${error.message} Existing data was preserved.`;
    status.setAttribute('role', 'alert');
    console.error(error);
  }
}

void startApp();
