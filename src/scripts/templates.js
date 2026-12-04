// Raw imports let Vite track HTML edits and bundle fragments for production.
import icons from '../components/icons.html?raw';
import header from '../components/header.html?raw';
import navigation from '../components/navigation.html?raw';
import attendance from '../views/attendance.html?raw';
import timetable from '../views/timetable.html?raw';
import management from '../views/management.html?raw';
import settings from '../views/settings.html?raw';

export const templates = {
  'src/components/icons.html': icons,
  'src/components/header.html': header,
  'src/components/navigation.html': navigation,
  'src/views/attendance.html': attendance,
  'src/views/timetable.html': timetable,
  'src/views/settings.html': settings,
  'src/views/management.html': management,
};
