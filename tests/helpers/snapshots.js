import { randomUUID } from 'node:crypto';
import { digest } from '../../src/scripts/storage/portable-snapshots.js';

// Fixtures for backups written by the previous portable-folder implementation.
export async function createSnapshot(files, previousGeneration = '') {
  const sequence = Math.max(Date.now(), Number(previousGeneration.slice(0, 16) || 0) + 1);
  const generation = `${String(sequence).padStart(16, '0')}-${randomUUID()}`;
  const format = 'bunkish-snapshot-v2';
  const snapshot = JSON.stringify({ format, generation, files });
  return { generation, files: {
    [`generations/${generation}/snapshot.json`]: snapshot,
    [`generations/${generation}/commit.json`]: JSON.stringify({ format, generation, sha256: await digest(snapshot) }),
  } };
}
