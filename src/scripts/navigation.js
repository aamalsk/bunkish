/** Attach navigation only to the two implemented screens. */
export function setupNavigation(root = document, browser = window, onNavigate = () => {}) {
  const buttons = root.querySelectorAll('button[data-view]');
  const views = {
    attendance: root.querySelector('#attendance-view'),
    timetable: root.querySelector('#timetable-view'),
  };

  function showView(name) {
    if (!Object.hasOwn(views, name)) return;

    Object.entries(views).forEach(([viewName, view]) => {
      view.hidden = viewName !== name;
    });

    buttons.forEach(button => {
      const active = button.dataset.view === name;
      button.classList.toggle('active', active);

      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });

    root.title = name === 'timetable'
      ? 'Bunkish · Time Table'
      : 'Bunkish · Attendance Preview';
    onNavigate(name);
    browser.scrollTo(0, 0);
  }

  buttons.forEach(button => {
    button.addEventListener('click', () => showView(button.dataset.view));
  });

  return { showView };
}
