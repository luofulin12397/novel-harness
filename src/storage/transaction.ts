import fs from 'node:fs/promises';
import { atomicWriteFile } from './atomic-fs.js';

interface FileBackup {
  existed: boolean;
  bytes?: Buffer;
}

export class CommitTransaction {
  private readonly backups = new Map<string, FileBackup>();

  async snapshot(absPath: string, knownBytes?: Buffer): Promise<void> {
    if (this.backups.has(absPath)) return;
    try {
      const bytes = knownBytes ?? (await fs.readFile(absPath));
      this.backups.set(absPath, { existed: true, bytes });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.backups.set(absPath, { existed: false });
        return;
      }
      throw err;
    }
  }

  async rollback(): Promise<void> {
    const entries = Array.from(this.backups.entries()).reverse();
    for (const [absPath, backup] of entries) {
      try {
        if (backup.existed && backup.bytes !== undefined) {
          await atomicWriteFile(absPath, backup.bytes);
        } else {
          await fs.unlink(absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err;
          });
        }
      } catch {
        // Best-effort restore for remaining files so one failure does not abort rollback.
      }
    }
  }
}
