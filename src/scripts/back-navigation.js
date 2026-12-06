import { Capacitor, registerPlugin } from '@capacitor/core';

const NativeBackNavigation = registerPlugin('BackNavigation');

/**
 * Coordinates Android back button/gesture handling with active dialogs, overlays,
 * sub-screens, and main tabs while preserving normal exit on the root screen.
 */
export function setupBackNavigation({
  platform = Capacitor.getPlatform(),
  plugin = NativeBackNavigation,
  getCurrentView = () => 'attendance',
  showRootView = () => {},
  handlers = {},
  isBusy = () => false,
  onBusyBack = () => {},
} = {}) {
  const android = platform === 'android';
  let lastEnabled = null;
  let listener = null;
  let destroyed = false;

  function canHandleBack() {
    if (isBusy()) return true;
    const view = getCurrentView();
    if (view !== 'attendance') return true;
    return Boolean(handlers.attendance?.()?.canHandleBack?.());
  }

  function sync() {
    if (!android || destroyed) return;
    const enabled = canHandleBack();
    if (enabled === lastEnabled) return;
    lastEnabled = enabled;
    Promise.resolve(plugin.setEnabled?.({ enabled })).catch(() => {
      if (lastEnabled === enabled) lastEnabled = null;
    });
  }

  function handleBack() {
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

  if (android && typeof plugin?.addListener === 'function') {
    Promise.resolve(plugin.addListener('backPressed', () => {
      if (!destroyed) handleBack();
    })).then(handle => {
      if (destroyed) {
        void handle?.remove?.();
        return;
      }
      listener = handle;
      sync();
    }).catch(() => {});
  }

  sync();

  return {
    canHandleBack,
    handleBack,
    sync,
    destroy() {
      destroyed = true;
      const activeListener = listener;
      listener = null;
      if (activeListener?.remove) void Promise.resolve(activeListener.remove()).catch(() => {});
      if (android && lastEnabled) {
        lastEnabled = false;
        void Promise.resolve(plugin.setEnabled?.({ enabled: false })).catch(() => {});
      }
    },
  };
}
