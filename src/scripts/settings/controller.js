import { animateChange, readSwitchMotion, restoreSwitchMotion } from '../motion.js';
import { escapeHtml, icon } from '../timetable/render.js';
import { updatesSettings } from '../updater/view.js';
import { localDateIso } from '../attendance/model.js';

export function setupSettings(root, semesters, { onChange = async () => {}, onPreferencesChange = () => {}, isBusy = () => false, isPreferenceBusy = isBusy, restoration = null, onBackStateChange = () => {}, onReconnect = async () => {}, getRecoveryChanges = () => [], onSaveRecovery = async () => {}, getUpdater = () => null } = {}) {
  const view = root.querySelector('#settings-view');
  const content = view.querySelector('[data-settings-content]');
  const dialog = view.querySelector('[data-settings-dialog]');
  const dialogContent = dialog.querySelector('[data-dialog-content]');
  const error = dialog.querySelector('[data-dialog-error]');
  let page = 'settings';
  let busy = false;
  let message = '';
  let pendingRestore = null;
  let preferenceVersion = 0;
  let preferenceGeneration = 0;
  let optimisticPreference = null;
  let preferenceSaves = 0;
  let destroyed = false;

  function readPreferences(preferences = semesters.read().settings) {
    return optimisticPreference && optimisticPreference.connectionVersion === semesters.connectionVersion
      ? { ...preferences, treatUnverifiedAsPresent: optimisticPreference.value }
      : preferences;
  }

  async function toggleUnverified() {
    if (isPreferenceBusy()) throw new Error('Please wait for the current save or folder selection to finish.');
    const version = ++preferenceVersion;
    const generation = preferenceGeneration;
    const connectionVersion = semesters.connectionVersion;
    const value = readPreferences().treatUnverifiedAsPresent === false;
    const active = () => !destroyed && generation === preferenceGeneration && connectionVersion === semesters.connectionVersion;
    const current = () => active() && version === preferenceVersion;
    optimisticPreference = { value, connectionVersion };
    preferenceSaves++;
    message = '';
    render();
    onPreferencesChange();
    content.querySelector('[data-settings-action="toggle-unverified"]')?.focus();
    try {
      // Merge inside the repository queue, against the latest committed settings.
      await semesters.patchSettings({ treatUnverifiedAsPresent: value });
      if (!current()) return;
      optimisticPreference = null;
      onPreferencesChange();
    } catch (problem) {
      if (!active()) return;
      if (current()) {
        // Confirm the old state against SAF. Never guess after a lost response,
        // recover a journal automatically, or adopt external edits into the cache.
        try { await semesters.revalidate(); } catch { /* Existing integrity handling requires reconnection/recovery. */ }
        if (!active()) return;
        if (current()) {
          optimisticPreference = null;
          onPreferencesChange();
        }
      }
      message = `Could not save an attendance preference. ${problem.message || 'Storage is unavailable.'}`;
    } finally {
      preferenceSaves--;
      if (active()) render();
    }
  }

  function renderRecovery() {
    const recoveries = getRecoveryChanges();
    if (recoveries.length) content.innerHTML += `<p class="settings-message" role="status">Unsaved changes are kept only while Bunkish stays open. Save a recovery backup before closing the app. Reopen the original folder to retry unchanged data; conflicting changes are kept separate.</p>${recoveries.map(item => `<button class="settings-row" data-settings-action="save-recovery" data-id="${item.id}">Save unsaved changes: ${escapeHtml(item.name)}</button>`).join('')}`;
  }

  function updatesEntry() {
    return getUpdater() ? `<button class="settings-row settings-option" data-settings-action="updates">
      <span class="settings-option-label">${icon('refresh-ccw-dot')}<span>App updates</span></span>
    </button>` : '';
  }

  function render() {
    const switches = readSwitchMotion(content);
    renderContent();
    restoreSwitchMotion(content, switches);
  }

  function renderContent() {
    if (semesters.connectionUncertain || semesters.connectionUnavailable) {
      content.innerHTML = '<h2>Confirm your data folder</h2><p role="alert">The active folder connection could not be confirmed. Attendance recommendations and dataset operations are paused. Open or reconnect a folder to continue.</p><button class="settings-row" data-settings-action="storage">Select data folder</button>';
      if (message) content.innerHTML += `<p class="settings-message" role="status">${escapeHtml(message)}</p>`;
      if (getUpdater()) {
        if (page === 'updates') content.innerHTML = updatesSettings(getUpdater(), false) + content.innerHTML;
        else content.innerHTML += `<div class="settings-list">${updatesEntry()}</div>`;
      }
      if (semesters.integrityProblem) content.querySelector('[role="alert"]').textContent = semesters.integrityProblem;
      renderRecovery();
      content.querySelectorAll('button').forEach(button => { button.disabled = button.disabled || busy; });
      onBackStateChange();
      return;
    }
    const data = semesters.read();
    const preferences = readPreferences(data.settings);
    content.innerHTML = `${page === 'general' ? `<div class="workflow-heading">
      <button class="icon-button" data-settings-action="back" aria-label="Back to Settings">${icon('back')}</button>
      <h2 data-screen-heading tabindex="-1">General</h2>
    </div><div class="settings-list general-settings-list">
      <button type="button" class="settings-row" data-settings-action="toggle-unverified" role="switch" aria-checked="${preferences.treatUnverifiedAsPresent !== false}" aria-labelledby="unverified-label" aria-describedby="unverified-description">
        <span><span id="unverified-label">Treat unverified as present</span><small id="unverified-description" class="settings-preference-description">When enabled, unverified classes count as present in attendance calculations.</small></span>
        <span class="settings-toggle" aria-hidden="true"><span class="settings-toggle-thumb"></span></span>
      </button></div>` : page === 'semesters' ? `<div class="workflow-heading">
      <button class="icon-button" data-settings-action="back" aria-label="Back to Settings">${icon('back')}</button>
      <h2 data-screen-heading tabindex="-1">Semesters</h2>
    </div><p class="settings-description">Each semester keeps its own subjects, timetable, attendance and tracking dates. Switching semesters does not end or reopen them.</p>
    <div class="settings-list">${data.semesters.map(item => `<div class="semester-row">
      <button class="settings-row semester-switch" data-settings-action="switch" data-id="${item.id}" ${item.id === data.activeId ? 'aria-current="true"' : ''}>
        <span>${escapeHtml(item.name)}<small class="semester-dates">${item.tracking.endedOn ? `Ended ${escapeHtml(item.tracking.endedOn)}` : `Tracking from ${escapeHtml(item.tracking.startedOn)}`}</small></span>${item.id === data.activeId ? '<span class="semester-active">Selected</span>' : icon('back', 'settings-chevron')}
      </button>
      <button class="icon-button more-button" data-settings-action="options" data-id="${item.id}" aria-label="Options for ${escapeHtml(item.name)}">${icon('more')}</button>
    </div>`).join('')}
    <button class="settings-row semester-add" data-settings-action="add">${icon('plus')}Add semester</button></div>`
      : page === 'storage-backup' ? `<div class="workflow-heading">
      <button class="icon-button" data-settings-action="back" aria-label="Back to Settings">${icon('back')}</button>
      <h2 data-screen-heading tabindex="-1">Storage, Backup &amp; Restore</h2>
    </div>
    <h3 class="settings-section-heading settings-option-label">${icon('folder-open')}<span>Data location</span></h3>
    <p class="settings-description storage-folder-location" data-folder-location>${escapeHtml(semesters.connectionLocation || (semesters.configured ? 'Folder location unavailable.' : 'No data folder selected.'))}</p>
    <div class="settings-list"><button class="settings-row settings-option" data-settings-action="storage">
      <span class="settings-option-label">${icon('folder-open')}<span>Select data folder</span></span>
    </button></div>
    <h3 class="settings-section-heading settings-option-label">${icon('folder-symlink')}<span>Backup &amp; Restore</span></h3>
    <div class="settings-list"><button class="settings-row settings-option" data-settings-action="backup">
      <span class="settings-option-label">${icon('archive')}<span>Create backup</span></span>
    </button><button class="settings-row settings-option" data-settings-action="restore">
      <span class="settings-option-label">${icon('archive-arrow-up')}<span>Restore backup</span></span>
    </button></div>`
      : page === 'updates' ? updatesSettings(getUpdater(), semesters.configured)
      : `<h2 class="timetable-title" data-screen-heading tabindex="-1">Settings</h2>
      <p class="settings-description">Manage your semesters and app preferences.</p>
      <div class="settings-list"><button class="settings-row settings-option" data-settings-action="general">
        <span class="settings-option-label">${icon('sliders-horizontal')}<span>General</span></span>
      </button><button class="settings-row settings-option" data-settings-action="semesters">
        <span class="settings-option-label">${icon('school')}<span>Semesters</span></span>
      </button><button class="settings-row settings-option" data-settings-action="storage-backup">
        <span class="settings-option-label">${icon('storage-database')}<span>Storage, Backup &amp; Restore</span></span>
      </button>${updatesEntry()}</div>`}
      ${!semesters.configured ? '<p class="settings-message" role="status">Explore Bunkish freely. Add a timetable to select a storage folder before managing semesters, backups or saved preferences.</p>' : ''}
      ${semesters.warning ? `<p class="settings-message" role="status">${escapeHtml(semesters.warning)}</p>` : ''}
      ${optimisticPreference && preferenceSaves ? '<p class="settings-message" role="status">Saving attendance preference…</p>' : ''}
      ${message ? `<p class="settings-message" role="status">${escapeHtml(message)}</p>` : ''}`;
    renderRecovery();
    content.querySelectorAll('button').forEach(button => {
      const needsStorage = ['add', 'options', 'switch', 'backup', 'restore', 'toggle-unverified'].includes(button.dataset.settingsAction);
      button.disabled = button.disabled || busy || (!semesters.configured && needsStorage);
    });
    onBackStateChange();
  }

  function open(title, html) {
    dialog.querySelector('h2').textContent = title;
    dialogContent.innerHTML = html;
    error.hidden = true;
    dialog.showModal();
    onBackStateChange();
  }

  function showMainPage() {
    const changed = page !== 'settings';
    page = 'settings';
    message = '';
    render();
    if (changed) animateChange(content);
    content.querySelector('[data-screen-heading]')?.focus();
  }

  function nameForm(id = '') {
    const item = semesters.read().semesters.find(semester => semester.id === id);
    open(item ? 'Rename semester' : 'Add semester', `<form data-semester-form data-id="${id}">
      <label>Semester name<input name="name" maxlength="80" required autocomplete="off" value="${escapeHtml(item?.name || '')}"></label>
      <button class="primary-button" type="submit">${item ? 'Save name' : 'Add semester'}</button>
    </form>`);
  }

  function trackingForm(id, { ending = false } = {}) {
    const item = semesters.read().semesters.find(semester => semester.id === id);
    open(ending ? 'End semester' : 'Tracking dates', `<form data-tracking-form data-id="${id}">
      <p>Attendance is tracked from the start date through the end date, including both dates. Existing records are kept; records outside these dates remain available in Attendance Management and are excluded from calculations.</p>
      <label>Start date<input type="date" name="startedOn" required value="${item.tracking.startedOn}"></label>
      <label>End date${ending ? '' : ' (optional)'}<input type="date" name="endedOn" ${ending ? 'required' : ''} value="${item.tracking.endedOn || (ending ? localDateIso() : '')}"></label>
      <button class="primary-button" type="submit">${ending ? 'End semester' : 'Save tracking dates'}</button>
    </form>`);
  }

  async function change(operation, { force = false, reloadMessage = 'Data restored successfully. Restart Bunkish to reload the restored views.' } = {}) {
    if (busy) return;
    if (isBusy()) throw new Error('Please wait for the current save or folder selection to finish.');
    busy = true;
    message = '';
    render();
    dialogContent.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      if (semesters.connectionUncertain) throw new Error('Confirm a data folder before using dataset data.');
      await operation();
      const activeId = semesters.read().activeId;
      try { await onChange(activeId, { force }); }
      catch (problem) {
        if (!force) throw problem;
        message = reloadMessage;
        console.error('Could not reload updated views', problem);
      }
      if (dialog.open) dialog.close();
    } finally {
      busy = false;
      dialogContent.querySelectorAll('button').forEach(button => { button.disabled = false; });
      render();
    }
  }

  function report(problem) {
    if (dialog.open) {
      error.textContent = problem.message || 'Could not update semesters.';
      error.hidden = false;
    } else {
      message = problem.message || 'Could not update semesters.';
      render();
    }
  }

  content.addEventListener('click', async event => {
    const button = event.target.closest('[data-settings-action]');
    if (!button || busy) return;
    const { settingsAction: action, id } = button.dataset;
    try {
      if (semesters.connectionUncertain && !['storage', 'check-updates', 'updates', 'back'].includes(action)) throw new Error('Confirm a data folder before using dataset data.');
      if (!semesters.configured && ['add', 'options', 'switch', 'backup', 'restore', 'toggle-unverified'].includes(action)) {
        throw new Error('Add a timetable and select a storage folder before managing saved data.');
      }
      if (action === 'check-updates') { await getUpdater()?.check(true); return; }
      if (action === 'toggle-updates') { await getUpdater()?.toggle(); return; }
      if (action === 'semesters' || action === 'general' || action === 'storage-backup' || action === 'updates') {
        const changed = page !== action;
        page = action;
        message = '';
        render();
        if (changed) animateChange(content);
        content.querySelector('[data-screen-heading]')?.focus();
      } else if (action === 'back') {
        showMainPage();
      }
      if (action === 'toggle-unverified') {
        await toggleUnverified();
      }
      if (action === 'storage') {
        busy = true;
        render();
        try {
          const connected = await onReconnect();
          if (connected) message = 'Data folder opened.';
        } finally { busy = false; render(); }
      }
      if (action === 'backup') {
        if (isBusy()) throw new Error('Wait for pending saves, or resolve unsaved changes before creating a backup.');
        busy = true;
        message = 'Creating and validating backup…';
        render();
        try {
          const result = await semesters.createBackup();
          message = result?.cancelled ? 'Backup cancelled.' : 'Backup saved and verified.';
        } finally { busy = false; render(); }
      }
      if (action === 'save-recovery') {
        busy = true;
        render();
        try { message = await onSaveRecovery(id) ? 'Recovery backup saved and verified.' : 'Recovery backup cancelled. Unsaved changes were kept.'; }
        finally { busy = false; render(); }
      }
      if (action === 'add') nameForm();
      if (action === 'restore' && restoration) {
        if (isBusy()) throw new Error('Please wait for the current save or folder selection to finish.');
        busy = true;
        message = 'Reading and validating backup…';
        render();
        try {
          pendingRestore = await restoration.select();
          message = '';
          if (pendingRestore) open('Replace existing data?', `<p>This validated backup contains ${pendingRestore.semesters} semester(s). It will replace all current semesters, attendance, timetables, drafts, subject settings and application preferences. First, choose a location outside your data folder to save a verified backup of the current data. Replacement proceeds only after that backup succeeds.</p><button class="danger-button" data-restore-action="confirm">Back up and replace data</button><button class="outline-button" data-restore-action="cancel">Cancel</button>`);
        } finally { busy = false; render(); }
      }
      if (action === 'switch' && id !== semesters.read().activeId) await change(() => semesters.activate(id));
      if (action === 'options') {
        const item = semesters.read().semesters.find(semester => semester.id === id);
        open(item.name, `<div class="timetable-menu">
          <button data-semester-action="rename" data-id="${id}">Rename semester</button>
          <button data-semester-action="tracking" data-id="${id}">Tracking dates</button>
          <button data-semester-action="${item.tracking.endedOn ? 'confirm-reopen' : 'end'}" data-id="${id}">${item.tracking.endedOn ? 'Reopen semester' : 'End semester'}</button>
          <button data-semester-action="confirm-delete" data-id="${id}">Delete semester</button>
        </div>`);
      }
    } catch (problem) { report(problem); }
  });

  dialogContent.addEventListener('click', async event => {
    const button = event.target.closest('[data-semester-action], [data-restore-action]');
    if (!button || busy) return;
    const { semesterAction: action, id, restoreAction } = button.dataset;
    try {
      if (action === 'rename') {
        dialog.close();
        nameForm(id);
      }
      if (action === 'tracking' || action === 'end') {
        dialog.close();
        trackingForm(id, { ending: action === 'end' });
      }
      if (action === 'confirm-reopen') {
        dialog.close();
        open('Reopen semester?', `<p>Removing the end date resumes automatic attendance. Scheduled classes since the previous end date will also be included. Existing records are kept.</p>
          <button class="primary-button" data-semester-action="reopen" data-id="${id}">Reopen semester</button>
          <button class="outline-button semester-cancel" data-semester-action="cancel">Keep semester ended</button>`);
      }
      if (action === 'reopen') await change(() => semesters.reopen(id), { force: true, reloadMessage: 'Semester reopened. Restart Bunkish to reload the updated views.' });
      if (action === 'confirm-delete') {
        const item = semesters.read().semesters.find(semester => semester.id === id);
        dialog.close();
        open('Delete semester?', `<p>Delete <strong>${escapeHtml(item.name)}</strong>? Its subjects, timetable, attendance records, subject settings and unfinished drafts will be removed from your storage folder. This cannot be undone.</p>
          <button class="danger-button" data-semester-action="delete" data-id="${id}">Delete semester and data</button>
          <button class="outline-button semester-cancel" data-semester-action="cancel">Keep semester</button>`);
      }
      if (action === 'cancel') dialog.close();
      if (action === 'delete') await change(() => semesters.remove(id));
      if (restoreAction === 'cancel') { pendingRestore = null; dialog.close(); }
      if (restoreAction === 'confirm' && pendingRestore) {
        await change(async () => {
          await pendingRestore.restore({ confirmed: true });
          pendingRestore = null;
          message = 'Data restored successfully.';
        }, { force: true });
      }
    } catch (problem) { report(problem); }
  });

  dialogContent.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const id = event.target.dataset.id;
    const form = new root.defaultView.FormData(event.target);
    try {
      if (event.target.dataset.trackingForm !== undefined) {
        await change(() => semesters.setTracking(id, { startedOn: form.get('startedOn'), endedOn: form.get('endedOn') || null }),
          { force: true, reloadMessage: 'Tracking dates saved. Restart Bunkish to reload the updated views.' });
      } else {
        const name = form.get('name');
        await change(() => id ? semesters.rename(id, name) : semesters.create(name));
      }
    } catch (problem) { report(problem); }
  });
  dialog.querySelector('[data-close-dialog]').addEventListener('click', () => {
    if (!busy) {
      dialog.close();
      onBackStateChange();
    }
  });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { pendingRestore = null; onBackStateChange(); });
  render();
  return {
    destroy() { destroyed = true; optimisticPreference = null; pendingRestore = null; },
    refresh: render,
    readPreferences,
    isBusy: () => busy || preferenceSaves > 0,
    isSavingPreferences: () => preferenceSaves > 0,
    reset() { preferenceGeneration++; optimisticPreference = null; pendingRestore = null; if (dialog.open) dialog.close(); page = 'settings'; message = ''; render(); },
    handleBack() {
      if (dialog.open) {
        if (!busy) {
          dialog.close();
          onBackStateChange();
        }
        return true;
      }
      if (busy) return true;
      if (page !== 'settings') {
        showMainPage();
        return true;
      }
      return false;
    },
    onNavigate(name) {
      if (name !== 'settings' && dialog.open && !busy) {
        dialog.close();
        onBackStateChange();
      }
    },
  };
}
