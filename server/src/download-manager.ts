import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Express } from 'express';
import { z } from 'zod';
import { readConfig } from './config.js';
import { verifyPassword } from './password.js';
import { secureDeleteContainer } from './upload-manager.js';

interface DownloadSession {
  token: string;
  expiresAt: number;
}

const TOKEN_TTL_MS = 30 * 60 * 1000;
const sessions = new Map<string, DownloadSession>();

function issueToken() {
  const token = randomBytes(24).toString('hex');
  sessions.set(token, {
    token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return token;
}

function readToken(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function requireToken(token: string | undefined) {
  if (!token) {
    throw new Error('Download token is required.');
  }

  const session = sessions.get(token);

  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    throw new Error('Download session expired.');
  }

  session.expiresAt = Date.now() + TOKEN_TTL_MS;
}

async function listContainers() {
  const config = await readConfig();
  const entries = await readdir(config.storage.containersDir, { withFileTypes: true }).catch(() => []);

  return Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.hc'))
      .map(async (entry) => {
        const containerPath = path.join(config.storage.containersDir, entry.name);
        const metadataRaw = await readFile(`${containerPath}.json`, 'utf8').catch(() => '{}');
        const metadata = JSON.parse(metadataRaw) as { passwordHint?: string; createdAt?: string; sizeBytes?: number };

        return {
          name: entry.name,
          sizeBytes: metadata.sizeBytes ?? null,
          createdAt: metadata.createdAt ?? '',
          passwordHint: metadata.passwordHint ?? '',
        };
      }),
  );
}

export function registerDownloadRoutes(app: Express) {
  app.post('/api/download/auth', async (request, response) => {
    const body = z.object({ password: z.string().min(1) }).safeParse(request.body);

    if (!body.success) {
      response.status(400).json({ ok: false, issues: body.error.issues });
      return;
    }

    const config = await readConfig();
    if (!verifyPassword(body.data.password, config.users.downloadPassword)) {
      response.status(401).json({ ok: false, message: 'Invalid download password.' });
      return;
    }

    response.json({
      ok: true,
      token: issueToken(),
      expiresInSeconds: TOKEN_TTL_MS / 1000,
    });
  });

  app.get('/api/download/containers', async (request, response) => {
    try {
      requireToken(readToken(request.header('x-download-token')));
      const containers = await listContainers();

      response.json({
        ok: true,
        containers: containers.map(({ passwordHint, ...container }) => container),
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.get('/api/download/containers/:name', async (request, response) => {
    try {
      requireToken(readToken(request.header('x-download-token')));
      const targetName = path.basename(readToken(request.params.name) ?? '');
      const container = (await listContainers()).find((item) => item.name === targetName);

      if (!container) {
        response.status(404).json({ ok: false, message: 'Container not found.' });
        return;
      }

      response.json({
        ok: true,
        container,
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.get('/api/download/containers/:name/file', async (request, response) => {
    try {
      requireToken(readToken(request.header('x-download-token')));
      const targetName = path.basename(readToken(request.params.name) ?? '');
      const config = await readConfig();
      const containerPath = path.join(config.storage.containersDir, targetName);
      await access(containerPath).catch(() => {
        throw new Error('Container not found.');
      });

      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${targetName.replace(/[\\"/]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(targetName)}`,
      );
      response.setHeader('Content-Type', 'application/octet-stream');
      createReadStream(containerPath)
        .on('error', () => {
          if (!response.headersSent) {
            response.status(500).json({ ok: false, message: 'Failed to stream container.' });
          } else {
            response.end();
          }
        })
        .pipe(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unauthorized.';
      response.status(message === 'Container not found.' ? 404 : 401).json({
        ok: false,
        message,
      });
    }
  });

  app.delete('/api/download/containers', async (request, response) => {
    const body = z.object({ names: z.array(z.string()).min(1) }).safeParse(request.body);

    if (!body.success) {
      response.status(400).json({ ok: false, issues: body.error.issues });
      return;
    }

    try {
      requireToken(readToken(request.header('x-download-token')));
      const config = await readConfig();
      const deleted: string[] = [];

      for (const name of body.data.names) {
        const containerName = path.basename(name);
        await secureDeleteContainer(path.join(config.storage.containersDir, containerName));
        deleted.push(containerName);
      }

      response.json({ ok: true, deleted });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });
}
