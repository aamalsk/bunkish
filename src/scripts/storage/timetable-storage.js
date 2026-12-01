import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateTimetable, clone } from '../timetable/model.js';

const NativeStorage = registerPlugin('TimetableStorage');
const SAVED_KEY = 'bunkish.timetable.saved.v1';
const DRAFT_KEY = 'bunkish.timetable.draft.v1';

export function createTimetableStorage({
  platform = Capacitor.getPlatform(), plugin = NativeStorage, local = globalThis.localStorage,
} = {}) {
  const native = platform === 'android';
  function parseSaved(json) {
    return json ? validateTimetable(JSON.parse(json)) : null;
  }
  return {
    native,
    async read() {
      if (!native) return { connected: true, data: parseSaved(local.getItem(SAVED_KEY)) };
      const result = await plugin.read();
      return { ...result, data: parseSaved(result.json) };
    },
    async connect() {
      if (!native) return { connected: true, data: parseSaved(local.getItem(SAVED_KEY)) };
      const result = await plugin.requestDirectory();
      return { ...result, data: parseSaved(result.json) };
    },
    async save(data) {
      validateTimetable(data);
      const json = JSON.stringify(data, null, 2);
      if (native) await plugin.write({ json });
      else local.setItem(SAVED_KEY, json);
    },
    readDraft() {
      const json = local.getItem(DRAFT_KEY);
      if (!json) return null;
      const draft = JSON.parse(json);
      validateTimetable(draft.data, { requireClasses: false });
      return draft;
    },
    writeDraft(draft) {
      local.setItem(DRAFT_KEY, JSON.stringify(clone(draft)));
    },
    clearDraft() {
      local.removeItem(DRAFT_KEY);
    },
  };
}
