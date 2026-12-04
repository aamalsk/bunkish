import { DAYS, sortClasses, timeLabel } from './model.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function icon(name, className = '') {
  return `<svg class="${className}" aria-hidden="true"><use href="#${name}"/></svg>`;
}

function header(title, back = 'back', menu = true) {
  return `<div class="workflow-heading">
    <button class="icon-button" data-action="${back}" aria-label="Go back">${icon('back')}</button>
    <h2 tabindex="-1" data-screen-heading>${title}</h2>
    ${menu ? `<button class="icon-button more-button" data-action="menu" aria-label="Timetable options">${icon('more')}</button>` : ''}
  </div>`;
}

export function renderEmpty() {
  return `<h2 class="timetable-title" data-screen-heading tabindex="-1">Time Table</h2>
    <section class="panel timetable-empty" aria-labelledby="empty-heading">
      ${icon('calendar-add', 'empty-calendar')}
      <h3 id="empty-heading">No timetable yet</h3>
      <p>Add subjects and set your weekly<br>class schedule.</p>
      <button class="primary-button setup-timetable" data-action="setup">${icon('plus')}Set up timetable</button>
    </section>`;
}

export function renderStorageLocation() {
  return `${header('Storage location', 'storage-back', false)}
    <p class="workflow-description">Choose where Bunkish saves your timetable. You can use any folder Android allows you to select.</p>
    <section class="panel storage-location" aria-labelledby="storage-heading">
      ${icon('database', 'storage-location-icon')}
      <h3 id="storage-heading">Keep your data in your hands</h3>
      <ul>
        <li>Bunkish prefers the Documents folder.</li>
        <li>For added privacy, we recommend creating a folder named Bunkish inside Documents and selecting it.</li>
        <li>No data is transferred to a server unless you explicitly enable cloud sync in a future version. Cloud sync is not available yet.</li>
      </ul>
      <p class="muted">Your timetable is saved directly in the folder you select. Attendance and unfinished drafts currently stay inside the app.</p>
    </section>
    <button class="primary-button storage-location-select" data-action="select-storage">${icon('plus')}Select storage location</button>`;
}

export function renderSubjects(data) {
  return `${header('Subjects')}
    <p class="workflow-description">Add the subjects for this semester.</p>
    <div class="subject-list">${data.subjects.map(subject => `
      <div class="subject-item">
        <button class="subject-edit" data-action="edit-subject" data-id="${escapeHtml(subject.id)}" aria-label="Edit ${escapeHtml(subject.name)}">
          <span class="subject-icon">${icon(subject.icon)}</span><span>${escapeHtml(subject.name)}</span>
        </button>
        <button class="remove-subject" data-action="remove-subject" data-id="${escapeHtml(subject.id)}" aria-label="Remove ${escapeHtml(subject.name)}">${icon('close')}</button>
      </div>`).join('')}</div>
    <button class="outline-button add-subject" data-action="add-subject">${icon('plus')}Add Subject</button>
    <button class="primary-button workflow-next" data-action="subjects-next">Next</button>`;
}

export function renderSchedule(data, day) {
  const entries = sortClasses(data.days[day]);
  return `${header('Timetable')}
    <div class="day-tabs" role="group" aria-label="Day of the week">${DAYS.map(name => `
      <button data-action="day" data-day="${name}" class="day-tab ${name === day ? 'selected' : ''}" aria-pressed="${name === day}">${name.slice(0, 3)}</button>`).join('')}</div>
    <section class="panel day-schedule" aria-labelledby="schedule-day-heading">
      <div class="schedule-card-heading"><h3 id="schedule-day-heading">${day}</h3><span>${entries.length} ${entries.length === 1 ? 'class' : 'classes'}</span></div>
      <div class="schedule-classes">${entries.length ? entries.map(entry => {
        const subject = data.subjects.find(item => item.id === entry.subjectId);
        return `<div class="schedule-row">
          <button class="class-time" data-action="edit-class" data-id="${escapeHtml(entry.id)}" aria-label="Edit time for ${escapeHtml(subject.name)}">${timeLabel(entry.start).replace(/ (AM|PM)/, '')} –<br>${timeLabel(entry.end)}</button>
          <button class="schedule-subject" data-action="edit-class" data-id="${escapeHtml(entry.id)}" aria-label="Edit ${escapeHtml(subject.name)} on ${day}">${icon(subject.icon)}<span>${escapeHtml(subject.name)}</span>${icon('down')}</button>
        </div>`;
      }).join('') : '<p class="empty-day">No classes. Add a class or leave this day free.</p>'}</div>
      <button class="outline-button add-class" data-action="add-class">${icon('plus')}Add Class</button>
    </section>
    <div class="schedule-actions"><button class="outline-button" data-action="copy-day">${icon('copy')}Copy to…</button><button class="primary-button" data-action="next-day">${day === 'Saturday' ? 'Review' : 'Next Day'}${icon('arrow')}</button></div>`;
}

export function renderReview(data, saved = false) {
  return `${saved ? '<div class="saved-heading"><h2 class="timetable-title" tabindex="-1" data-screen-heading>Time Table</h2><button class="icon-button more-button" data-action="menu" aria-label="Timetable options">'+icon('more')+'</button></div>' : header('Review', 'review-back', false)}
    <p class="workflow-description">${saved ? 'Your weekly class schedule.' : 'Check your timetable and save.'}</p>
    <div class="review-days">${DAYS.map(day => `<button class="review-day" data-action="review-day" data-day="${day}" aria-label="Edit ${day}, ${data.days[day].length} classes">${icon('calendar-outline')}<strong>${day}</strong><span>${data.days[day].length} ${data.days[day].length === 1 ? 'class' : 'classes'}</span>${icon('chevron')}</button>`).join('')}</div>
    <button class="primary-button workflow-save" data-action="${saved ? 'edit-timetable' : 'save'}">${icon(saved ? 'calendar-check' : 'check')}${saved ? 'Edit Timetable' : 'Save Timetable'}</button>`;
}
