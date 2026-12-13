import welcome from '../views/welcome.html?raw';

// Installation-level state is deliberately independent of portable user datasets.
export async function showWelcome(root, plugin) {
  if ((await plugin.getCompletion()).completed) return;
  const shell = root.querySelector('.app-shell');
  const children = [...shell.children];
  const hidden = children.map(child => child.hidden);
  children.forEach(child => { child.hidden = true; });
  const template = root.createElement('template');
  template.innerHTML = welcome;
  const screen = template.content.firstElementChild;
  shell.append(screen);
  const button = screen.querySelector('button');
  const notice = screen.querySelector('[role="status"]');
  button.focus();
  await new Promise(resolve => {
    let saving = false;
    button.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      button.disabled = true;
      try {
        await plugin.complete();
        screen.remove();
        children.forEach((child, index) => { child.hidden = hidden[index]; });
        resolve();
      } catch {
        notice.textContent = 'Could not save welcome completion. Please try again.';
      } finally {
        saving = false;
        button.disabled = false;
      }
    });
  });
}
