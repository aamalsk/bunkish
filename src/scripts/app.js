import { loadPartials } from './partials.js';
import { setupNavigation } from './navigation.js';
import { templates } from './templates.js';
import { setupTimetable } from './timetable/controller.js';
import { setupAttendance } from './attendance/controller.js';

function startApp() {
  const status = document.querySelector('.loading-status');

  try {
    loadPartials(templates);
    let navigation;
    const attendance = setupAttendance(document, undefined, {
      onOpenTimetable: () => {
        navigation?.showView('timetable');
        void timetable.startSetup();
      },
    });
    const timetable = setupTimetable(document, undefined, {
      onChange: saved => attendance.setTimetable(saved),
    });
    navigation = setupNavigation(document, window, name => {
      timetable.onNavigate(name);
      attendance.onNavigate(name);
    });
    status.remove();
  } catch (error) {
    status.textContent = 'Bunkish could not load. Start the local server and refresh the page.';
    status.setAttribute('role', 'alert');
    console.error(error);
  }
}

startApp();
