import { loadPartials } from './partials.js';
import { setupNavigation } from './navigation.js';
import { templates } from './templates.js';
import { setupTimetable } from './timetable/controller.js';

function startApp() {
  const status = document.querySelector('.loading-status');

  try {
    loadPartials(templates);
    const timetable = setupTimetable();
    setupNavigation(document, window, name => timetable.onNavigate(name));
    status.remove();
  } catch (error) {
    status.textContent = 'Bunkish could not load. Start the local server and refresh the page.';
    status.setAttribute('role', 'alert');
    console.error(error);
  }
}

startApp();
