import crypto from 'node:crypto';
import fs from 'node:fs/promises';

export function sha256String(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return sha256String(buf);
}
