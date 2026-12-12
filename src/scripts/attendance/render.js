import { timeLabel } from '../timetable/model.js';
import { escapeHtml, icon } from '../timetable/render.js';
import {
  MIN_ATTENDANCE_PERCENT,
  computeSemesterStats,
  computeSubjectStats,
  dayNameFromIso,
  getTodaySchedule,
  isTrackingDate,
  localDateIso,
  selectOverviewTarget,
} from './model.js';

export function formatTimeRange(start, end) {
  const startText = timeLabel(start);
  const endText = timeLabel(end);
  const startSuffix = startText.slice(-2);
  const endSuffix = endText.slice(-2);
  if (startSuffix === endSuffix) {
    return `${startText.slice(0, -3)} – ${endText}`;
  }
  return `${startText} – ${endText}`;
}

export function formatCount(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function renderStatusPill(status) {
  if (status === 'verified') {
    return `<span class="class-status marked">${icon('check')}Marked</span>`;
  }
  if (status === 'absent') {
    return `<span class="class-status absent-status">${icon('close')}Absent</span>`;
  }
  if (status === 'cancelled') {
    return `<span class="class-status cancelled-status">${icon('close')}Cancelled</span>`;
  }
  if (status === 'unverified') {
    return `<span class="class-status unverified-status">${icon('info')}Unverified</span>`;
  }
  return `<span class="class-status pending">${icon('clock')}Pending</span>`;
}

function renderOverview({ eyebrow, heading, percentage, safe, attendedLabel, attendedValue, absentValue, unverifiedValue, marginLabel, verifiedValue, breakdownUnverified, breakdownAbsent }, todayBody) {
  const pctText = `${percentage.toFixed(1)}%`;
  const clampedPct = Math.min(100, Math.max(0, percentage)).toFixed(1);
  const badge = safe
    ? `<span class="safe-badge">${icon('shield')}Safe</span>`
    : `<span class="safe-badge at-risk">${icon('info')}Below ${MIN_ATTENDANCE_PERCENT}%</span>`;

  return `<section class="overview" aria-labelledby="subject-heading">
    <div class="subject-heading">
      <p class="eyebrow">${escapeHtml(eyebrow)}</p>
      <h2 id="subject-heading">${escapeHtml(heading)}</h2>
    </div>
    <div class="overview-top">
      <div class="attendance-copy">
        <div class="percentage">${pctText}</div>
        ${badge}
      </div>
      <div class="ring-wrap">
        <svg class="attendance-ring" viewBox="0 0 120 120" role="img" aria-label="${pctText} attendance">
          <defs>
            <linearGradient id="ring-gradient" x1="0" y1="0" x2="1" y2="1">
              <stop stop-color="${safe ? '#3CEA7F' : '#ff8a95'}"/>
              <stop offset="1" stop-color="${safe ? '#3CEA7F' : '#ff4052'}"/>
            </linearGradient>
          </defs>
          <circle class="ring-track" cx="60" cy="60" r="52"/>
          <circle class="ring-fill" cx="60" cy="60" r="52" pathLength="100" style="stroke-dasharray: ${clampedPct} 100"/>
          <text x="60" y="67" text-anchor="middle">${pctText}</text>
        </svg>
      </div>
    </div>
    <div class="stats">
      <div>
        <span>${escapeHtml(attendedLabel)}</span>
        <strong>${escapeHtml(attendedValue)}</strong>
      </div>
      <div>
        <span>Absent</span>
        <strong>${escapeHtml(absentValue)}</strong>
      </div>
      <div>
        <span>Unverified</span>
        <strong>${escapeHtml(unverifiedValue)}</strong>
      </div>
    </div>
  </section>
  <section class="today" aria-labelledby="today-heading">
    ${todayBody}
  </section>
  <div class="details-grid">
    <section class="panel goal" aria-labelledby="goal-heading">
      <h2 id="goal-heading">${icon('target')}Attendance Goal</h2>
      <div class="goal-min">
        <span class="muted">Minimum required</span>
        <strong>${MIN_ATTENDANCE_PERCENT.toFixed(1)}%</strong>
      </div>
      <div class="goal-margin${safe ? '' : ' at-risk'}">
        <span class="muted">Safe leave margin</span>
        <strong>${escapeHtml(marginLabel)}</strong>
      </div>
    </section>
    <section class="panel breakdown" aria-labelledby="breakdown-heading">
      <h2 id="breakdown-heading">${icon('chart')}Breakdown</h2>
      <dl>
        <div>
          <dt><i class="dot verified"></i>Verified</dt>
          <dd>${escapeHtml(verifiedValue)}</dd>
        </div>
        <div>
          <dt><i class="dot unverified"></i>Unverified</dt>
          <dd>${escapeHtml(breakdownUnverified)}</dd>
        </div>
        <div>
          <dt><i class="dot absent"></i>Absent</dt>
          <dd>${escapeHtml(breakdownAbsent)}</dd>
        </div>
      </dl>
    </section>
  </div>`;
}

export function renderSetupPromptBanner() {
  return `<section class="panel setup-prompt" aria-label="Timetable setup">
    <div class="setup-prompt-copy">
      <p class="eyebrow">Preview mode</p>
      <h2>Ready to track your real classes?</h2>
      <p class="muted">Add your weekly timetable to see live subject stats and your safe bunk margin.</p>
    </div>
    <div class="setup-prompt-actions">
      <button type="button" class="setup-prompt-button" data-action="open-timetable">${icon('calendar-add')}Add Timetable</button>
      <button type="button" class="setup-prompt-close" data-action="dismiss-setup-prompt" aria-label="Dismiss timetable prompt">${icon('close')}</button>
    </div>
  </section>`;
}

export function renderAttendance(
  timetable,
  attendance,
  now = new Date(),
  { previewMarkup = '', showSetupPrompt = true, tracking = null, preferences = {} } = {},
) {
  if (!timetable) {
    return `${previewMarkup}${showSetupPrompt ? renderSetupPromptBanner() : ''}`;
  }

  const target = selectOverviewTarget(timetable, now, tracking, attendance);
  const todayClasses = getTodaySchedule(timetable, attendance, now, tracking);
  const todayIso = localDateIso(now);
  const dayName = dayNameFromIso(todayIso);

  const todayBody = `<div class="section-heading">
      <h2 id="today-heading">Today’s Classes</h2>
      <span class="class-count">${todayClasses.length} ${todayClasses.length === 1 ? 'class' : 'classes'}</span>
    </div>
    ${todayClasses.length ? todayClasses.map(({ entry, subject, status }) => `
      <button type="button" class="class-row class-row-button" data-action="inspect-class" data-id="${escapeHtml(entry.id)}" aria-label="${escapeHtml(subject.name)}, ${escapeHtml(formatTimeRange(entry.start, entry.end))}, ${status}">
        <span class="subject-icon" aria-hidden="true">${icon(subject.icon)}</span>
        <div class="class-copy">
          <h3>${escapeHtml(subject.name)}</h3>
          <p>${escapeHtml(formatTimeRange(entry.start, entry.end))}</p>
        </div>
        ${renderStatusPill(status)}
      </button>`).join('') : `<p class="empty-day">${!isTrackingDate(todayIso, tracking)
    ? (tracking.endedOn && todayIso > tracking.endedOn ? `Semester ended on ${escapeHtml(tracking.endedOn)}. Automatic attendance has stopped.` : `Tracking starts on ${escapeHtml(tracking.startedOn)}.`)
    : `No classes scheduled for ${escapeHtml(dayName)}.`}</p>`}`;

  let overviewConfig;
  if (target.mode === 'subject') {
    const stats = computeSubjectStats(timetable, attendance, target.subject.id, now, tracking, preferences);
    const prefix = target.status === 'current' ? 'Current class' : 'Next class';
    overviewConfig = {
      eyebrow: `${prefix} · ${formatTimeRange(target.entry.start, target.entry.end)}`,
      heading: target.subject.name,
      percentage: stats.percentage,
      safe: stats.safe,
      attendedLabel: 'Classes Attended',
      attendedValue: String(stats.attended),
      absentValue: String(stats.absent),
      unverifiedValue: String(stats.unverified),
      marginLabel: `${stats.safeLeaveClasses} ${stats.safeLeaveClasses === 1 ? 'class' : 'classes'}`,
      verifiedValue: String(stats.verified),
      breakdownUnverified: String(stats.unverified),
      breakdownAbsent: String(stats.absent),
    };
  } else {
    const stats = computeSemesterStats(timetable, attendance, now, tracking, preferences);
    const marginText = `${formatCount(stats.safeLeaveDays)} ${stats.safeLeaveDays === 1 ? 'day' : 'days'}`;
    overviewConfig = {
      eyebrow: 'Semester attendance',
      heading: 'Overall Semester',
      percentage: stats.percentage,
      safe: stats.safe,
      attendedLabel: 'Days Attended',
      attendedValue: formatCount(stats.attendedDays),
      absentValue: formatCount(stats.absentDays),
      unverifiedValue: formatCount(stats.unverifiedDays),
      marginLabel: marginText,
      verifiedValue: formatCount(stats.verifiedDays),
      breakdownUnverified: formatCount(stats.unverifiedDays),
      breakdownAbsent: formatCount(stats.absentDays),
    };
  }

  return renderOverview(overviewConfig, todayBody);
}

export function renderSubjectPopup({ entry, subject, status, stats, preferences = {} }) {
  const statusLabel = {
    verified: 'Marked Present',
    absent: 'Marked Absent',
    cancelled: 'Cancelled (excluded from attendance)',
    unverified: preferences.treatUnverifiedAsPresent !== false ? 'Unverified (counts as present)' : 'Unverified (does not count as present)',
    pending: 'Upcoming today',
  }[status];

  return `<p class="attendance-popup-time">${entry.start ? escapeHtml(formatTimeRange(entry.start, entry.end)) : 'Original class details unavailable'} · <span>${escapeHtml(statusLabel)}</span></p>
    ${entry.subjectId ? `<dl class="attendance-popup-stats">
      <div><dt>Attendance percentage</dt><dd>${stats.percentage.toFixed(1)}%</dd></div>
      <div><dt><i class="dot verified"></i>Verified</dt><dd>${stats.verified}</dd></div>
      <div><dt><i class="dot unverified"></i>Unverified</dt><dd>${stats.unverified}</dd></div>
      <div><dt><i class="dot absent"></i>Absent</dt><dd>${stats.absent}</dd></div>
      <div><dt><i class="dot cancelled"></i>Cancelled</dt><dd>${stats.cancelled}</dd></div>
      <div><dt>Classes safely bunkable</dt><dd class="${stats.safe ? 'safe-value' : 'risk-value'}">${stats.safeLeaveClasses} ${stats.safeLeaveClasses === 1 ? 'class' : 'classes'}</dd></div>
    </dl>` : '<p class="muted">This older record has no saved subject or time. Its subject statistics cannot be recovered.</p>'}
    <div class="attendance-popup-actions">
      <button type="button" class="primary-button" data-modal-action="mark-verified" data-id="${escapeHtml(entry.id)}">${icon('check')}Mark Present</button>
      <button type="button" class="danger-button" data-modal-action="mark-absent" data-id="${escapeHtml(entry.id)}">Mark Absent</button>
      <button type="button" class="cancelled-button" data-modal-action="mark-cancelled" data-id="${escapeHtml(entry.id)}">${icon('close')}Class Cancelled</button>
      ${(status === 'verified' || status === 'absent' || status === 'cancelled') ? `<button type="button" class="outline-button" data-modal-action="mark-unverified" data-id="${escapeHtml(entry.id)}">Reset to Unverified</button>` : ''}
    </div>`;
}
