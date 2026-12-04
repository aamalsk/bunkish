import assert from 'node:assert/strict';
import test from 'node:test';
import { setupNavigation } from '../src/scripts/navigation.js';

function createButton(view, active = false) {
  return {
    dataset: { view },
    attributes: active ? { 'aria-current': 'page' } : {},
    active,
    classList: {
      toggle(name, value) { this[name] = value; },
    },
    addEventListener(event, callback) { this[event] = callback; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  };
}

test('navigation switches screens, titles, and accessible active state both ways', () => {
  const buttons = [createButton('attendance', true), createButton('timetable')];
  const viewScrolls = [];
  const views = {
    '#attendance-view': { hidden: false, scrollTo: (...position) => viewScrolls.push(['attendance', ...position]) },
    '#timetable-view': { hidden: true, scrollTo: (...position) => viewScrolls.push(['timetable', ...position]) },
  };
  const root = {
    title: 'Bunkish · Attendance Preview',
    querySelectorAll: () => buttons,
    querySelector: selector => views[selector],
  };
  const scrolls = [];
  setupNavigation(root, { scrollTo: (...position) => scrolls.push(position) });

  // Initialization keeps the default attendance screen visible.
  assert.equal(views['#attendance-view'].hidden, false);
  assert.equal(views['#timetable-view'].hidden, true);

  buttons[1].click();
  assert.equal(views['#attendance-view'].hidden, true);
  assert.equal(views['#timetable-view'].hidden, false);
  assert.equal(root.title, 'Bunkish · Time Table');
  assert.equal(buttons[1].attributes['aria-current'], 'page');
  assert.equal(buttons[0].attributes['aria-current'], undefined);
  assert.equal(buttons[1].classList.active, true);
  assert.equal(buttons[0].classList.active, false);

  buttons[0].click();
  assert.equal(views['#attendance-view'].hidden, false);
  assert.equal(views['#timetable-view'].hidden, true);
  assert.equal(root.title, 'Bunkish · Attendance Preview');
  assert.equal(buttons[0].attributes['aria-current'], 'page');
  assert.equal(buttons[1].attributes['aria-current'], undefined);
  assert.deepEqual(scrolls, [[0, 0], [0, 0]]);
  assert.deepEqual(viewScrolls, [['timetable', 0, 0], ['attendance', 0, 0]]);
});

test('Settings navigation resolves freshly mounted semester views', () => {
  const buttons = [createButton('attendance'), createButton('settings')];
  const views = { '#attendance-view': { hidden: false }, '#timetable-view': { hidden: true }, '#settings-view': { hidden: true } };
  const root = { title: '', querySelectorAll: () => buttons, querySelector: selector => views[selector] };
  const navigation = setupNavigation(root, { scrollTo() {} });
  buttons[1].click();
  assert.equal(root.title, 'Bunkish · Settings');
  assert.equal(views['#settings-view'].hidden, false);
  views['#attendance-view'] = { hidden: false };
  navigation.showView('settings');
  assert.equal(views['#attendance-view'].hidden, true);
  assert.equal(buttons[1].attributes['aria-current'], 'page');
});

test('Attendance Management participates in navigation and resolves replaced semester views', () => {
  const buttons = [createButton('attendance'), createButton('management')];
  const views = { '#attendance-view': { hidden: false }, '#management-view': { hidden: true } };
  const root = { title: '', querySelectorAll: () => buttons, querySelector: selector => views[selector] };
  const navigation = setupNavigation(root, { scrollTo() {} });
  buttons[1].click();
  assert.equal(root.title, 'Bunkish · Attendance Management');
  assert.equal(views['#management-view'].hidden, false);
  assert.equal(views['#attendance-view'].hidden, true);
  views['#management-view'] = { hidden: true };
  navigation.showView('management');
  assert.equal(views['#management-view'].hidden, false);
  assert.equal(buttons[1].attributes['aria-current'], 'page');
});
