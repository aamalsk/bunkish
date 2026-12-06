import { createRestoreManager, createRestoreSource } from './restore.js';

// This gate is usable before any domain controller or valid dataset exists.
export async function openStorage(root, status, storage, {
  source = createRestoreSource(), allowUnconfigured = false, prompt = false,
  cancellable = false, onStateChange = () => {},
} = {}) {
  if (!prompt) {
    try { await storage.prepare({ allowUnconfigured }); return true; }
    catch (error) { status.textContent = `${error.message} Existing files were preserved.`; }
  }
  const shell = root.querySelector('.app-shell');
  const children = [...shell.children].filter(child => child !== status);
  const hiddenStates = children.map(child => child.hidden);
  children.forEach(child => { child.hidden = true; });
  const panel = root.createElement('section');
  panel.className = 'panel storage-location storage-setup';
  const title = root.createElement('h2');
  title.textContent = 'Choose your Bunkish folder';
  const description = root.createElement('p');
  description.textContent = 'Your data stays on your device. Nothing is transmitted externally.';
  const location = root.createElement('p');
  location.textContent = 'Documents/Bunkish is recommended for consistency, but any supported folder can be selected. Select an existing Bunkish folder to recover your data, or an empty folder to start. All semesters, attendance, drafts and preferences stay there. You can copy the whole folder using a file manager after saves finish.';
  const notice = root.createElement('p');
  const recoveryLabel = storage.connectionIdentity?.replace(/^com\.android\.externalstorage\.documents:/, '') || 'the connected folder';
  notice.setAttribute('role', 'status');
  notice.textContent = prompt && storage.configured ? `Connected folder: ${recoveryLabel}. Selecting another folder does not restore or repair it.` : prompt ? '' : status.textContent;
  panel.append(title, description, location, notice);
  shell.append(panel);
  const restoration = createRestoreManager(storage, source);
  return new Promise(resolve => {
    let busy = false;
    const buttons = [];
    const recoveryButtons = [];
    let allowRecovery = !prompt && !storage.connectionUncertain;
    let selectionAttempted = false;
    const recoveryVersion = storage.connectionVersion;
    let connectedRecovery;
    function finish(connected) {
      panel.remove();
      children.forEach((child, index) => { child.hidden = hiddenStates[index]; });
      onStateChange(null);
      resolve(connected);
    }
    const cancel = () => { if (!busy && cancellable) finish(false); };
    onStateChange({ cancel });
    function button(label, operation, { recovery = false } = {}) {
      const element = root.createElement('button');
      element.className = 'outline-button';
      element.textContent = label;
      element.addEventListener('click', async () => {
        if (busy) return;
        if (recovery && (!allowRecovery || selectionAttempted || storage.connectionUncertain || storage.connectionVersion !== recoveryVersion)) return;
        busy = true;
        buttons.forEach(button => { button.disabled = true; });
        try {
          if (await operation() === false) return;
          finish(true);
        } catch (error) {
          notice.textContent = `${error.message} Existing files were preserved.`;
          status.textContent = notice.textContent;
          // A failed candidate is already discarded. Never offer operations on
          // the active folder as though they would repair that candidate.
        }
        finally { busy = false; buttons.forEach(button => { button.disabled = false; }); }
      });
      buttons.push(element);
      if (recovery) {
        recoveryButtons.push(element);
        element.hidden = !allowRecovery;
      }
      panel.append(element);
      return element;
    }
    button('Select storage folder', () => {
      selectionAttempted = true;
      allowRecovery = false;
      recoveryButtons.forEach(button => { button.hidden = true; });
      if (connectedRecovery) connectedRecovery.hidden = true;
      return storage.connect();
    });
    if (prompt && !storage.connectionUncertain && (storage.configured || storage.connectionUnavailable)) {
      connectedRecovery = button('Recovery for connected folder', async () => {
        if (selectionAttempted || storage.connectionUncertain || storage.connectionVersion !== recoveryVersion) return false;
        if (!root.defaultView.confirm(`These recovery actions apply only to ${recoveryLabel}, the currently connected data folder, not a folder selected unsuccessfully. Continue?`)) return false;
        allowRecovery = true;
        recoveryButtons.forEach(button => { button.hidden = false; });
        return false;
      });
    }
    button('Retry folder access', () => storage.reload ? storage.reload() : storage.prepare(), { recovery: true });
    button('Recover interrupted operation', async () => {
      if (!root.defaultView.confirm(`Recover ${recoveryLabel} using verified originals? A damaged or incomplete transaction will be rolled back and changes from that operation will be lost. If originals cannot be verified, nothing will be overwritten.`)) return false;
      await storage.recover();
    }, { recovery: true });
    button('Restore from folder or ZIP file', async () => {
      const pending = await restoration.select();
      if (!pending || !root.defaultView.confirm(`Replace ${recoveryLabel} with ${pending.semesters} semester(s), including attendance, drafts and preferences? A verified backup of existing files must be saved outside the data folder before replacement.`)) return false;
      await pending.restore({ confirmed: true });
    }, { recovery: true });
    if (cancellable) button('Not now', () => { finish(false); return false; });
  });
}
