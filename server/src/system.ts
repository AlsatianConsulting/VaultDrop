import { readdir, statfs } from 'node:fs/promises';
import { readConfig } from './config.js';
import { getActiveUploadSessionCount } from './upload-manager.js';
import { RuntimeStatus } from './types.js';

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  const config = await readConfig();
  const filesystem = await statfs(config.storage.containersDir);
  const entries = await readdir(config.storage.containersDir, { withFileTypes: true }).catch(() => []);

  return {
    freeBytes: filesystem.bavail * filesystem.bsize,
    totalBytes: filesystem.blocks * filesystem.bsize,
    containerCount: entries.filter((entry) => entry.isFile() && entry.name.endsWith('.hc')).length,
    activeUploadSessions: getActiveUploadSessionCount(),
  };
}
