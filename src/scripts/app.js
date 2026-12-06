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

export async function startApp({ root = globalThis.document, host = globalThis.window, storage = null } = {}) {
  const document = root;
  const window = host;
  const status = document.querySelector('.loading-status');

  try {
    loadPartials(templates, document);
    const semesters = storage || createSemesterStorage();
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
    const recoveryChanges = new Map();
    let recoveryId = 0;
    const connectionBlocked = () => semesters.connectionUncertain || semesters.connectionUnavailable;

    function retainUnsaved() {
      if (connectionBlocked()) return;
      const snapshot = semesters.read();
      const draft = timetable?.unsavedDraft();
      const history = attendance?.unsavedAttendance();
      if (!draft && !history) return;
      const item = snapshot.semesters.find(item => item.id === mountedId);
      if (!item) return;
      const folder = semesters.connectionIdentity;
      const key = `${folder}:${snapshot.datasetId}:${item.id}:${snapshot.revision}`;
      const changes = { ...recoveryChanges.get(key)?.changes };
      if (draft) changes.draft = draft;
      if (history) changes.attendance = history;
      Object.assign(item, changes);
      const source = folder?.replace(/^com\.android\.externalstorage\.documents:/, '');
      recoveryChanges.set(key, { id: `recovery-${++recoveryId}`, folder, name: source ? `${source} · ${item.name}` : item.name, semesterId: item.id,
        baseRevision: snapshot.revision, changes, data: snapshot });
    }

    function unsavedChanges() {
      if (!connectionBlocked()) {
        const current = semesters.read();
        for (const [key, entry] of recoveryChanges) {
          if (entry.folder !== semesters.connectionIdentity || entry.data.datasetId !== current.datasetId) continue;
          const item = current.semesters.find(item => item.id === entry.semesterId);
          if (item && Object.entries(entry.changes).every(([name, value]) => JSON.stringify(item[name]) === JSON.stringify(value))) recoveryChanges.delete(key);
        }
      }
      return [...recoveryChanges.values()];
    }

    function blockUnconfirmedViews(message = 'Confirm your data folder in Settings before viewing attendance or recommendations.', labelText = 'Data folder connection unconfirmed') {
      for (const name of ['attendance', 'management', 'timetable']) {
        const view = document.querySelector(`#${name}-view`);
        const label = view.querySelector('.active-semester-label');
        if (label) label.textContent = labelText;
        const content = view.querySelector(`[data-${name}-content]`);
        if (content) {
          content.innerHTML = '<section class="panel"><p role="status" data-connection-message></p></section>';
          content.querySelector('[data-connection-message]').textContent = message;
        }
      }
      settings?.reset();
    }

    async function selectStorage({ startTimetable = false, existingOnly = false } = {}) {
      if (storageRequest) return false;
      storageRequest = true;
      const previousTimetable = timetable;
      const previousAttendance = attendance;
      backNavigation?.sync();
      try {
        if (loading) throw new Error('Wait for the current views to finish loading.');
        await previousTimetable?.suspend({ preserveOnFailure: true });
        await previousAttendance?.suspend({ preserveOnFailure: true });
        retainUnsaved();
        blockUnconfirmedViews('Opening a data folder. Attendance and recommendations are paused until it finishes.', 'Opening data folder…');
        const connected = existingOnly ? await semesters.connect({ existingOnly: true }) : await openStorage(document, status, semesters, {
          prompt: true, cancellable: true,
          onStateChange: state => { cancelStorage = state?.cancel || null; },
        });
        if (!connected) { if (connectionBlocked()) blockUnconfirmedViews(); return false; }
        try { await mount(semesters.read().activeId, { force: true }); }
        catch (error) {
          // The connection is already durable. Reload from it if mounting fails.
          loading = false;
          blockUnconfirmedViews();
          throw error;
        }
        settings.reset();
        if (startTimetable) await timetable.startSetup({ onlyIfEmpty: true });
        return true;
      } catch (error) {
        if (connectionBlocked()) blockUnconfirmedViews();
        throw error;
      } finally {
        if (!connectionBlocked() && timetable === previousTimetable) { previousTimetable?.resume(); previousTimetable?.onNavigate(currentView); }
        if (!connectionBlocked() && attendance === previousAttendance) { previousAttendance?.resume(); previousAttendance?.onNavigate(currentView); }
        if (!connectionBlocked()) updateLabels();
        storageRequest = false;
        cancelStorage = null;
        backNavigation?.sync();
      }
    }

    function updateLabels() {
      if (connectionBlocked()) return;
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
      timetable?.destroy();
      if (mountedId) {
        for (const name of ['attendance', 'timetable', 'management']) {
          const template = document.createElement('template');
          template.innerHTML = templates[`src/views/${name}.html`];
          document.querySelector(`#${name}-view`).replaceWith(template.content.firstElementChild);
        }
      }
      const storage = semesters.stores(id);
      const current = semesters.read();
      const retained = unsavedChanges().find(entry => entry.folder && entry.folder === semesters.connectionIdentity
        && entry.data.datasetId === current.datasetId && entry.baseRevision === current.revision && entry.semesterId === id);
      const nextAttendance = setupAttendance(document, storage.attendance, {
        retainedAttendance: retained?.changes.attendance,
        onOpenTimetable: () => {
          navigation?.showView('timetable');
          void timetable.startSetup();
        },
        onBackStateChange: () => backNavigation?.sync(),
      });
      const nextTimetable = setupTimetable(document, storage.timetable, {
        retainedDraft: retained?.changes.draft,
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
      onOpenFolder: () => {
        if (!semesters.native) throw new Error('Folder selection is available in the Android app.');
        return selectStorage({ existingOnly: true });
      },
      isBusy: () => storageRequest || loading || semesters.isBusy() || attendance.isBusy() || timetable.isBusy(),
      onReconnect: async () => {
        if (!semesters.native) throw new Error('Folder selection is available in the Android app.');
        return selectStorage();
      },
      getRecoveryChanges: unsavedChanges,
      onSaveRecovery: async id => {
        const entry = [...recoveryChanges.entries()].find(([, value]) => value.id === id);
        if (!entry) throw new Error('These unsaved changes are already saved.');
        const result = await semesters.createRecoveryBackup(entry[1].data);
        if (result?.cancelled) return false;
        if (result?.verified !== true) throw new Error('The recovery backup could not be verified. Unsaved changes were kept.');
        recoveryChanges.delete(entry[0]);
        return true;
      },
      onBackStateChange: () => backNavigation?.sync(),
    });
    navigation = setupNavigation(document, window, name => {
      currentView = name;
      if (!connectionBlocked()) { timetable.onNavigate(name); attendance.onNavigate(name); }
      settings.onNavigate(name);
      if (name === 'settings') settings.refresh();
      backNavigation?.sync();
    });
    backNavigation = setupBackNavigation({
      getCurrentView: () => currentView,
      isBusy: () => storageRequest || semesters.isBusy() || timetable.isBusy() || attendance.isBusy(),
      onBusyBack: () => {
        if (storageRequest) { cancelStorage?.(); return; }
        if (connectionBlocked()) { navigation.showView('settings'); return; }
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
    const onVisibility = () => {
      if (document.hidden && !storageRequest && !connectionBlocked()) void timetable.flushDraft().catch(() => {});
    };
    const onUnload = event => {
      if (recoveryChanges.size || timetable.isBusy() || attendance.isBusy()) { event.preventDefault(); event.returnValue = ''; }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onUnload);
    backNavigation.sync();
    status.remove();
    return { semesters, selectStorage, navigation, get settings() { return settings; }, get timetable() { return timetable; }, get attendance() { return attendance; },
      recoveryChanges: unsavedChanges,
      destroy() { attendance.destroy(); timetable.destroy(); settings.destroy(); backNavigation.destroy(); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('beforeunload', onUnload); } };
  } catch (error) {
    status.textContent = `Bunkish could not load. ${error.message} Existing data was preserved.`;
    status.setAttribute('role', 'alert');
    console.error(error);
  }
}

if (globalThis.document && globalThis.window) void startApp();
