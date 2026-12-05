import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateTimetable, clone } from '../timetable/model.js';
import { SAVED_KEY, DRAFT_KEY, validateDraft } from './validation.js';

const NativeStorage = registerPlugin('TimetableStorage');

// The old native bridge is an import source only, never a second write target.
export function createLegacyTimetableReader({ semesterId, plugin = NativeStorage }) {
  async function access(select) {
    if (semesterId !== null) {
      try {
        if ((await plugin.capabilities()).semesters !== true) throw new Error();
      } catch { throw new Error('Rebuild and install the updated Android app to migrate multiple semesters safely.'); }
    }
    const result = await (select ? plugin.requestDirectory({ semesterId }) : plugin.read({ semesterId }));
    let invalid;
    for (const [key, recovered] of [['json', false], ['backupJson', true], ['pendingJson', true]]) {
      if (!result[key]) continue;
      try { return { ...result, recovered, data: validateTimetable(JSON.parse(result[key])) }; }
      catch (error) { invalid = error; }
    }
    if (invalid) throw invalid;
    return { ...result, data: null };
  }
  return { read: () => access(false), connect: () => access(true) };
}

export function createTimetableStorage({ local = globalThis.localStorage,
  migration = null, platform = Capacitor.getPlatform(), plugin, semesterId = null } = {}) {
  // Standalone legacy imports also use one record as their commit point.
  const recordKey = 'bunkish.timetable.local.v2';
  const legacy = platform === 'android' && !migration ? createLegacyTimetableReader({ plugin, semesterId }) : null;
  function saved() {
    if (legacy) {
      const raw = local.getItem(recordKey);
      if (!raw) return null;
      const record = JSON.parse(raw);
      if (record.schemaVersion !== 2) throw new Error('Unsupported local timetable record.');
      return record.data === null ? null : validateTimetable(record.data);
    }
    const json = local.getItem(SAVED_KEY);
    return json ? validateTimetable(JSON.parse(json)) : null;
  }
  function commit(data) {
    if (legacy) local.setItem(recordKey, JSON.stringify({ schemaVersion: 2, data }));
    else if (local.saveTimetable) local.saveTimetable(JSON.stringify(data, null, 2));
    else local.setItem(SAVED_KEY, JSON.stringify(data, null, 2));
  }
  async function prepare(select = false) {
    if (migration) return migration.run(select);
    if (!legacy || local.getItem(recordKey) !== null) return { connected: true };
    const result = await (select ? legacy.connect() : legacy.read());
    if (!result.connected && (result.needsAccess !== false || select)) return { ...result, connected: false };
    const old = local.getItem(SAVED_KEY);
    const data = result.data ?? (old ? validateTimetable(JSON.parse(old)) : null);
    commit(data);
    return { connected: true, recovered: result.recovered };
  }
  async function read(select = false) {
    const result = await prepare(select);
    return { ...result, data: result.connected ? saved() : null };
  }
  return {
    get native() { return migration ? migration.pending() : Boolean(legacy && local.getItem(recordKey) === null); },
    read: () => read(),
    connect: () => read(true),
    async save(data) {
      validateTimetable(data);
      const result = await prepare();
      if (!result.connected) throw new Error('Reconnect the old timetable folder to finish migration before saving.');
      commit(data);
    },
    async clear() {
      const result = await prepare();
      if (!result.connected) throw new Error('Reconnect the old timetable folder before clearing it.');
      if (legacy) commit(null);
      else local.removeItem(SAVED_KEY);
    },
    readDraft() {
      const json = local.getItem(DRAFT_KEY);
      return json ? validateDraft(JSON.parse(json)) : null;
    },
    writeDraft(draft) {
      validateDraft(draft);
      local.setItem(DRAFT_KEY, JSON.stringify(clone(draft)));
    },
    clearDraft() { local.removeItem(DRAFT_KEY); },
  };
}
