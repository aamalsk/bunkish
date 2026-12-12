import { requireNativePlugin } from './native-plugins.js';

/**
 * Coordinates Android back button/gesture handling with active dialogs, overlays,
 * sub-screens, and main tabs while preserving normal exit on the root screen.
 */
export function setupBackNavigation({
  plugin = requireNativePlugin('BackNavigation'),
  getCurrentView = () => 'attendance',
  showRootView = () => {},
  handlers = {},
  overlay = null,
  isBusy = () => false,
  onBusyBack = () => {},
} = {}) {
  let lastEnabled = null;
  let listener = null;
  let destroyed = false;

  function canHandleBack() {
    if (overlay?.isOpen()) return true;
    if (isBusy()) return true;
    const view = getCurrentView();
    if (view !== 'attendance') return true;
    return Boolean(handlers.attendance?.()?.canHandleBack?.());
  }

  function sync() {
    if (destroyed) return;
    const enabled = canHandleBack();
    if (enabled === lastEnabled) return;
    lastEnabled = enabled;
    const update = Promise.resolve(plugin.setEnabled({ enabled }));
    void update.catch(error => {
      console.error('Android back navigation update failed', error);
      if (lastEnabled === enabled) lastEnabled = null;
    });
    return update;
  }

  function handleBack() {
    if (overlay?.handleBack()) { sync(); return true; }
    if (isBusy()) { onBusyBack(); sync(); return true; }
    const view = getCurrentView();
    const controller = handlers[view]?.();
    if (controller?.handleBack?.()) {
      sync();
      return true;
    }
    if (view !== 'attendance') {
      showRootView();
      sync();
      return true;
    }
    sync();
    return false;
  }

  const listening = Promise.resolve(plugin.addListener('backPressed', () => {
    if (!destroyed) handleBack();
  })).then(handle => {
    if (destroyed) {
      void handle?.remove?.();
      return;
    }
    listener = handle;
    return sync();
  });

  const ready = Promise.all([listening, sync()]);

  return {
    ready,
    canHandleBack,
    handleBack,
    sync,
    destroy() {
      destroyed = true;
      const activeListener = listener;
      listener = null;
      if (activeListener?.remove) void Promise.resolve(activeListener.remove()).catch(() => {});
      if (lastEnabled) {
        lastEnabled = false;
        void Promise.resolve(plugin.setEnabled({ enabled: false })).catch(() => {});
      }
    },
  };
}
