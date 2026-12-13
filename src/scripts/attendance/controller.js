import { animateChange } from '../motion.js';
import { renderManagement } from './management-render.js';
import {
  attendanceHistoryDates,
  captureAttendanceHistory,
  computeSubjectStats,
  getHistoricalClasses,
  getTodaySchedule,
  localDateIso,
  markClassAttendance,
  newAttendance,
} from './model.js';
import { renderAttendance, renderSubjectPopup } from './render.js';
import { escapeHtml } from '../timetable/render.js';

export function setupAttendance(
  root = document,
  storage,
  { onOpenTimetable = () => {}, now = () => new Date(), onBackStateChange = () => {}, retainedAttendance = null, getPreferences = () => ({}) } = {},
) {
  const view = root.querySelector('#attendance-view');
  const content = view.querySelector('[data-attendance-content]');
  const management = root.querySelector('#management-view');
  const historyContent = management?.querySelector('[data-management-content]');
  const attendanceDialog = view.querySelector('[data-attendance-dialog]');
  const historyDialog = management?.querySelector('[data-attendance-dialog]');
  let dialog = attendanceDialog;
  let dialogContent = dialog.querySelector('[data-dialog-content]');
  let dialogError = dialog.querySelector('[data-dialog-error]');
  let selectedDate = null;
  let editingDate = null;
  let editingId = null;
  let editingHistorical = false;
  let loaded = false;
  let destroyed = false;
  let suspended = false;
  let timetableSaving = false;
  let pendingSaves = 0;
  let queue = Promise.resolve();
  let dirty = false;
  let unsaved = null;

  function persist(data) {
    unsaved = data;
    pendingSaves++;
    const result = queue.catch(() => {}).then(async () => {
      await storage.save(data);
      if (unsaved === data) unsaved = null;
    });
    queue = result;
    result.then(() => {
      pendingSaves--;
      if (!destroyed) onBackStateChange();
    }, () => { pendingSaves--; }).catch(() => {});
    return result;
  }

  function capture() {
    if (!loaded || destroyed || suspended || timetableSaving || state.saving) return;
    const updated = captureAttendanceHistory(state.timetable, unsaved || state.attendance, now(), state.tracking);
    if (JSON.stringify(updated) !== JSON.stringify(state.attendance) || dirty) {
      state.attendance = updated;
      dirty = false;
      void persist(updated).then(() => {
        if (!dirty && state.message.startsWith('Could not save attendance history.')) { state.message = ''; if (!destroyed) render(false); }
      }).catch(error => {
        dirty = true;
        state.message = `Could not save attendance history. ${error.message}`;
        if (!destroyed) render(false);
      });
    }
  }
  const previewMarkup = content.innerHTML;

  const state = {
    timetable: null,
    attendance: null,
    tracking: null,
    active: 'attendance',
    message: '',
    promptDismissed: false,
    saving: false,
    timer: null,
  };

  function clearTimer() {
    if (state.timer !== null) {
      root.defaultView?.clearTimeout(state.timer);
      state.timer = null;
    }
  }

  function scheduleRefresh() {
    clearTimer();
    if (suspended || destroyed) return;
    if (!['attendance', 'management'].includes(state.active) || !state.timetable) return;
    if (typeof root.defaultView?.setTimeout !== 'function') return;
    const current = now();
    const msUntilNextMinute = (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 50;
    state.timer = root.defaultView.setTimeout(() => {
      render();
      scheduleRefresh();
    }, Math.max(250, msUntilNextMinute));
  }

  function render(updateHistory = true) {
    if (destroyed || suspended) return;
    if (updateHistory) capture();
    const message = timetableSaving ? 'Saving timetable… Attendance editing will resume when it finishes.' : state.message;
    const notice = message
      ? `<p class="timetable-notice" role="status">${escapeHtml(message)}</p>`
      : '';
    if (historyContent) {
      const dates = attendanceHistoryDates(state.attendance);
      if (!dates.includes(selectedDate)) selectedDate = dates.at(-1) || null;
      historyContent.innerHTML = `${notice}${renderManagement(state.attendance, selectedDate, state.tracking, now())}`;
    }
    content.innerHTML = `${notice}${renderAttendance(state.timetable, state.attendance, now(), {
      previewMarkup,
      showSetupPrompt: !state.promptDismissed,
      tracking: state.tracking,
      preferences: getPreferences(),
    })}`;
    onBackStateChange();
  }

  function openClassPopup(classId, date = null) {
    if (timetableSaving) return;
    if (!state.timetable && !date) return;
    const currentNow = now();
    const todayClasses = date ? getHistoricalClasses(state.attendance, date, currentNow) : getTodaySchedule(state.timetable, state.attendance, currentNow, state.tracking);
    const match = todayClasses.find(item => item.entry.id === classId);
    if (!match) return;

    const stats = computeSubjectStats(state.timetable, state.attendance, match.subject.id, currentNow, state.tracking, getPreferences());
    editingDate = date || localDateIso(currentNow);
    editingId = classId;
    editingHistorical = Boolean(date);
    dialog.querySelector('h2').textContent = match.subject.name;
    dialogContent.innerHTML = renderSubjectPopup({ ...match, stats, preferences: getPreferences() });
    dialogError.hidden = true;
    dialogError.textContent = '';
    if (!dialog.open) dialog.showModal();
    onBackStateChange();
  }

  async function markClass(classId, status) {
    const currentNow = now();
    if (state.saving || destroyed || suspended || editingId !== classId || !editingDate) return;
    if (timetableSaving) throw new Error('Wait for the timetable to finish saving before editing attendance.');
    if (!loaded) throw new Error('Attendance could not be loaded. Restart the app before editing.');
    const dateIso = editingDate;
    let base = state.attendance || newAttendance(dateIso);
    if (!getHistoricalClasses(base, dateIso, currentNow).find(item => item.entry.id === classId)?.entry.subjectId
      && base.records[dateIso]?.[classId]) {
      base = { ...base, history: { ...base.history, [dateIso]: base.history?.[dateIso] || [] } };
    }
    const updated = captureAttendanceHistory(state.timetable, markClassAttendance(base, dateIso, classId, status, currentNow), currentNow, state.tracking);
    state.saving = true;
    try {
      await persist(updated);
      state.attendance = updated;
      dirty = false;
      state.message = '';
      dialog.close();
      onBackStateChange();
      render();
      const activeContent = state.active === 'management' ? historyContent : content;
      // IDs come from portable data; compare them directly rather than building selectors.
      const row = [...(activeContent?.querySelectorAll?.('[data-id]') || [])]
        .find(item => item.dataset.id === classId);
      animateChange(row?.querySelector('.class-status'));
    } catch (error) {
      state.attendance = updated;
      dirty = true;
      throw error;
    } finally {
      state.saving = false;
      if (!destroyed) onBackStateChange();
    }
  }

  content.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button || suspended || destroyed) return;
    const action = button.dataset.action;
    if (action === 'open-timetable') {
      onOpenTimetable();
    } else if (action === 'dismiss-setup-prompt') {
      state.promptDismissed = true;
      render();
    } else if (action === 'inspect-class') {
      openClassPopup(button.dataset.id);
    }
  });

  historyContent?.addEventListener('click', event => {
    const button = event.target.closest('button[data-history-action]');
    if (!button || state.saving || suspended || destroyed) return;
    const { historyAction: action, date, month, id } = button.dataset;
    const dates = attendanceHistoryDates(state.attendance);
    if (action === 'date' && dates.includes(date)) selectedDate = date;
    else if (action === 'month') selectedDate = dates.filter(item => item.startsWith(month)).at(-1) || selectedDate;
    else if (action === 'inspect' && dates.includes(date)) { openClassPopup(id, date); return; }
    render();
  });
  historyContent?.addEventListener('change', event => {
    if (suspended || destroyed || !event.target.matches('[data-history-month]')) return;
    selectedDate = attendanceHistoryDates(state.attendance).filter(date => date.startsWith(event.target.value)).at(-1) || selectedDate;
    render();
  });
  for (const boundDialog of [attendanceDialog, historyDialog].filter(Boolean)) {
    boundDialog.addEventListener('cancel', event => { if (state.saving) event.preventDefault(); });
    boundDialog.addEventListener('close', () => { onBackStateChange(); });
    boundDialog.querySelector('[data-close-dialog]').addEventListener('click', () => {
      if (!state.saving) {
        boundDialog.close();
        onBackStateChange();
      }
    });
    boundDialog.querySelector('[data-dialog-content]').addEventListener('click', async event => {
      const button = event.target.closest('[data-modal-action]');
      if (!button) return;
      const status = {
        'mark-verified': 'verified', 'mark-absent': 'absent',
        'mark-cancelled': 'cancelled', 'mark-unverified': 'unverified',
      }[button.dataset.modalAction];
      if (!status) return;
      try {
        await markClass(button.dataset.id, status);
      } catch (error) {
        dialogError.textContent = error.message || 'Could not save attendance.';
        dialogError.hidden = false;
      }
    });
  }

  const ready = (async () => {
    try {
      const result = await storage.read();
      state.attendance = retainedAttendance || result.data;
      state.tracking = result.tracking || null;
      dirty = Boolean(retainedAttendance);
      loaded = true;
    } catch (error) {
      state.message = `Could not load saved attendance. ${error.message}`;
    }
    render();
    scheduleRefresh();
  })();

  return {
    ready,
    refreshPreferences() {
      if (destroyed || suspended) return;
      render(false);
      if (dialog.open && editingId) openClassPopup(editingId, editingHistorical ? editingDate : null);
    },
    isSaving() { return state.saving || pendingSaves > 0; },
    isBusy() { return state.saving || pendingSaves > 0 || dirty; },
    canHandleBack() {
      if (destroyed || suspended) return false;
      if (dialog.open) return true;
      return state.active === 'attendance' && !state.timetable && !state.promptDismissed;
    },
    handleBack() {
      if (destroyed || suspended) return false;
      if (dialog.open) {
        if (!state.saving) {
          dialog.close();
          onBackStateChange();
        }
        return true;
      }
      if (state.active === 'attendance' && !state.timetable && !state.promptDismissed) {
        state.promptDismissed = true;
        render();
        return true;
      }
      return false;
    },
    async flushHistory() { capture(); await queue; },
    async beginTimetableSave() {
      // Capture and drain edits against the old timetable, then keep that
      // revision from producing more writes until its replacement is handed off.
      capture();
      timetableSaving = true;
      if (dialog.open) dialog.close();
      editingDate = null;
      editingId = null;
      editingHistorical = false;
      render(false);
      await queue;
    },
    endTimetableSave() {
      timetableSaving = false;
      render();
      scheduleRefresh();
    },
    unsavedAttendance() { return unsaved || dirty ? structuredClone(unsaved || state.attendance) : null; },
    pause() { suspended = true; clearTimer(); if (dialog.open) dialog.close(); },
    async suspend({ preserveOnFailure = false } = {}) {
      capture(); suspended = true; clearTimer();
      try { await queue; }
      catch (error) { dirty = true; if (!preserveOnFailure) throw error; }
    },
    resume() { suspended = false; render(false); scheduleRefresh(); },
    setTimetable(timetable, committed) {
      // A save can commit during foreground validation. Keep its atomic
      // timetable/history handoff even while rendering and capture are paused.
      if (destroyed || (suspended && !committed)) return;
      if (committed) {
        state.attendance = committed.attendance;
        state.tracking = committed.tracking || null;
        unsaved = null;
        dirty = false;
      } else capture();
      state.timetable = timetable;
      render();
      scheduleRefresh();
    },
    onNavigate(name) {
      if (suspended || destroyed) return;
      state.active = name;
      if (dialog.open) dialog.close();
      dialog = name === 'management' && historyDialog ? historyDialog : attendanceDialog;
      dialogContent = dialog.querySelector('[data-dialog-content]');
      dialogError = dialog.querySelector('[data-dialog-error]');
      editingDate = null;
      editingId = null;
      editingHistorical = false;
      if (['attendance', 'management'].includes(name)) render();
      else onBackStateChange();
      scheduleRefresh();
    },
    destroy() {
      destroyed = true;
      if (dialog.open) dialog.close();
      clearTimer();
      onBackStateChange();
    },
  };
}
