import { parsePortableFiles } from './portable-storage.js';

const FORMAT = 'bunkish-snapshot-v2';
const GENERATION = /^generations\/(\d{16}-[a-f0-9-]{36})\/(snapshot|commit)\.json$/;

export async function digest(text) {
  if (!globalThis.crypto?.subtle) throw new Error('Secure SHA-256 is unavailable. Backup integrity cannot be verified.');
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Read old portable backups without retaining their automatic write/sync machinery.
// A damaged generation rejects the entire import, even if an older copy is readable.
export async function readSnapshots(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('The backup could not be read.');
  const generations = new Set();
  for (const path of Object.keys(files).filter(path => path.startsWith('generations/'))) {
    const match = path.match(GENERATION);
    if (!match) throw new Error('The backup contains an invalid snapshot path.');
    generations.add(match[1]);
  }
  let latest = null;
  for (const generation of [...generations].sort()) {
    try {
      const commit = JSON.parse(files[`generations/${generation}/commit.json`]);
      const raw = files[`generations/${generation}/snapshot.json`];
      if (commit.format !== FORMAT || commit.generation !== generation || typeof raw !== 'string'
        || commit.sha256 !== await digest(raw)) throw new Error('Snapshot checksum does not match.');
      const snapshot = JSON.parse(raw);
      if (snapshot.format !== FORMAT || snapshot.generation !== generation) throw new Error('Invalid snapshot metadata.');
      latest = { files: snapshot.files, data: parsePortableFiles(snapshot.files) };
    } catch (error) { throw new Error(`The backup contains a damaged or incomplete snapshot. ${error.message}`); }
  }
  // Validate a legacy manifest too, when it coexists with newer snapshots.
  if (files['manifest.json'] !== undefined) {
    const legacy = Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('generations/')));
    const data = parsePortableFiles(legacy);
    latest ??= { files: legacy, data };
  } else if (Object.keys(files).some(path => !path.startsWith('generations/'))) {
    throw new Error('The selected backup contains an invalid structure.');
  }
  if (!latest) throw new Error('No complete Bunkish backup was found.');
  return latest;
}
