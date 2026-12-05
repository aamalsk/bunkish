import { escapeHtml, icon } from '../timetable/render.js';

export function setupSettings(root, semesters, { onChange = async () => {}, isBusy = () => false, portable = null } = {}) {
  const view = root.querySelector('#settings-view');
  const content = view.querySelector('[data-settings-content]');
  const dialog = view.querySelector('[data-settings-dialog]');
  const dialogContent = dialog.querySelector('[data-dialog-content]');
  const error = dialog.querySelector('[data-dialog-error]');
  let page = 'settings';
  let busy = false;
  let message = '';
  let portableStatus = portable?.status?.() || {};
  let unsubscribe;

  function render() {
    const data = semesters.read();
    const active = data.semesters.find(item => item.id === data.activeId);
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
      <div class="settings-list"><button class="settings-row" data-settings-action="semesters">
        <span>Semesters<small>${escapeHtml(active.name)} · Active</small></span>${icon('back', 'settings-chevron')}
      </button><button class="settings-row" data-settings-action="portable-select">
        <span>Portable data folder<small>Select a folder to copy and restore all Bunkish data</small></span>${icon('back', 'settings-chevron')}
      </button><button class="settings-row" data-settings-action="portable-restore">
        <span>Restore from folder<small>Replace current data after validation</small></span>${icon('back', 'settings-chevron')}
      </button><button class="settings-row" data-settings-action="recovery">
        <span>Recovery copies<small>Undo a restore or semester deletion</small></span>${icon('back', 'settings-chevron')}
      </button></div>`}
      ${portableStatus.error || portableStatus.warning ? `<p class="settings-message" role="status">${escapeHtml(portableStatus.error || portableStatus.warning)}</p>` : ''}
      ${message ? `<p class="settings-message" role="status">${escapeHtml(message)}</p>` : ''}`;
    content.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  }

  function open(title, html) {
    dialog.querySelector('h2').textContent = title;
    dialogContent.innerHTML = html;
    error.hidden = true;
    dialog.showModal();
  }

  function nameForm(id = '') {
    const item = semesters.read().semesters.find(semester => semester.id === id);
    open(item ? 'Rename semester' : 'Add semester', `<form data-semester-form data-id="${id}">
      <label>Semester name<input name="name" maxlength="80" required autocomplete="off" value="${escapeHtml(item?.name || '')}"></label>
      <button class="primary-button" type="submit">${item ? 'Save name' : 'Add semester'}</button>
    </form>`);
  }

  async function change(operation) {
    if (busy) return;
    if (isBusy()) throw new Error('Please wait for the current save or folder selection to finish.');
    busy = true;
    message = '';
    render();
    dialogContent.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await operation();
      const activeId = semesters.read().activeId;
      await onChange(activeId);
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
      if (action === 'semesters' || action === 'back') {
        page = action === 'semesters' ? 'semesters' : 'settings';
        message = '';
        render();
        content.querySelector('[data-screen-heading]')?.focus();
      }
      if (action === 'add') nameForm();
      if (action === 'portable-select' && portable) {
        await change(async () => {
          const result = await portable.select();
          message = result.warning || `Portable folder connected${result.location ? `: ${result.location}` : ''}.`;
        });
      }
      if (action === 'portable-restore' && portable) {
        open('Restore portable data?', '<p>Validated data from the selected folder will replace the current semesters, attendance, timetables, drafts and subject settings. A recovery copy is retained before replacement.</p><button class="danger-button" data-portable-action="restore">Restore data</button><button class="outline-button" data-portable-action="cancel">Cancel</button>');
      }
      if (action === 'recovery') {
        const records = semesters.listRecovery();
        open('Recovery copies', records.length ? records.map(record => `<button class="outline-button" data-recovery-action="${record.id}">${escapeHtml(record.reason)} · ${escapeHtml(record.createdAt)}</button>`).join('') : '<p>No recovery copies are available.</p>');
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
    const button = event.target.closest('[data-semester-action], [data-portable-action], [data-recovery-action]');
    if (!button || busy) return;
    const { semesterAction: action, id, portableAction, recoveryAction } = button.dataset;
    try {
      if (action === 'rename') {
        dialog.close();
        nameForm(id);
      }
      if (action === 'confirm-delete') {
        const item = semesters.read().semesters.find(semester => semester.id === id);
        dialog.close();
        open('Delete semester?', `<p>Delete <strong>${escapeHtml(item.name)}</strong>? Its subjects, timetable, attendance records, subject settings and unfinished drafts will be removed from this device. A recovery copy and previous portable snapshots are retained.</p>
          <button class="danger-button" data-semester-action="delete" data-id="${id}">Delete semester and data</button>
          <button class="outline-button semester-cancel" data-semester-action="cancel">Keep semester</button>`);
      }
      if (action === 'cancel') dialog.close();
      if (action === 'delete') await change(() => semesters.remove(id));
      if (recoveryAction) {
        open('Restore recovery copy?', `<p>This will replace the current data. Another recovery copy will be kept first.</p><button class="danger-button" data-portable-action="rollback" data-id="${recoveryAction}">Restore recovery copy</button>`);
      }
      if (portableAction === 'cancel') dialog.close();
      if ((portableAction === 'restore' && portable) || portableAction === 'rollback') {
        await change(async () => {
          const result = portableAction === 'restore' ? await portable.restore() : await semesters.restoreRecovery(id);
          message = portableAction === 'restore' ? 'Portable data restored successfully.' : 'Recovery copy restored successfully.';
          await onChange(result.activeId, { force: true });
        });
      }
    } catch (problem) { report(problem); }
  });

  dialogContent.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const id = event.target.dataset.id;
    const name = new root.defaultView.FormData(event.target).get('name');
    try {
      await change(() => {
        if (id) semesters.rename(id, name);
        else semesters.create(name);
      });
    } catch (problem) { report(problem); }
  });
  dialog.querySelector('[data-close-dialog]').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  render();
  unsubscribe = portable?.subscribe?.(status => { portableStatus = status; render(); });
  return {
    destroy() { unsubscribe?.(); },
    refresh: render,
    onNavigate(name) { if (name !== 'settings' && dialog.open && !busy) dialog.close(); },
  };
}
