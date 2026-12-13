import { escapeHtml, icon } from '../timetable/render.js';
import { formatBytes, renderNotes } from './release.js';

export function updatesSettings(updater, canSave) {
  if (!updater) return '';
  return `<div class="workflow-heading">
    <button class="icon-button" data-settings-action="back" aria-label="Back to Settings">${icon('back')}</button>
    <h2 data-screen-heading tabindex="-1">App updates</h2>
  </div><div class="settings-list general-settings-list">
    <div class="settings-row settings-option"><span class="settings-option-label">${icon('badge-info')}<span>Current version</span></span><span>${escapeHtml(updater.state.version || 'Unavailable')}</span></div>
    <button class="settings-row settings-option" data-settings-action="check-updates" ${updater.active || updater.state.mode === 'checking' ? 'disabled' : ''}><span class="settings-option-label">${icon('refresh-ccw')}<span>${updater.state.mode === 'checking' ? 'Checking for updates…' : 'Check for updates'}</span></span></button>
    <button class="settings-row settings-option" data-settings-action="toggle-updates" role="switch" aria-checked="${updater.enabled}" aria-labelledby="updates-label" aria-describedby="updates-description" ${!canSave || updater.saving || updater.active ? 'disabled' : ''}>
      <span class="settings-option-label">${icon('clock-check')}<span><span id="updates-label">Auto check updates</span><small id="updates-description" class="settings-preference-description">Bunkish checks for updates once every 72 hours when opened.${!canSave ? ' Select a data folder to save this preference.' : ''}</small></span></span>
      <span class="settings-toggle" aria-hidden="true"><span class="settings-toggle-thumb"></span></span>
    </button></div>`;
}

export function setupUpdaterDialog(root, getUpdater) {
  const dialog = root.createElement('dialog');
  dialog.className = 'timetable-dialog updater-dialog';
  dialog.setAttribute('aria-labelledby', 'updater-title');
  root.querySelector('.app-shell').append(dialog);
  let wasVisible = false, lastMode = '', previousFocus;
  function render(state) {
    const progress = ['downloading', 'verifying'].includes(state.mode);
    const percent = state.release ? Math.min(100, Math.floor(state.bytes / state.release.size * 100)) : 0;
    if (state.mode === 'downloading' && lastMode === state.mode && dialog.open) {
      dialog.querySelector('[data-percent]').textContent = `${percent}%`;
      dialog.querySelector('progress').value = percent;
      dialog.querySelector('[data-size]').textContent = `${formatBytes(state.bytes)} / ${formatBytes(state.release.size)}`;
      return;
    }
    const release = state.release;
    const title = { checking: 'Checking for updates', available: 'Update available', current: "You're up to date", error: state.errorTitle || (state.message.startsWith('Update unavailable') ? 'Update unavailable' : 'Unable to check for updates'),
      downloading: 'Downloading update', verifying: 'Verifying update', permission: 'Allow app updates', 'permission-settings': 'Waiting for Android', preparing: 'Preparing installation', installing: 'Installing update', cancelling: 'Cancelling download', result: 'App update' }[state.mode] || 'App updates';
    const button = (action, text, primary = false) => `<button type="button" class="${primary ? 'primary-button' : 'settings-row updater-secondary'}" data-update-action="${action}">${text}</button>`;
    dialog.innerHTML = `<h2 id="updater-title" tabindex="-1">${escapeHtml(title)}</h2><div class="updater-body">
      ${state.mode === 'available' ? `<p>Installed version: ${escapeHtml(state.version)}<br>Latest version: ${escapeHtml(release.version)}<br>Released: ${escapeHtml(new Date(release.publishedAt).toLocaleDateString())}<br>Download size: ${formatBytes(release.size)}</p><h3>What's new</h3><div class="updater-notes">${renderNotes(release.notes)}</div>`
        : progress ? `<p>Bunkish ${escapeHtml(release.version)}</p>${state.mode === 'downloading' ? `<p data-percent aria-live="off">${percent}%</p><progress max="100" value="${percent}" aria-label="Download progress"></progress><p class="updater-download-notice"><svg aria-hidden="true"><use href="#info"></use></svg><span>Keep Bunkish open until the download finishes. Leaving the app will cancel the download.</span></p><p data-size>${formatBytes(state.bytes)} / ${formatBytes(release.size)}</p>` : '<p role="status">Checking APK size, checksum, package, signing identity and version…</p>'}`
          : state.mode === 'permission' ? '<p>Android requires permission for Bunkish to open downloaded app updates. Enable app installation from Bunkish (or “Unknown sources” on older Android versions), then return here. Android will ask you to confirm installation.</p>'
            : `<p role="status">${escapeHtml(state.message || ({ checking: 'Contacting GitHub…', installing: 'Confirm installation in Android. Opening the installer does not mean the update has been installed.', 'permission-settings': 'Return from Android settings to continue.', cancelling: 'Stopping the download and removing temporary files…' }[state.mode] || 'Please wait…'))}</p>`}
      </div><div class="updater-actions">${state.mode === 'available' ? button('download', 'Download update', true) + button('dismiss', 'Later')
        : state.mode === 'downloading' || state.mode === 'verifying' ? button('dismiss', 'Cancel download')
          : state.mode === 'permission' ? button('permission', 'Open Android settings', true) + button('dismiss', 'Cancel update')
            : ['installing', 'preparing', 'permission-settings', 'cancelling'].includes(state.mode) ? '' : button('dismiss', state.mode === 'checking' ? 'Close' : 'OK')}</div>`;
    const modeChanged = lastMode !== state.mode;
    lastMode = state.mode;
    if (state.visible && !dialog.open) {
      previousFocus = root.activeElement;
      dialog.showModal();
    }
    if (state.visible && modeChanged) dialog.querySelector('#updater-title')?.focus();
    if (!state.visible && dialog.open) dialog.close();
    if (wasVisible && !state.visible) previousFocus?.focus?.();
    wasVisible = state.visible;
  }
  const click = event => {
    const action = event.target.closest('[data-update-action]')?.dataset.updateAction;
    const updater = getUpdater();
    if (action === 'download') void updater.download();
    if (action === 'permission') void updater.openPermission();
    if (action === 'dismiss') void updater.dismiss();
  };
  const cancel = event => { event.preventDefault(); void getUpdater().dismiss(); };
  dialog.addEventListener('click', click);
  dialog.addEventListener('cancel', cancel);
  return { render, destroy() { dialog.removeEventListener('click', click); dialog.removeEventListener('cancel', cancel); if (dialog.open) dialog.close(); dialog.remove(); } };
}
