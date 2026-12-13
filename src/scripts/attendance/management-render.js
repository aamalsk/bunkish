import { attendanceHistoryDates, getHistoricalClasses, isTrackingDate, parseIsoDate } from './model.js';
import { formatTimeRange, renderStatusPill } from './render.js';
import { escapeHtml, icon } from '../timetable/render.js';

export function historyMonths(attendance) {
  return [...new Set(attendanceHistoryDates(attendance).map(date => date.slice(0, 7)))];
}

export function renderManagement(attendance, selectedDate, tracking = null, now = new Date()) {
  const dates = attendanceHistoryDates(attendance);
  if (!dates.length) return '<h2 class="timetable-title">Attendance Management</h2><p class="empty-day">No attendance history yet for this semester. Your classes will appear here once attendance is recorded.</p>';
  const selected = dates.includes(selectedDate) ? selectedDate : dates.at(-1);
  const month = selected.slice(0, 7);
  const months = historyMonths(attendance);
  const index = months.indexOf(month);
  const first = parseIsoDate(`${month}-01`);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const label = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const classes = getHistoricalClasses(attendance, selected, now);
  return `<h2 class="timetable-title">Attendance Management</h2>
    <section class="history-calendar" aria-label="Attendance calendar">
      <div class="history-navigation">
        <button class="icon-button" data-history-action="month" data-month="${months[index - 1] || ''}" aria-label="Previous month with attendance" ${index === 0 ? 'disabled' : ''}>${icon('back')}</button>
        <label class="history-month-label"><span class="muted">Month and year</span><select data-history-month aria-label="Month and year">${months.map(value => `<option value="${value}" ${value === month ? 'selected' : ''}>${parseIsoDate(`${value}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</option>`).join('')}</select></label>
        <button class="icon-button" data-history-action="month" data-month="${months[index + 1] || ''}" aria-label="Next month with attendance" ${index === months.length - 1 ? 'disabled' : ''}>${icon('arrow')}</button>
      </div>
      <div class="history-grid" aria-label="${label}">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => `<span class="history-weekday">${day}</span>`).join('')}
        ${'<span aria-hidden="true"></span>'.repeat(first.getDay())}
        ${Array.from({ length: days }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, '0')}`;
    const recorded = dates.includes(date);
    return `<button class="history-date${recorded ? ' has-records' : ''}" data-history-action="date" data-date="${date}" aria-label="${date}${recorded ? ', attendance recorded' : ', no records'}" ${recorded ? '' : 'disabled'} aria-pressed="${date === selected}">${i + 1}</button>`;
  }).join('')}
      </div><p class="history-legend muted">Green dots indicate recorded attendance.</p>
    </section>
    <section class="today history-classes" aria-live="polite"><div class="section-heading"><h2>${parseIsoDate(selected).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</h2><span class="class-count">${classes.length} ${classes.length === 1 ? 'class' : 'classes'}</span></div>
    ${!isTrackingDate(selected, tracking) ? '<p class="timetable-notice" role="status">These saved records are outside this semester’s tracking dates. They are kept for review and excluded from attendance statistics and safe leave calculations.</p>' : ''}
    ${classes.map(({ entry, subject, status }) => `<button type="button" class="class-row class-row-button" data-history-action="inspect" data-id="${escapeHtml(entry.id)}" data-date="${selected}" aria-label="Edit ${escapeHtml(subject.name)} attendance">
      <span class="subject-icon" aria-hidden="true">${icon(subject.icon)}</span><div class="class-copy"><h3>${escapeHtml(subject.name)}</h3><p>${entry.start ? escapeHtml(formatTimeRange(entry.start, entry.end)) : 'Original class details unavailable'}</p></div>${renderStatusPill(status)}</button>`).join('')}</section>`;
}
