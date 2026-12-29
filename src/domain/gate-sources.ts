import path from 'node:path';
import type { GateRecord } from '../schemas/index.js';
import { pathExists, resolveWithinBookRoot, sha256File } from '../storage/index.js';

/**
 * Returns true if any tracked source file on a GateRecord is missing or has a SHA-256 hash mismatch.
 */
export async function isGateRecordDrifted(
  bookRootInput: string,
  record: GateRecord,
  snapshot?: { file: string; contentHash: string },
): Promise<boolean> {
  const bookRoot = path.resolve(bookRootInput);
  for (const [relFile, expectedHash] of Object.entries(record.sourceHashes)) {
    const absFile = resolveWithinBookRoot(bookRoot, relFile);
    if (!(await pathExists(absFile))) {
      return true;
    }
    const actualHash = snapshot?.file === relFile ? snapshot.contentHash : await sha256File(absFile);
    if (actualHash !== expectedHash) {
      return true;
    }
  }
  return false;
}
