import { loadPartials } from './partials.js';
import { setupNavigation } from './navigation.js';
import { templates } from './templates.js';
import { setupTimetable } from './timetable/controller.js';
import { setupAttendance } from './attendance/controller.js';
import { setupSettings } from './settings/controller.js';
import { createSemesterStorage } from './storage/semester-storage.js';
import { createPortableManager } from './storage/portable-manager.js';
import { setupStorageRecovery } from './storage/recovery.js';

async function startApp() {
  const status = document.querySelector('.loading-status');

  try {
    loadPartials(templates);
    let portable;
    const semesters = createSemesterStorage({ onChange: () => portable?.scheduleSync() });
    portable = createPortableManager(semesters);
    let navigation;
    let settings;
    let attendance;
    let timetable;
    let mountedId;
    let loading = true;
    let currentView = 'attendance';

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
        label.textContent = `${name} · Active semester`;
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
      });
      const nextTimetable = setupTimetable(document, storage.timetable, {
        onChange: saved => nextAttendance.setTimetable(saved),
        onBeforeSave: () => nextAttendance.flushHistory(),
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
    }

    const ready = mount(semesters.read().activeId);
    settings = setupSettings(document, semesters, {
      portable,
      onChange: (id, options) => mount(id, options),
      isBusy: () => loading || attendance.isBusy() || timetable.isBusy(),
    });
    navigation = setupNavigation(document, window, name => {
      currentView = name;
      timetable.onNavigate(name);
      attendance.onNavigate(name);
      settings.onNavigate(name);
      if (name === 'settings') settings.refresh();
    });
    await ready;
    // Resume without prompting. Permission failures remain visible in Settings.
    void portable.refresh().catch(() => {});
    window.addEventListener('focus', () => { void portable.refresh().catch(() => {}); });
    status.remove();
  } catch (error) {
    status.textContent = `Bunkish could not load. ${error.message} Existing data was preserved.`;
    status.setAttribute('role', 'alert');
    console.error(error);
    try { setupStorageRecovery(document, status); }
    catch (recoveryError) { status.textContent += ` Recovery is unavailable: ${recoveryError.message}`; }
  }
}

void startApp();
