import { cloneAttendance, validateAttendance } from '../attendance/model.js';

const SAVED_KEY = 'bunkish.attendance.v1';

/**
 * Encapsulates attendance persistence behind an async interface so storage can
 * migrate from browser localStorage to native Android SAF without changing callers.
 */
export function createAttendanceStorage({ local = globalThis.localStorage } = {}) {
  function parseSaved(json) {
    return json ? validateAttendance(JSON.parse(json)) : null;
  }

  return {
    native: false,
    async read() {
      return {
        connected: true,
        data: parseSaved(local.getItem(SAVED_KEY)),
      };
    },
    async save(data) {
      const validated = validateAttendance(cloneAttendance(data));
      local.setItem(SAVED_KEY, JSON.stringify(validated, null, 2));
      return validated;
    },
    async clear() {
      local.removeItem(SAVED_KEY);
    },
  };
}
