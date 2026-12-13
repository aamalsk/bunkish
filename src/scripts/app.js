import { showWelcome } from './welcome.js';
import { createUpdater } from './updater/controller.js';
import { setupUpdaterDialog } from './updater/view.js';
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
import { requireNativePlugin } from './native-plugins.js';

export async function startApp({ root = globalThis.document, host = globalThis.window, storage = null, backPlugin, updaterPlugin, welcomePlugin } = {}) {
  const document = root;
  const window = host;
  const status = document.querySelector('.loading-status');

  try {
    if (!storage) {
      for (const name of ['DatasetStorage', 'RestoreStorage', 'BackNavigation']) requireNativePlugin(name);
    }
    loadPartials(templates, document);
    if (welcomePlugin || !storage) await showWelcome(document, welcomePlugin || requireNativePlugin('Welcome'));
    const semesters = storage || createSemesterStorage();
    if (window.location.hash === '#storage') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      await openStorage(document, status, semesters, { prompt: true });
    } else await openStorage(document, status, semesters, { allowUnconfigured: true });
    const restoration = createRestoreManager(semesters);
    let navigation;
    let backNavigation;
    let settings;
    let updater;
    let updaterDialog;
    const syncUi = () => { backNavigation?.sync(); queueMicrotask(() => updater?.wake()); };
    let attendance;
    let timetable;
    let mountedId;
    let hasMountedViews = false;
    let loading = true;
    let currentView = 'attendance';
    let storageRequest = false;
    let cancelStorage = null;
    let validating = false;
    let foregroundPending = false;
    let foregroundValidation = Promise.resolve();
    let backgroundVersion = 0;
    let destroyed = false;
    const recoveryChanges = new Map();
    let recoveryId = 0;
    const connectionBlocked = () => validating || semesters.connectionUncertain || semesters.connectionUnavailable;

    function retainUnsaved(snapshot = null) {
      if (!snapshot && connectionBlocked()) return;
      snapshot ||= semesters.read();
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

    function blockUnconfirmedViews(message = semesters.integrityProblem || 'Confirm your data folder in Settings before viewing attendance or recommendations.', labelText = 'Data folder connection unconfirmed', resetSettings = true) {
      hasMountedViews = true;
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
      if (resetSettings) settings?.reset();
    }

    const removeIntegrityListener = semesters.onIntegrityFailure?.((message, snapshot) => {
      retainUnsaved(snapshot);
      timetable?.pause();
      attendance?.pause();
      blockUnconfirmedViews(message, 'Dataset integrity problem');
    });

    async function selectStorage({ startTimetable = false, existingOnly = false } = {}) {
      if (storageRequest || validating) return false;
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
        const connected = await openStorage(document, status, semesters, {
          prompt: true, cancellable: true,
          selectImmediately: existingOnly, existingOnly,
          onStateChange: state => { cancelStorage = state?.cancel || null; },
        });
        if (!connected) { if (connectionBlocked()) blockUnconfirmedViews(); return false; }
        try { await mount(semesters.read().activeId, { force: true }); }
        catch (error) {
          // The connection is already durable. Reload from it if mounting fails.
          blockUnconfirmedViews();
          throw error;
        }
        settings.reset();
        if (startTimetable) await timetable?.startSetup({ onlyIfEmpty: true });
        return true;
      } catch (error) {
        if (connectionBlocked()) blockUnconfirmedViews();
        throw error;
      } finally {
        storageRequest = false;
        cancelStorage = null;
        if (foregroundPending) await onVisibility();
        if (!connectionBlocked() && timetable === previousTimetable) { previousTimetable?.resume(); previousTimetable?.onNavigate(currentView); }
        if (!connectionBlocked() && attendance === previousAttendance) { previousAttendance?.resume(); previousAttendance?.onNavigate(currentView); }
        if (!connectionBlocked() && mountedId) updateLabels();
        backNavigation?.sync();
      }
    }

    function updateLabels() {
      if (connectionBlocked()) return;
      const data = semesters.read();
      const item = data.semesters.find(item => item.id === data.activeId);
      for (const id of ['attendance', 'timetable', 'management']) {
        const view = document.querySelector(`#${id}-view`);
        let label = view.querySelector('.active-semester-label');
        if (!label) {
          label = document.createElement('p');
          label.className = 'active-semester-label';
          view.prepend(label);
        }
        label.textContent = semesters.configured ? `${item.name} · ${item.tracking.endedOn ? `Ended ${item.tracking.endedOn}` : 'Active semester'}` : 'Preview mode · No storage folder selected';
      }
    }

    async function mount(id, { force = false } = {}) {
      if (id === mountedId && !force) { updateLabels(); return; }
      loading = true;
      let nextAttendance = null;
      let nextTimetable = null;
      try {
        attendance?.destroy();
        timetable?.destroy();
        attendance = null;
        timetable = null;
        mountedId = null;
        if (hasMountedViews) {
          for (const name of ['attendance', 'timetable', 'management']) {
            const template = document.createElement('template');
            template.innerHTML = templates[`src/views/${name}.html`];
            document.querySelector(`#${name}-view`).replaceWith(template.content.firstElementChild);
          }
          navigation?.showView(currentView);
        }
        hasMountedViews = true;
        const storage = semesters.stores(id);
        const current = semesters.read();
        const retained = unsavedChanges().find(entry => entry.folder && entry.folder === semesters.connectionIdentity
          && entry.data.datasetId === current.datasetId && entry.baseRevision === current.revision && entry.semesterId === id);
        nextAttendance = setupAttendance(document, storage.attendance, {
          retainedAttendance: retained?.changes.attendance,
          getPreferences: () => settings ? settings.readPreferences() : semesters.read().settings,
          onOpenTimetable: () => {
            navigation?.showView('timetable');
            void timetable?.startSetup();
          },
          onBackStateChange: syncUi,
        });
        nextTimetable = setupTimetable(document, storage.timetable, {
          retainedDraft: retained?.changes.draft,
          onBeforeSetup: async () => {
            if (semesters.configured) return true;
            await selectStorage({ startTimetable: true });
            // Folder selection mounts fresh controllers for the selected dataset.
            return false;
          },
          onChange: (saved, committed) => nextAttendance.setTimetable(saved, committed),
          onBeforeSave: () => nextAttendance.beginTimetableSave(),
          onAfterSave: () => nextAttendance.endTimetableSave(),
          onBackStateChange: syncUi,
        });
        const mountedForView = currentView;
        nextAttendance.onNavigate(mountedForView);
        nextTimetable.onNavigate(mountedForView);
        await Promise.all([nextAttendance.ready, nextTimetable.ready]);
        if (destroyed) {
          nextAttendance.destroy();
          nextTimetable.destroy();
          return;
        }
        attendance = nextAttendance;
        timetable = nextTimetable;
        mountedId = id;
        if (currentView !== mountedForView) {
          attendance.onNavigate(currentView);
          timetable.onNavigate(currentView);
        }
        navigation?.showView(currentView);
        updateLabels();
      } catch (error) {
        nextAttendance?.destroy();
        nextTimetable?.destroy();
        attendance = null;
        timetable = null;
        mountedId = null;
        blockUnconfirmedViews(
          connectionBlocked() ? undefined : 'Could not load the active semester views. Retry in Settings or select your data folder.',
          connectionBlocked() ? undefined : 'Views unavailable',
          false,
        );
        navigation?.showView(currentView);
        throw error;
      } finally {
        loading = false;
        backNavigation?.sync();
      }
      if (foregroundPending) await onVisibility();
      backNavigation?.sync();
    }

    const ready = mount(semesters.read().activeId);
    settings = setupSettings(document, semesters, {
      getUpdater: () => updater,
      restoration,
      onPreferencesChange: () => {
        if (!connectionBlocked()) attendance?.refreshPreferences();
      },
      onChange: async (id, options) => {
        await mount(id, options);
        attendance?.refreshPreferences();
      },
      isBusy: () => validating || storageRequest || loading || semesters.isBusy() || Boolean(attendance?.isBusy()) || Boolean(timetable?.isBusy()),
      isPreferenceBusy: () => validating || storageRequest || loading || Boolean(attendance?.isBusy()) || Boolean(timetable?.isBusy()),
      onReconnect: () => selectStorage(),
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
      onBackStateChange: syncUi,
    });
    // Supplying storage is the existing automated-test injection boundary.
    if (updaterPlugin || !storage) {
      updaterDialog = setupUpdaterDialog(document, () => updater);
      let settingsKey = '';
      let updatePreferences = {};
      updater = createUpdater({
        plugin: () => updaterPlugin || requireNativePlugin('AppUpdater'),
        preferences: {
          get: () => {
            if (!connectionBlocked()) updatePreferences = semesters.read().settings;
            return updatePreferences;
          },
          canSave: () => semesters.configured && !connectionBlocked(),
          save: value => semesters.patchSettings({ automaticallyCheckUpdates: value.automaticallyCheckUpdates }),
        },
        canPresent: () => !document.hidden && !loading && !validating && !storageRequest
          && !semesters.isBusy() && !attendance?.isBusy() && !timetable?.isBusy() && !settings.isBusy()
          && ['attendance', 'settings'].includes(currentView)
          && !Array.from(document.querySelectorAll('dialog')).some(item => item.open),
        prepareInstall: async () => {
          // The modal blocks new edits while these queues drain.
          await foregroundValidation;
          if (validating || storageRequest || loading || settings.isBusy()) throw new Error('Wait for the current data operation, then download the update again.');
          if (!connectionBlocked()) {
            await timetable?.flushDraft();
            await attendance?.flushHistory();
          }
          if (semesters.isBusy() || attendance?.isBusy() || timetable?.isBusy() || unsavedChanges().length) {
            throw new Error('Save or resolve pending data changes before installing an update.');
          }
        },
        onChange: state => {
          updaterDialog.render(state);
          const key = `${state.mode}:${state.version}:${updater?.enabled}:${updater?.saving}`;
          if (key !== settingsKey) { settingsKey = key; settings.refresh(); }
        },
        onBackStateChange: () => backNavigation?.sync(),
      });
    }
    navigation = setupNavigation(document, window, name => {
      currentView = name;
      if (!connectionBlocked()) { timetable?.onNavigate(name); attendance?.onNavigate(name); }
      settings.onNavigate(name);
      if (name === 'settings') settings.refresh();
      updater?.wake();
      backNavigation?.sync();
    });
    backNavigation = setupBackNavigation({
      plugin: backPlugin,
      overlay: { isOpen: () => Boolean(updater?.state.visible), handleBack: () => updater?.handleBack() },
      getCurrentView: () => currentView,
      isBusy: () => validating || storageRequest || loading || (semesters.isBusy() && !(currentView === 'settings' && settings.isSavingPreferences())) || Boolean(timetable?.isBusy()) || Boolean(attendance?.isBusy()),
      onBusyBack: () => {
        if (storageRequest) { cancelStorage?.(); return; }
        if (connectionBlocked()) { navigation.showView('settings'); return; }
        void timetable?.flushDraft().catch(() => navigation.showView('timetable'));
        void attendance?.flushHistory().catch(() => navigation.showView('attendance'));
      },
      showRootView: () => navigation.showView('attendance'),
      handlers: {
        attendance: () => attendance,
        management: () => attendance,
        timetable: () => timetable,
        settings: () => settings,
      },
    });
    await Promise.all([ready, backNavigation.ready]);
    function onVisibility() {
      foregroundValidation = revalidateVisibility();
      return foregroundValidation;
    }
    async function revalidateVisibility() {
      if (document.hidden) {
        updater?.background();
        backgroundVersion++;
        if (!storageRequest && !connectionBlocked()) void timetable?.flushDraft().catch(() => {});
        return;
      }
      if (connectionBlocked() || !semesters.configured) { updater?.foreground(); return; }
      if (storageRequest || loading) { foregroundPending = true; return; }
      foregroundPending = false;
      retainUnsaved();
      validating = true;
      timetable?.pause();
      attendance?.pause();
      blockUnconfirmedViews('Checking the data folder. Attendance and recommendations are paused until validation finishes.', 'Checking dataset…', false);
      try {
        let checkedVersion;
        do {
          checkedVersion = backgroundVersion;
          await semesters.revalidate();
        } while (!document.hidden && checkedVersion !== backgroundVersion && !destroyed);
      }
      catch { /* The integrity listener exposes the problem and recovery options. */ }
      finally {
        validating = false;
        if (!destroyed && !document.hidden && !connectionBlocked()) {
          if (mountedId) {
            timetable?.resume();
            attendance?.resume();
            timetable?.onNavigate(currentView);
            attendance?.onNavigate(currentView);
            updateLabels();
          } else {
            blockUnconfirmedViews(
              'Could not load the active semester views. Retry in Settings or select your data folder.',
              'Views unavailable',
              false,
            );
          }
          settings.refresh();
        }
        if (!destroyed) { backNavigation.sync(); updater?.foreground(); }
      }
    }
    const wakeUpdater = () => { queueMicrotask(() => updater?.wake()); };
    document.addEventListener('click', wakeUpdater);
    document.addEventListener('close', wakeUpdater, true);
    document.addEventListener('visibilitychange', onVisibility);
    backNavigation.sync();
    status.remove();
    updater?.foreground();
    return { semesters, selectStorage, navigation, updater, get settings() { return settings; }, get timetable() { return timetable; }, get attendance() { return attendance; },
      recoveryChanges: unsavedChanges,
      destroy() { destroyed = true; updater?.destroy(); updaterDialog?.destroy(); removeIntegrityListener?.(); attendance?.destroy(); timetable?.destroy(); settings.destroy(); backNavigation.destroy(); document.removeEventListener('visibilitychange', onVisibility); document.removeEventListener('click', wakeUpdater); document.removeEventListener('close', wakeUpdater, true); } };
  } catch (error) {
    status.textContent = `Bunkish could not load. ${error.message} Existing data was preserved.`;
    status.setAttribute('role', 'alert');
    console.error(error);
  }
}

if (globalThis.document && globalThis.window) void startApp();
