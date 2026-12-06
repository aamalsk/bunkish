import { createRestoreManager, createRestoreSource } from './restore.js';

// This gate is usable before any domain controller or valid dataset exists.
export async function openStorage(root, status, storage, { source = createRestoreSource() } = {}) {
  try { await storage.prepare(); return; }
  catch (error) { status.textContent = `${error.message} Existing files were preserved.`; }
  const shell = root.querySelector('.app-shell');
  const children = [...shell.children].filter(child => child !== status);
  const hiddenStates = children.map(child => child.hidden);
  children.forEach(child => { child.hidden = true; });
  const panel = root.createElement('section');
  panel.className = 'panel storage-location storage-setup';
  const title = root.createElement('h2');
  title.textContent = 'Choose your Bunkish folder';
  const description = root.createElement('p');
  description.textContent = 'Select a dedicated folder in local shared storage, such as Documents/Bunkish. All semesters, attendance, drafts and preferences stay there. Select an existing Bunkish folder to recover your data, or an empty folder to start. You can copy the whole folder using a file manager after saves finish.';
  panel.append(title, description);
  shell.append(panel);
  const restoration = createRestoreManager(storage, source);
  await new Promise(resolve => {
    let busy = false;
    const buttons = [];
    function button(label, operation) {
      const element = root.createElement('button');
      element.className = 'outline-button';
      element.textContent = label;
      element.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        buttons.forEach(button => { button.disabled = true; });
        try {
          if (await operation() === false) return;
          panel.remove();
          children.forEach((child, index) => { child.hidden = hiddenStates[index]; });
          resolve();
        } catch (error) { status.textContent = `${error.message} Existing files were preserved.`; }
        finally { busy = false; buttons.forEach(button => { button.disabled = false; }); }
      });
      buttons.push(element);
      panel.append(element);
    }
    button('Select storage folder', () => storage.connect());
    button('Retry folder access', () => storage.prepare());
    button('Recover interrupted operation', async () => {
      if (!root.defaultView.confirm('Recover storage using verified originals? A damaged or incomplete transaction will be rolled back and changes from that operation will be lost. If originals cannot be verified, nothing will be overwritten.')) return false;
      await storage.recover();
    });
    button('Restore from folder or ZIP file', async () => {
      const pending = await restoration.select();
      if (!pending || !root.defaultView.confirm(`Replace the selected dataset with ${pending.semesters} semester(s), including attendance, drafts and preferences?`)) return false;
      await pending.restore();
    });
  });
}
