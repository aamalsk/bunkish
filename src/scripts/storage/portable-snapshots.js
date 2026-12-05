import { newId } from '../timetable/model.js';
import { parsePortableFiles } from './portable-storage.js';

const FORMAT = 'bunkish-snapshot-v2';
const COMMIT = /^generations\/(\d{16}-[a-f0-9-]{36})\/commit\.json$/;

export async function digest(text) {
  if (!globalThis.crypto?.subtle) throw new Error('Secure SHA-256 is unavailable in this browser. Backups are paused.');
  const bytes = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Each generation is immutable. Only the final, verified commit makes it visible.
export async function createSnapshot(files, previousGeneration = '') {
  parsePortableFiles(files);
  const sequence = Math.max(Date.now(), Number(previousGeneration.slice(0, 16) || 0) + 1);
  const generation = `${String(sequence).padStart(16, '0')}-${newId()}`;
  const snapshot = JSON.stringify({ format: FORMAT, generation, files });
  const commit = JSON.stringify({ format: FORMAT, generation, sha256: await digest(snapshot) });
  return { generation, files: {
    [`generations/${generation}/snapshot.json`]: snapshot,
    [`generations/${generation}/commit.json`]: commit,
  } };
}

export async function readSnapshots(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('The storage folder could not be read.');
  const candidates = Object.keys(files).filter(path => COMMIT.test(path)).sort().reverse();
  if (candidates.length && !globalThis.crypto?.subtle) throw new Error('Secure SHA-256 is unavailable in this browser. Backups are paused.');
  const valid = [];
  const damaged = [];
  for (const path of candidates) {
    try {
      const generation = path.match(COMMIT)[1];
      const commit = JSON.parse(files[path]);
      const raw = files[`generations/${generation}/snapshot.json`];
      if (commit.format !== FORMAT || commit.generation !== generation || typeof raw !== 'string'
        || commit.sha256 !== await digest(raw)) throw new Error('Snapshot verification failed.');
      const snapshot = JSON.parse(raw);
      if (snapshot.format !== FORMAT || snapshot.generation !== generation) throw new Error('Invalid snapshot.');
      const data = parsePortableFiles(snapshot.files);
      valid.push({ generation, files: snapshot.files, data });
    } catch { damaged.push(path); }
  }
  if (valid.length) return { ...valid[0], generations: valid, damaged };
  if (files['manifest.json'] !== undefined) {
    const data = parsePortableFiles(files);
    return { generation: null, files: Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('generations/'))), data, generations: [], damaged };
  }
  // Legacy manifests remain a recovery source during the first generation upgrade.
  // Never hide a broken committed generation by treating the folder as empty.
  if (candidates.length) throw new Error('No valid committed snapshot was found. Existing files were preserved.');
  if (Object.keys(files).some(path => !path.startsWith('generations/'))) throw new Error('The selected folder is not a Bunkish storage folder.');
  return { generation: null, files: null, data: null, generations: [], damaged };
}
