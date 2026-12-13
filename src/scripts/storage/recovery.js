import { createRestoreManager, createRestoreSource } from './restore.js';

// This gate is usable before any domain controller or valid dataset exists.
export async function openStorage(root, status, storage, {
  source = createRestoreSource(), allowUnconfigured = false, prompt = false,
  cancellable = false, onStateChange = () => {}, selectImmediately = false, existingOnly = false,
} = {}) {
  if (selectImmediately) {
    try { return await storage.connect({ existingOnly }); }
    catch (error) {
      if (!storage.selectionRecovery) throw error;
      status.textContent = error.message;
    }
  } else if (!prompt) {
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
  const progress = root.createElement('div');
  progress.className = 'storage-setup-progress';
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Preparing your storage');
  progress.hidden = true;
  panel.append(title, description, location, notice, progress);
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
    let selectionDialog;
    let selectionNotice;
    let cancelRecovery;
    function finish(connected) {
      selectionDialog?.close?.();
      panel.remove();
      children.forEach((child, index) => { child.hidden = hiddenStates[index]; });
      onStateChange(null);
      resolve(connected);
    }
    const cancel = () => {
      if (busy) return;
      if (storage.selectionRecovery) { void cancelRecovery(); return; }
      if (cancellable) finish(false);
    };
    onStateChange({ cancel });
    function showSelectionRecovery() {
      if (!storage.selectionRecovery || selectionDialog) return;
      selectionDialog = root.createElement('dialog');
      selectionDialog.className = 'timetable-dialog';
      selectionDialog.setAttribute('data-selection-recovery', '');
      selectionDialog.setAttribute('role', 'dialog');
      selectionDialog.setAttribute('aria-labelledby', 'selection-recovery-title');
      const heading = root.createElement('h2');
      heading.setAttribute('id', 'selection-recovery-title');
      heading.textContent = 'Recover selected data folder';
      selectionNotice = root.createElement('p');
      selectionNotice.setAttribute('role', 'status');
      const folder = storage.selectionRecovery.folder?.replace(/^com\.android\.externalstorage\.documents:/, '') || 'the selected folder';
      selectionNotice.textContent = `${folder} contains an interrupted operation. Close other apps editing this folder before recovery. Recover data using verified originals before opening it. Incomplete changes will be rolled back. Cancel keeps the recovery files and your current connection.`;
      selectionDialog.append(heading, selectionNotice);
      panel.append(selectionDialog);
      button('Recover data', () => storage.recoverSelection(), { selectedRecovery: true, target: selectionDialog });
      button('Cancel', async () => {
        await storage.cancelSelectionRecovery();
        selectionDialog.close?.();
        selectionDialog.remove();
        selectionDialog = null;
        if (cancellable) finish(false);
        return false;
      }, { selectedRecovery: true, target: selectionDialog, cancelAction: true });
      selectionDialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
      selectionDialog.showModal?.();
    }
    function button(label, operation, { recovery = false, selectedRecovery = false, target = panel, cancelAction = false, preparing = false } = {}) {
      const element = root.createElement('button');
      element.className = 'outline-button';
      element.textContent = label;
      const act = async () => {
        if (busy) return;
        if (selectedRecovery ? !storage.selectionRecovery : storage.selectionRecovery) return;
        if (recovery && (!allowRecovery || selectionAttempted || storage.connectionUncertain || storage.connectionVersion !== recoveryVersion)) return;
        busy = true;
        buttons.forEach(button => { button.disabled = true; });
        const previousNotice = notice.textContent;
        const preparingMessage = 'Setting up your data folder and checking files…';
        if (preparing) {
          title.textContent = 'Preparing your storage';
          description.hidden = true;
          location.hidden = true;
          notice.textContent = preparingMessage;
          progress.hidden = false;
        }
        try {
          if (await operation() === false) return;
          finish(true);
        } catch (error) {
          const message = error.code === 'RECOVERY_CONFLICT' ? error.message : `${error.message} Existing files were preserved.`;
          notice.textContent = message;
          if (selectionNotice) selectionNotice.textContent = message;
          status.textContent = message;
          showSelectionRecovery();
        }
        finally {
          if (preparing) {
            progress.hidden = true;
            title.textContent = 'Choose your Bunkish folder';
            description.hidden = false;
            location.hidden = false;
            if (notice.textContent === preparingMessage) notice.textContent = previousNotice;
          }
          busy = false;
          buttons.forEach(button => { button.disabled = false; });
        }
      };
      element.addEventListener('click', act);
      if (cancelAction) cancelRecovery = act;
      buttons.push(element);
      if (recovery) {
        recoveryButtons.push(element);
        element.hidden = !allowRecovery;
      }
      target.append(element);
      return element;
    }
    button('Select storage folder', () => {
      selectionAttempted = true;
      allowRecovery = false;
      recoveryButtons.forEach(button => { button.hidden = true; });
      if (connectedRecovery) connectedRecovery.hidden = true;
      return storage.connect({ existingOnly });
    }, { preparing: true });
    if (prompt && !storage.connectionUncertain && (storage.configured || storage.connectionUnavailable)) {
      connectedRecovery = button('Recovery for connected folder', async () => {
        if (selectionAttempted || storage.connectionUncertain || storage.connectionVersion !== recoveryVersion) return false;
        if (!root.defaultView.confirm(`These recovery actions apply only to ${recoveryLabel}, the currently connected data folder, not a folder selected unsuccessfully. Continue?`)) return false;
        allowRecovery = true;
        recoveryButtons.forEach(button => { button.hidden = false; });
        return false;
      });
    }
    button('Retry folder access', () => storage.reload ? storage.reload() : storage.prepare(), { recovery: true, preparing: true });
    button('Recover interrupted operation', async () => {
      if (!root.defaultView.confirm(`Recover ${recoveryLabel} using verified originals? Close other apps editing this folder first. A damaged or incomplete transaction will be rolled back and changes from that operation will be lost. If originals cannot be verified, nothing will be overwritten.`)) return false;
      await storage.recover();
    }, { recovery: true });
    button('Restore from folder or ZIP file', async () => {
      const pending = await restoration.select();
      if (!pending || !root.defaultView.confirm(`Replace ${recoveryLabel} with ${pending.semesters} semester(s), including attendance, drafts and preferences? A verified backup of existing files must be saved outside the data folder before replacement.`)) return false;
      await pending.restore({ confirmed: true });
    }, { recovery: true });
    if (cancellable) button('Not now', () => { finish(false); return false; });
    showSelectionRecovery();
  });
}
