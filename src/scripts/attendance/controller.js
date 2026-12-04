import { createAttendanceStorage } from '../storage/attendance-storage.js';
import {
  computeSubjectStats,
  localDateIso,
  markClassAttendance,
  newAttendance,
} from './model.js';
import { renderAttendance, renderSubjectPopup } from './render.js';
import { getTodaySchedule } from './model.js';
import { escapeHtml } from '../timetable/render.js';

export function setupAttendance(
  root = document,
  storage = createAttendanceStorage(),
  { onOpenTimetable = () => {}, now = () => new Date() } = {},
) {
  const view = root.querySelector('#attendance-view');
  const content = view.querySelector('[data-attendance-content]');
  const dialog = view.querySelector('[data-attendance-dialog]');
  const dialogContent = dialog.querySelector('[data-dialog-content]');
  const dialogError = dialog.querySelector('[data-dialog-error]');
  const previewMarkup = content.innerHTML;

  const state = {
    timetable: null,
    attendance: null,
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
    if (state.active !== 'attendance' || !state.timetable) return;
    if (typeof root.defaultView?.setTimeout !== 'function') return;
    const current = now();
    const msUntilNextMinute = (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 50;
    state.timer = root.defaultView.setTimeout(() => {
      render();
      scheduleRefresh();
    }, Math.max(250, msUntilNextMinute));
  }

  function render() {
    const notice = state.message
      ? `<p class="timetable-notice" role="status">${escapeHtml(state.message)}</p>`
      : '';
    content.innerHTML = `${notice}${renderAttendance(state.timetable, state.attendance, now(), {
      previewMarkup,
      showSetupPrompt: !state.promptDismissed,
    })}`;
  }

  function openClassPopup(classId) {
    if (!state.timetable) return;
    const currentNow = now();
    const todayClasses = getTodaySchedule(state.timetable, state.attendance, currentNow);
    const match = todayClasses.find(item => item.entry.id === classId);
    if (!match) return;

    const stats = computeSubjectStats(state.timetable, state.attendance, match.subject.id, currentNow);
    dialog.querySelector('h2').textContent = match.subject.name;
    dialogContent.innerHTML = renderSubjectPopup({ ...match, stats });
    dialogError.hidden = true;
    dialogError.textContent = '';
    dialog.showModal();
  }

  async function markClass(classId, status) {
    const currentNow = now();
    const todayIso = localDateIso(currentNow);
    const base = state.attendance || newAttendance(todayIso);
    const updated = markClassAttendance(base, todayIso, classId, status, currentNow);
    if (state.saving) return;
    state.saving = true;
    try {
      await storage.save(updated);
      state.attendance = updated;
      state.message = '';
      dialog.close();
      render();
    } finally {
      state.saving = false;
    }
  }

  content.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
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

  dialog.querySelector('[data-close-dialog]').addEventListener('click', () => dialog.close());
  dialogContent.addEventListener('click', async event => {
    const button = event.target.closest('[data-modal-action]');
    if (!button) return;
    const modalAction = button.dataset.modalAction;
    try {
      if (modalAction === 'mark-verified') await markClass(button.dataset.id, 'verified');
      else if (modalAction === 'mark-absent') await markClass(button.dataset.id, 'absent');
      else if (modalAction === 'mark-cancelled') await markClass(button.dataset.id, 'cancelled');
      else if (modalAction === 'mark-unverified') await markClass(button.dataset.id, 'unverified');
    } catch (error) {
      dialogError.textContent = error.message || 'Could not save attendance.';
      dialogError.hidden = false;
    }
  });

  const ready = (async () => {
    try {
      const result = await storage.read();
      state.attendance = result.data;
    } catch (error) {
      state.message = `Could not load saved attendance. ${error.message}`;
    }
    render();
    scheduleRefresh();
  })();

  return {
    ready,
    isBusy() { return state.saving; },
    setTimetable(timetable) {
      state.timetable = timetable;
      render();
      scheduleRefresh();
    },
    onNavigate(name) {
      state.active = name;
      if (name !== 'attendance') {
        if (dialog.open) dialog.close();
        clearTimer();
      } else {
        render();
        scheduleRefresh();
      }
    },
    destroy() {
      clearTimer();
    },
  };
}
