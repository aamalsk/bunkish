import { escapeHtml, icon } from '../timetable/render.js';

export function setupSettings(root, semesters, { onChange = async () => {}, isBusy = () => false, restoration = null, onBackStateChange = () => {}, onReconnect = async () => {}, onOpenFolder = async () => {}, getRecoveryChanges = () => [], onSaveRecovery = async () => {} } = {}) {
  const view = root.querySelector('#settings-view');
  const content = view.querySelector('[data-settings-content]');
  const dialog = view.querySelector('[data-settings-dialog]');
  const dialogContent = dialog.querySelector('[data-dialog-content]');
  const error = dialog.querySelector('[data-dialog-error]');
  let page = 'settings';
  let busy = false;
  let message = '';
  let pendingRestore = null;

  function render() {
    if (semesters.connectionUncertain || semesters.connectionUnavailable) {
      content.innerHTML = '<h2>Confirm your data folder</h2><p role="alert">The active folder connection could not be confirmed. Attendance recommendations and dataset operations are paused. Open or reconnect a folder to continue.</p><button class="settings-row" data-settings-action="open-folder">Open data folder</button><button class="settings-row" data-settings-action="storage">Reconnect or select storage folder</button>';
      content.querySelectorAll('button').forEach(button => { button.disabled = busy; });
      return;
    }
    const data = semesters.read();
    content.innerHTML = `${page === 'semesters' ? `<div class="workflow-heading">
      <button class="icon-button" data-settings-action="back" aria-label="Back to Settings">${icon('back')}</button>
      <h2 data-screen-heading tabindex="-1">Semesters</h2>
    </div><p class="settings-description">Each semester keeps its own subjects, timetable, attendance and subject settings.</p>
    <div class="settings-list">${data.semesters.map(item => `<div class="semester-row">
      <button class="settings-row semester-switch" data-settings-action="switch" data-id="${item.id}" ${item.id === data.activeId ? 'aria-current="true"' : ''}>
        <span>${escapeHtml(item.name)}</span>${item.id === data.activeId ? '<span class="semester-active">Active</span>' : icon('back', 'settings-chevron')}
      </button>
      <button class="icon-button more-button" data-settings-action="options" data-id="${item.id}" aria-label="Options for ${escapeHtml(item.name)}">${icon('more')}</button>
    </div>`).join('')}
    <button class="settings-row semester-add" data-settings-action="add">${icon('plus')}Add semester</button></div>`
      : `<h2 class="timetable-title" data-screen-heading tabindex="-1">Settings</h2>
      <p class="settings-description">Manage your semesters and app preferences.</p>
      <div class="settings-list"><button class="settings-row settings-option" data-settings-action="semesters">
        <span class="settings-option-label">${icon('school')}<span>Semesters</span></span>
      </button><button class="settings-row settings-option" data-settings-action="backup">
        <span class="settings-option-label">${icon('database')}<span>Create backup</span></span>
      </button><button class="settings-row settings-option" data-settings-action="open-folder">
        <span class="settings-option-label">${icon('database')}<span>Open data folder</span></span>
      </button><button class="settings-row settings-option" data-settings-action="storage">
        <span class="settings-option-label">${icon('database')}<span>Reconnect or select storage folder</span></span>
      </button><button class="settings-row settings-option" data-settings-action="restore">
        <span class="settings-option-label">${icon('restore')}<span>Restore from folder or ZIP file</span></span>
      </button></div>`}
      ${!semesters.configured ? '<p class="settings-message" role="status">Explore Bunkish freely. Add a timetable to select a storage folder before managing semesters, backups or saved preferences.</p>' : ''}
      ${semesters.warning ? `<p class="settings-message" role="status">${escapeHtml(semesters.warning)}</p>` : ''}
      ${message ? `<p class="settings-message" role="status">${escapeHtml(message)}</p>` : ''}`;
    const recoveries = getRecoveryChanges();
    if (recoveries.length) content.innerHTML += `<p class="settings-message" role="status">Unsaved changes are kept only while Bunkish stays open. Save a recovery backup before closing the app. Reopen the original folder to retry unchanged data; conflicting changes are kept separate.</p>${recoveries.map(item => `<button class="settings-row" data-settings-action="save-recovery" data-id="${item.id}">Save unsaved changes: ${escapeHtml(item.name)}</button>`).join('')}`;
    content.querySelectorAll('button').forEach(button => {
      const needsStorage = ['add', 'options', 'switch', 'backup', 'restore'].includes(button.dataset.settingsAction);
      button.disabled = busy || (!semesters.configured && needsStorage);
    });
  }

  function open(title, html) {
    dialog.querySelector('h2').textContent = title;
    dialogContent.innerHTML = html;
    error.hidden = true;
    dialog.showModal();
    onBackStateChange();
  }

  function showMainPage() {
    page = 'settings';
    message = '';
    render();
    content.querySelector('[data-screen-heading]')?.focus();
  }

  function nameForm(id = '') {
    const item = semesters.read().semesters.find(semester => semester.id === id);
    open(item ? 'Rename semester' : 'Add semester', `<form data-semester-form data-id="${id}">
      <label>Semester name<input name="name" maxlength="80" required autocomplete="off" value="${escapeHtml(item?.name || '')}"></label>
      <button class="primary-button" type="submit">${item ? 'Save name' : 'Add semester'}</button>
    </form>`);
  }

  async function change(operation, { force = false } = {}) {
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
        message = 'Data restored successfully. Restart Bunkish to reload the restored views.';
        console.error('Could not reload restored views', problem);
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
      if (semesters.connectionUncertain && !['storage', 'open-folder'].includes(action)) throw new Error('Confirm a data folder before using dataset data.');
      if (!semesters.configured && ['add', 'options', 'switch', 'backup', 'restore'].includes(action)) {
        throw new Error('Add a timetable and select a storage folder before managing saved data.');
      }
      if (action === 'semesters') {
        page = 'semesters';
        message = '';
        render();
        content.querySelector('[data-screen-heading]')?.focus();
      } else if (action === 'back') {
        showMainPage();
      }
      if (action === 'storage' || action === 'open-folder') {
        busy = true;
        render();
        try {
          const connected = await (action === 'open-folder' ? onOpenFolder() : onReconnect());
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
    const name = new root.defaultView.FormData(event.target).get('name');
    try {
      await change(() => id ? semesters.rename(id, name) : semesters.create(name));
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
    destroy() { pendingRestore = null; },
    refresh: render,
    reset() { pendingRestore = null; if (dialog.open) dialog.close(); page = 'settings'; message = ''; render(); },
    handleBack() {
      if (dialog.open) {
        if (!busy) {
          dialog.close();
          onBackStateChange();
        }
        return true;
      }
      if (busy) return true;
      if (page === 'semesters') {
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
