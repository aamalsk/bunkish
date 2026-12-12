import { CHECK_INTERVAL, releaseResult } from './release.js';

export function createUpdater({ plugin, preferences, canPresent = () => true, prepareInstall = async () => {},
  now = () => Date.now(), onChange = () => {}, onBackStateChange = () => {} }) {
  let state = { mode: 'idle', visible: false, version: '', release: null, bytes: 0, message: '' };
  let destroyed = false, checking = false, saving = false, operation = 0, listener, externalListener, restoredExternal = false, externalFinished = false, lastCheck = 0, pending = false;
  const backgroundMessage = 'Download cancelled because Bunkish went into the background. Keep Bunkish open and download the update again from the beginning.';
  const activeModes = ['downloading', 'verifying', 'preparing', 'permission', 'permission-settings', 'installing', 'cancelling'];
  const update = patch => {
    if (destroyed) return;
    state = { ...state, ...patch };
    onChange(state);
    onBackStateChange();
  };
  const enabled = () => preferences.get().automaticallyCheckUpdates !== false;
  const active = () => activeModes.includes(state.mode);
  function present() {
    if (!destroyed && pending && canPresent()) { pending = false; update({ visible: true }); }
  }
  const ready = (async () => {
    if (typeof plugin === 'function') plugin = plugin();
    listener = await plugin.addListener('downloadProgress', event => {
      if (destroyed || event.id !== String(operation) || !['downloading', 'verifying'].includes(state.mode)) return;
      if (!Number.isFinite(event.bytes) || event.bytes < state.bytes || event.bytes > state.release.size) return;
      update({ bytes: event.bytes, mode: event.phase === 'verifying' ? 'verifying' : state.mode });
    });
    if (destroyed) { await listener?.remove(); return; }
    externalListener = await plugin.addListener('externalResult', event => {
      externalFinished = true;
      if (restoredExternal && !destroyed) update({ mode: 'result', message: event.status === 'cancelled' ? 'Update cancelled.' : 'Android has finished the update attempt. Check the installed version before retrying.' });
    });
    if (destroyed) { await externalListener?.remove(); return; }
    const info = await plugin.getInfo();
    if (destroyed) return;
    lastCheck = Number.isFinite(info.lastAutomaticCheck) ? info.lastAutomaticCheck : 0;
    restoredExternal = Boolean(info.externalPending) && !externalFinished;
    update({ version: info.version, ...(restoredExternal ? { mode: 'installing', visible: true } : {}) });
  })();
  // Startup must remain usable if the native updater cannot initialize.
  void ready.catch(error => update({ mode: 'error', message: error.message || 'Unable to read the installed version.' }));

  async function check(manual = false) {
    try { await ready; } catch { if (manual) update({ visible: true }); return; }
    if (destroyed || checking || active() || (!manual && (state.visible || pending || saving))) return;
    if (!manual && (!enabled() || (lastCheck > 0 && now() - lastCheck < CHECK_INTERVAL))) return;
    checking = true;
    const id = ++operation;
    update({ mode: 'checking', visible: manual, message: '', errorTitle: '', release: null });
    try {
      if (!manual) {
        lastCheck = now();
        await plugin.recordAutomaticCheck();
        // A user can disable automatic checks while the cache write is in flight.
        if (!enabled()) { update({ mode: 'idle' }); return; }
      }
      const release = releaseResult(await plugin.fetchLatest(), state.version);
      if (destroyed || id !== operation) return;
      update({ mode: release ? 'available' : 'current', release,
        message: release ? '' : `You're up to date. Installed version: ${state.version}` });
      if (!manual && release && enabled()) { pending = true; present(); }
    } catch (error) {
      if (destroyed || id !== operation) return;
      update({ mode: 'error', message: error.message || 'Unable to check for updates. Check your connection and try again.' });
    } finally { checking = false; }
  }

  async function toggle() {
    if (saving || active() || destroyed || !preferences.canSave()) return;
    saving = true; update({});
    try {
      await preferences.save({ ...preferences.get(), automaticallyCheckUpdates: !enabled() });
      if (!enabled() && pending) { pending = false; update({ mode: 'idle' }); }
    } catch (error) { update({ mode: 'error', visible: true, message: error.message }); }
    finally { saving = false; update({}); }
  }

  async function finishInstall(id) {
    update({ mode: 'preparing', message: 'Finishing pending saves…' });
    await prepareInstall();
    if (destroyed || id !== operation) return;
    update({ mode: 'installing' });
    const result = await plugin.install();
    if (destroyed || id !== operation) return;
    update({ mode: 'result', message: result.status === 'cancelled' ? 'Update cancelled.' : result.status === 'completed'
      ? 'Android has finished the installation flow. The installed version will be checked when Bunkish next opens.' : 'Android could not install the update. Download it again to retry.' });
  }
  async function installOrRequestPermission(id) {
    const permission = await plugin.installationPermission();
    if (destroyed || id !== operation) return;
    if (permission.allowed) await finishInstall(id);
    else update({ mode: 'permission' });
  }
  async function fail(error, id) {
    if (destroyed || id !== operation) return;
    await plugin.cancel().catch(() => {});
    if (destroyed || id !== operation) return;
    update(error.code === 'DOWNLOAD_BACKGROUNDED'
      ? { mode: 'result', visible: true, bytes: 0, message: backgroundMessage }
      : { mode: 'error', errorTitle: 'Unable to update', message: error.message || 'The update failed. Download it again to retry.' });
  }
  async function download() {
    if (state.mode !== 'available' || !state.release || destroyed) return;
    const id = ++operation;
    update({ mode: 'downloading', bytes: 0 });
    try {
      await plugin.download({ ...state.release, id: String(id) });
      if (destroyed || id !== operation) return;
      update({ mode: 'verifying', bytes: state.release.size });
      await installOrRequestPermission(id);
    } catch (error) { await fail(error, id); }
  }
  async function openPermission() {
    if (state.mode !== 'permission' || destroyed) return;
    const id = operation;
    update({ mode: 'permission-settings' });
    try {
      const permission = await plugin.openInstallationSettings();
      if (destroyed || id !== operation) return;
      if (permission.allowed) await finishInstall(id);
      else update({ mode: 'result', message: 'Update cancelled. Installation permission was not granted.' });
    } catch (error) { await fail(error, id); }
  }
  async function dismiss(background = false) {
    if (destroyed || ['preparing', 'installing', 'permission-settings', 'cancelling'].includes(state.mode)) return;
    pending = false;
    if (active()) {
      const id = ++operation;
      update({ mode: 'cancelling' });
      try { await plugin.cancel(); }
      catch (error) { if (!destroyed && id === operation) update({ mode: 'error', message: error.message }); return; }
      if (destroyed || id !== operation) return;
    }
    // Closing a manual check does not abort the HTTP request or allow a duplicate.
    update(background ? { visible: true, mode: 'result', bytes: 0, message: backgroundMessage }
      : { visible: false, mode: checking ? 'checking' : 'idle' });
  }
  return {
    ready, check, toggle, download, openPermission, dismiss,
    get state() { return state; }, get enabled() { return enabled(); },
    get saving() { return saving; }, get active() { return active(); },
    wake() { present(); },
    foreground() { present(); void check(false); },
    background() { if (['downloading', 'verifying'].includes(state.mode)) void dismiss(true); },
    handleBack() { if (!state.visible) return false; void dismiss(); return true; },
    destroy() {
      destroyed = true; operation++; pending = false;
      if (listener) void Promise.resolve(listener.remove()).catch(() => {});
      if (externalListener) void Promise.resolve(externalListener.remove()).catch(() => {});
      if (active() && !['installing', 'permission-settings'].includes(state.mode)) void plugin.cancel().catch(() => {});
    },
  };
}
