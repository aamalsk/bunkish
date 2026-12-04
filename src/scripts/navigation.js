/** Attach navigation to implemented screens. */
export function setupNavigation(root = document, browser = window, onNavigate = () => {}) {
  const buttons = root.querySelectorAll('button[data-view]');
  const views = {
    attendance: '#attendance-view',
    timetable: '#timetable-view',
    settings: '#settings-view',
    management: '#management-view',
  };

  function showView(name) {
    if (!Object.hasOwn(views, name)) return;

    Object.entries(views).forEach(([viewName, selector]) => {
      const view = root.querySelector(selector);
      if (view) view.hidden = viewName !== name;
    });

    buttons.forEach(button => {
      const active = button.dataset.view === name;
      button.classList.toggle('active', active);

      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });

    root.title = name === 'management' ? 'Bunkish · Attendance Management' : name === 'timetable'
      ? 'Bunkish · Time Table'
      : name === 'settings' ? 'Bunkish · Settings' : 'Bunkish · Attendance Preview';
    onNavigate(name);
    root.querySelector(views[name])?.scrollTo?.(0, 0);
    browser.scrollTo(0, 0);
  }

  buttons.forEach(button => {
    button.addEventListener('click', () => showView(button.dataset.view));
  });

  return { showView };
}
