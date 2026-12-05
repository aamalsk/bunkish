import {
  DAYS, ICONS, clone, newTimetable, newId, validateSubject, validateClass,
  validateTimetable, defaultClasses, sortClasses, removeSubject, copyDay,
} from './model.js';
import { renderEmpty, renderStorageLocation, renderSubjects, renderSchedule, renderReview, escapeHtml } from './render.js';
import { createTimetableStorage } from '../storage/timetable-storage.js';

export function setupTimetable(
  root = document,
  storage = createTimetableStorage(),
  { onChange = () => {}, onBeforeSave = async () => {}, onBackStateChange = () => {} } = {},
) {
  const view = root.querySelector('#timetable-view');
  const content = view.querySelector('[data-timetable-content]');
  const dialog = view.querySelector('[data-timetable-dialog]');
  const dialogContent = dialog.querySelector('[data-dialog-content]');
  const dialogError = dialog.querySelector('[data-dialog-error]');
  const state = {
    data: null, saved: null, baseSavedAt: null, stage: 'empty', day: 'Monday',
    connected: false, busy: true, message: '', initializedSchedule: false, active: 'attendance', conflict: false,
  };

  function render({ focus = false } = {}) {
    const data = state.data;
    let html;
    if (state.stage === 'storage') html = renderStorageLocation();
    else if (state.stage === 'subjects') html = renderSubjects(data);
    else if (state.stage === 'schedule') html = renderSchedule(data, state.day);
    else if (state.stage === 'review') html = renderReview(data);
    else if (state.stage === 'saved') html = renderReview(state.saved, true);
    else html = renderEmpty();
    const notice = state.message ? `<p class="timetable-notice" role="status">${escapeHtml(state.message)}</p>` : '';
    content.innerHTML = `${notice}${html}`;
    view.classList.toggle('workflow-active', !['empty', 'saved'].includes(state.stage));
    view.setAttribute('aria-busy', String(state.busy));
    content.querySelectorAll('button').forEach(button => { button.disabled = state.busy; });
    if (focus && state.active === 'timetable') content.querySelector('[data-screen-heading]')?.focus();
  }

  function draft() {
    if (!state.data || !['subjects', 'schedule', 'review'].includes(state.stage)) return;
    try {
      storage.writeDraft({ data: state.data, stage: state.stage, day: state.day,
        initializedSchedule: state.initializedSchedule, baseSavedAt: state.baseSavedAt });
    } catch {
      state.message = 'This draft could not be kept for a restart. Save the timetable before closing the app.';
    }
  }

  function go(stage, day = state.day) {
    state.stage = stage;
    state.day = day;
    state.message = '';
    draft();
    render({ focus: true });
    if (state.active === 'timetable') view.scrollTo?.(0, 0);
  }

  function openDialog(title, html) {
    dialog.querySelector('h2').textContent = title;
    dialogContent.innerHTML = html;
    dialogError.hidden = true;
    dialogError.textContent = '';
    dialog.showModal();
    onBackStateChange();
  }

  function leaveSubjects() {
    draft();
    state.stage = state.saved ? 'saved' : 'empty';
    render({ focus: true });
    state.message = 'Your draft is kept. Choose Set up timetable or Edit Timetable to continue.';
    render();
  }

  function reportError(error) {
    state.message = error.message || 'Something went wrong. Your changes are still here. Try again.';
    if (['ACCESS_REVOKED', 'ACCESS_DENIED'].includes(error.code)) state.connected = false;
    render();
  }

  async function connect() {
    if (!storage.native) return { connected: true, data: state.saved };
    state.busy = true;
    render();
    try {
      const result = await storage.connect();
      if (!result.connected) throw new Error('Folder access was not granted. Please try again.');
      state.connected = true;
      return result;
    } finally {
      state.busy = false;
    }
  }

  function beginEdit() {
    if (state.data) { go('schedule'); return; }
    state.data = clone(state.saved);
    state.baseSavedAt = state.saved.savedAt;
    state.initializedSchedule = true;
    go('schedule');
  }

  async function startSetup() {
    if (state.data) { go('subjects'); return; }
    if (storage.native && !state.connected) {
      go('storage');
      return;
    }
    state.data = newTimetable();
    state.baseSavedAt = null;
    state.initializedSchedule = false;
    go('subjects');
  }

  async function selectStorage() {
    const result = await connect();
    if (result.data) {
      state.saved = result.data;
      state.data = null;
      go('saved');
      state.message = 'Your saved timetable has been restored from the selected folder.';
      onChange(state.saved);
      render();
      return;
    }
    await startSetup();
  }

  function subjectForm(id = null) {
    const subject = state.data.subjects.find(item => item.id === id);
    openDialog(subject ? 'Edit Subject' : 'Add Subject', `<form data-form="subject" data-id="${escapeHtml(id || '')}">
      <label>Subject name<input name="name" maxlength="80" value="${escapeHtml(subject?.name || '')}" required autocomplete="off"></label>
      <label>Icon<select name="icon">${ICONS.map((name, index) => `<option value="${name}" ${subject?.icon === name ? 'selected' : ''}>${['Code', 'Database', 'Calendar', 'Mathematics', 'Chart', 'Sliders'][index]}</option>`).join('')}</select></label>
      <button class="primary-button" type="submit">Save Subject</button></form>`);
  }

  function classForm(id = null) {
    const entry = state.data.days[state.day].find(item => item.id === id);
    const entries = sortClasses(state.data.days[state.day]);
    const lastEnd = entries.at(-1)?.end;
    const nextStart = lastEnd && lastEnd < '23:00' ? lastEnd : '09:00';
    const nextEnd = `${String(Number(nextStart.slice(0, 2)) + 1).padStart(2, '0')}:${nextStart.slice(3)}`;
    openDialog(entry ? 'Edit Class' : 'Add Class', `<form data-form="class" data-id="${escapeHtml(id || '')}">
      <label>Subject<select name="subjectId" required>${state.data.subjects.map(subject => `<option value="${escapeHtml(subject.id)}" ${entry?.subjectId === subject.id ? 'selected' : ''}>${escapeHtml(subject.name)}</option>`).join('')}</select></label>
      <div class="time-fields"><label>Starts<input name="start" type="time" value="${entry?.start || nextStart}" required></label><label>Ends<input name="end" type="time" value="${entry?.end || nextEnd}" required></label></div>
      <button class="primary-button" type="submit">Save Class</button>
      ${entry ? `<button type="button" class="danger-button" data-modal-action="delete-class" data-id="${escapeHtml(id)}">Remove Class</button>` : ''}</form>`);
  }

  function menu() {
    const editing = ['subjects', 'schedule', 'review'].includes(state.stage);
    openDialog('Timetable options', `<div class="timetable-menu">
      ${(state.saved || editing) ? '<button data-modal-action="subjects">Edit subjects</button><button data-modal-action="review">Review timetable</button>' : ''}
      ${storage.native ? '<button data-modal-action="reconnect">Reconnect storage folder</button>' : '<p class="muted">Data is saved on this device.</p>'}
      ${editing && state.saved ? '<button data-modal-action="discard">Discard draft and return to saved timetable</button>' : ''}
      </div>`);
  }

  async function save({ overwrite = false } = {}) {
    validateTimetable(state.data);
    if (storage.native && !state.connected) {
      const result = await connect();
      if ((result.data?.savedAt || null) !== state.baseSavedAt) state.conflict = true;
    }
    if (state.conflict && !overwrite) {
      openDialog('Saved timetable changed', '<p>The file has changed since this draft was started. Replace it with this draft only if you want to overwrite the saved version.</p><button class="primary-button" data-modal-action="overwrite">Replace saved timetable</button>');
      render();
      return;
    }
    state.busy = true;
    state.message = 'Saving timetable…';
    render();
    try {
      const saved = { ...clone(state.data), savedAt: new Date().toISOString() };
      await onBeforeSave();
      await storage.save(saved);
      state.saved = saved;
      state.data = null;
      state.stage = 'saved';
      state.baseSavedAt = saved.savedAt;
      state.conflict = false;
      state.message = storage.native ? 'Saved timetable to your selected folder.' : 'Saved on this device.';
      try { storage.clearDraft(); } catch { /* A stale draft is harmless; the saved file is authoritative. */ }
      onChange(state.saved);
    } finally {
      state.busy = false;
      render({ focus: true });
    }
  }

  async function action(name, button) {
    if (name === 'setup') await startSetup();
    if (name === 'select-storage' && state.stage === 'storage') await selectStorage();
    if (name === 'storage-back') go('empty');
    if (name === 'add-subject') {
      if (state.data.subjects.length >= 50) throw new Error('You can add up to 50 subjects.');
      subjectForm();
    }
    if (name === 'edit-subject') subjectForm(button.dataset.id);
    if (name === 'remove-subject') {
      const id = button.dataset.id;
      const subject = state.data.subjects.find(item => item.id === id);
      const count = DAYS.reduce((sum, day) => sum + state.data.days[day].filter(item => item.subjectId === id).length, 0);
      if (count) {
        openDialog('Remove Subject', `<p>Remove ${escapeHtml(subject.name)} and its ${count} scheduled classes?</p><button class="danger-button" data-modal-action="remove-subject" data-id="${escapeHtml(id)}">Remove subject and classes</button>`);
      } else { removeSubject(state.data, id); draft(); render(); }
    }
    if (name === 'subjects-next') {
      if (!state.data.subjects.length) throw new Error('Add at least one subject to continue.');
      state.initializedSchedule = true;
      go('schedule');
    }
    if (name === 'day') go('schedule', button.dataset.day);
    if (name === 'add-class') {
      if (state.data.days[state.day].length >= 30) throw new Error('You can schedule up to 30 classes per day.');
      if (!state.data.subjects.length) throw new Error('Add a subject first using Timetable options.');
      classForm();
    }
    if (name === 'edit-class') classForm(button.dataset.id);
    if (name === 'next-day') {
      const index = DAYS.indexOf(state.day);
      go(index === DAYS.length - 1 ? 'review' : 'schedule', DAYS[Math.min(index + 1, DAYS.length - 1)]);
    }
    if (name === 'copy-day') openDialog(`Copy ${state.day} to…`, `<form data-form="copy"><p>Classes on the selected days will be replaced.</p>${DAYS.filter(day => day !== state.day).map(day => `<label class="checkbox-label"><input type="checkbox" name="days" value="${day}">${day}</label>`).join('')}<button class="primary-button" type="submit">Copy Classes</button></form>`);
    if (name === 'review-day') {
      if (state.stage === 'saved') beginEdit();
      go('schedule', button.dataset.day);
    }
    if (name === 'edit-timetable') beginEdit();
    if (name === 'review-back') go('schedule', 'Saturday');
    if (name === 'back') {
      if (state.stage === 'subjects') leaveSubjects();
      else go('subjects');
    }
    if (name === 'menu') menu();
    if (name === 'save') await save();
  }

  async function modalAction(name, button) {
    if (name === 'delete-class') state.data.days[state.day] = state.data.days[state.day].filter(item => item.id !== button.dataset.id);
    if (name === 'remove-subject') removeSubject(state.data, button.dataset.id);
    if (name === 'subjects' || name === 'review') {
      if (!state.data) beginEdit();
      dialog.close();
      go(name);
      return;
    }
    if (name === 'discard') {
      storage.clearDraft();
      state.data = null;
      state.conflict = false;
      dialog.close();
      go('saved');
      return;
    }
    if (name === 'overwrite') { dialog.close(); await save({ overwrite: true }); return; }
    if (name === 'reconnect') {
      dialog.close();
      const result = await connect();
      if (state.data) {
        state.conflict = (result.data?.savedAt || null) !== state.baseSavedAt;
        state.message = 'Folder access restored. Your draft is unchanged.';
      } else {
        state.saved = result.data;
        state.stage = state.saved ? 'saved' : 'empty';
        state.message = 'Your storage folder is connected.';
        onChange(state.saved);
      }
      render();
      return;
    }
    dialog.close();
    draft();
    render();
  }

  content.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || state.busy) return;
    try { await action(button.dataset.action, button); } catch (error) { reportError(error); }
  });
  dialog.addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { onBackStateChange(); });
  dialog.querySelector('[data-close-dialog]').addEventListener('click', () => {
    if (!state.busy) {
      dialog.close();
      onBackStateChange();
    }
  });
  dialogContent.addEventListener('click', async event => {
    const button = event.target.closest('[data-modal-action]');
    if (!button) return;
    try { await modalAction(button.dataset.modalAction, button); } catch (error) { reportError(error); }
  });
  dialogContent.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    try {
      const fields = new root.defaultView.FormData(form);
      if (form.dataset.form === 'subject') {
        const id = form.dataset.id || newId();
        const name = validateSubject(fields.get('name'), state.data.subjects, id);
        const subject = { id, name, icon: fields.get('icon') };
        const index = state.data.subjects.findIndex(item => item.id === id);
        if (index < 0) state.data.subjects.push(subject);
        else state.data.subjects[index] = subject;
      }
      if (form.dataset.form === 'class') {
        const entry = { id: form.dataset.id || newId(), subjectId: fields.get('subjectId'), start: fields.get('start'), end: fields.get('end') };
        validateClass(entry, state.data.days[state.day], state.data.subjects);
        state.data.days[state.day] = sortClasses([...state.data.days[state.day].filter(item => item.id !== entry.id), entry]);
      }
      if (form.dataset.form === 'copy') {
        const days = fields.getAll('days');
        if (!days.length) throw new Error('Choose at least one day.');
        copyDay(state.data, state.day, days);
      }
      dialog.close();
      draft();
      render();
    } catch (error) {
      dialogError.textContent = error.message;
      dialogError.hidden = false;
    }
  });

  const ready = (async () => {
    let result = { connected: false, data: null };
    try {
      result = await storage.read();
      state.connected = result.connected;
      state.saved = result.data;
      state.stage = state.saved ? 'saved' : 'empty';
    } catch (error) {
      state.message = `Could not load the saved timetable. ${error.message} Existing files were preserved.`;
    }

    // Restore edits even when native access is unavailable or a saved file is damaged.
    try {
      const savedDraft = storage.readDraft();
      if (savedDraft) {
        state.data = savedDraft.data;
        state.baseSavedAt = savedDraft.baseSavedAt ?? null;
        state.stage = ['subjects', 'schedule', 'review'].includes(savedDraft.stage) ? savedDraft.stage : 'subjects';
        state.day = DAYS.includes(savedDraft.day) ? savedDraft.day : 'Monday';
        state.initializedSchedule = Boolean(savedDraft.initializedSchedule);
        state.conflict = (state.saved?.savedAt || null) !== state.baseSavedAt;
        state.message += `${state.message ? ' ' : ''}Your unfinished draft has been restored.`;
      }
    } catch {
      state.message += `${state.message ? ' ' : ''}An unreadable draft was left untouched.`;
    }
    if (result.recovered) state.message += ' A valid legacy recovery copy was imported.';
    if (result.needsAccess) state.message += ' Reconnect your storage folder to load the saved timetable. Existing files are unchanged.';
    state.busy = false;
    onChange(state.saved);
    render();
  })();

  return {
    ready,
    async startSetup() {
      await ready;
      if (state.busy || state.saved) return;
      try { await startSetup(); } catch (error) { reportError(error); }
    },
    isBusy() { return state.busy; },
    handleBack() {
      if (dialog.open) {
        if (!state.busy) {
          dialog.close();
          onBackStateChange();
        }
        return true;
      }
      if (state.busy) return true;
      if (state.stage === 'storage') { go('empty'); return true; }
      if (state.stage === 'subjects') { leaveSubjects(); return true; }
      if (state.stage === 'schedule') { go('subjects'); return true; }
      if (state.stage === 'review') { go('schedule', 'Saturday'); return true; }
      return false;
    },
    getSaved() {
      return state.saved;
    },
    onNavigate(name) {
      state.active = name;
      if (name !== 'timetable' && dialog.open) {
        dialog.close();
        onBackStateChange();
      }
    },
  };
}
