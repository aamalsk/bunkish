import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateTimetable, clone } from '../timetable/model.js';

const NativeStorage = registerPlugin('TimetableStorage');
const SAVED_KEY = 'bunkish.timetable.saved.v1';
const PORTABLE_KEY = 'bunkish.timetable.portable.v1';
const DRAFT_KEY = 'bunkish.timetable.draft.v1';

export function createTimetableStorage({
  semesterId = null, platform = Capacitor.getPlatform(), plugin = NativeStorage, local = globalThis.localStorage,
} = {}) {
  const native = platform === 'android';
  let semesterSupport = false;
  async function ensureSemesterSupport() {
    if (!native || semesterId === null || semesterSupport) return;
    try {
      const capabilities = await plugin.capabilities();
      if (capabilities.semesters !== true) throw new Error('Unsupported native bridge');
      semesterSupport = true;
    } catch {
      throw new Error('Rebuild and install the updated Android app to use multiple semesters safely.');
    }
  }
  function parseSaved(json) {
    return json ? validateTimetable(JSON.parse(json)) : null;
  }
  return {
    native,
    async read() {
      await ensureSemesterSupport();
      if (!native) return { connected: true, data: parseSaved(local.getItem(SAVED_KEY)) };
      const result = await plugin.read({ semesterId });
      return { ...result, data: parseSaved(result.json) };
    },
    async connect() {
      await ensureSemesterSupport();
      if (!native) return { connected: true, data: parseSaved(local.getItem(SAVED_KEY)) };
      const result = await plugin.requestDirectory({ semesterId });
      return { ...result, data: parseSaved(result.json) };
    },
    async save(data) {
      await ensureSemesterSupport();
      validateTimetable(data);
      const json = JSON.stringify(data, null, 2);
      if (native) await plugin.write({ json, semesterId });
      if (!native) local.setItem(SAVED_KEY, json);
    },
    async clear() {
      await ensureSemesterSupport();
      if (native) await plugin.remove({ semesterId });
      local.removeItem(SAVED_KEY);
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
