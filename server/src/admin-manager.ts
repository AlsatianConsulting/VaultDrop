import { randomBytes } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Express } from 'express';
import { z } from 'zod';
import {
  APP_ROOT,
  DATA_DIR,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_SSID,
  DEFAULT_WIFI_PASSPHRASE,
  isInitialSetupRequired,
  readConfig,
  writeConfig,
} from './config.js';
import type { AppConfig } from './types.js';
import { hashPassword, verifyPassword } from './password.js';
import { secureDeleteContainer } from './upload-manager.js';
import { runCommand } from './command.js';

interface AdminSession {
  token: string;
  expiresAt: number;
}

const TOKEN_TTL_MS = 60 * 60 * 1000;
const sessions = new Map<string, AdminSession>();

const MAC_REGEX = /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/;
const NO_CONTROL_CHARS = /^[^\n\r\x00]*$/;

const configSchema = z.object({
  ap: z.object({
    ssid: z.string().min(1).max(32).regex(NO_CONTROL_CHARS, 'SSID must not contain control characters'),
    encryption: z.enum(['wpa2-psk', 'open']),
    passphrase: z.string().max(63).regex(NO_CONTROL_CHARS, 'Passphrase must not contain control characters'),
    channel: z.number().int().min(1).max(165),
    powerDbm: z.number().int().min(1).max(30),
    macMode: z.enum(['disabled', 'whitelist', 'blacklist']),
    macList: z.array(z.string().regex(MAC_REGEX, 'Invalid MAC address format')),
    bssidMode: z.enum(['hardware', 'specific', 'random-per-boot']),
    specificBssid: z.union([z.literal(''), z.string().regex(MAC_REGEX, 'Invalid BSSID format')]),
  }),
  storage: z.object({
    containersDir: z.string().min(1),
  }),
  users: z.object({
    downloadPassword: z.string(),
    adminPassword: z.string(),
  }),
});

function readToken(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function issueToken() {
  const token = randomBytes(24).toString('hex');
  sessions.set(token, {
    token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return token;
}

function requireAdminToken(token: string | undefined) {
  if (!token) {
    throw new Error('Admin token is required.');
  }

  const session = sessions.get(token);

  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    throw new Error('Admin session expired.');
  }

  session.expiresAt = Date.now() + TOKEN_TTL_MS;
}

function randomLocallyAdministeredMac() {
  const bytes = randomBytes(6);
  bytes[0] = (bytes[0] | 0x02) & 0xfe;
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join(':');
}

function missingInitialSetupChangeMessage() {
  return 'Initial setup required: change admin password, SSID, and Wi-Fi password before continuing.';
}

async function listStorageFiles(containersDir: string) {
  const entries = await readdir(containersDir, { withFileTypes: true }).catch(() => []);
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const filePath = path.join(containersDir, entry.name);
        const fileStat = await stat(filePath);
        const metadataRaw = entry.name.endsWith('.hc')
          ? await readFile(`${filePath}.json`, 'utf8').catch(() => '{}')
          : '{}';

        return {
          name: entry.name,
          sizeBytes: fileStat.size,
          modifiedAt: fileStat.mtime.toISOString(),
          passwordHint: JSON.parse(metadataRaw).passwordHint ?? '',
        };
      }),
  );
}

export function registerAdminRoutes(app: Express) {
  app.post('/api/admin/auth', async (request, response) => {
    const body = z.object({ password: z.string().min(1) }).safeParse(request.body);

    if (!body.success) {
      response.status(400).json({ ok: false, issues: body.error.issues });
      return;
    }

    const config = await readConfig();
    if (!verifyPassword(body.data.password, config.users.adminPassword)) {
      response.status(401).json({ ok: false, message: 'Invalid admin password.' });
      return;
    }

    response.json({
      ok: true,
      token: issueToken(),
      expiresInSeconds: TOKEN_TTL_MS / 1000,
      onboardingRequired: isInitialSetupRequired(config),
    });
  });

  app.get('/api/admin/config', async (request, response) => {
    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const config = await readConfig();
      response.json({
        ok: true,
        config: {
          ...config,
          users: {
            downloadPassword: '',
            adminPassword: '',
          },
        },
        onboardingRequired: isInitialSetupRequired(config),
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.put('/api/admin/config', async (request, response) => {
    const body = configSchema.safeParse(request.body);

    if (!body.success) {
      response.status(400).json({ ok: false, issues: body.error.issues });
      return;
    }

    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const existingConfig = await readConfig();
      const onboardingRequired = isInitialSetupRequired(existingConfig);

      if (onboardingRequired) {
        const nextAdminPassword = body.data.users.adminPassword.trim();
        const nextSsid = body.data.ap.ssid.trim();
        const nextWifiPassword = body.data.ap.passphrase.trim();
        const adminPasswordChanged =
          nextAdminPassword.length > 0 && nextAdminPassword !== DEFAULT_ADMIN_PASSWORD;
        const ssidChanged = nextSsid !== DEFAULT_SSID;
        const wifiPasswordChanged =
          body.data.ap.encryption === 'wpa2-psk' &&
          nextWifiPassword.length > 0 &&
          nextWifiPassword !== DEFAULT_WIFI_PASSPHRASE;

        if (!adminPasswordChanged || !ssidChanged || !wifiPasswordChanged) {
          response.status(400).json({
            ok: false,
            message: missingInitialSetupChangeMessage(),
          });
          return;
        }
      }

      const nextConfig: AppConfig = {
        ...(body.data as AppConfig),
        users: {
          downloadPassword: body.data.users.downloadPassword
            ? hashPassword(body.data.users.downloadPassword)
            : existingConfig.users.downloadPassword,
          adminPassword: body.data.users.adminPassword
            ? hashPassword(body.data.users.adminPassword)
            : existingConfig.users.adminPassword,
        },
      };
      await writeConfig(nextConfig);
      response.json({
        ok: true,
        config: {
          ...nextConfig,
          users: {
            downloadPassword: '',
            adminPassword: '',
          },
        },
        onboardingRequired: isInitialSetupRequired(nextConfig),
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.post('/api/admin/bssid/randomize', async (request, response) => {
    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const config = await readConfig();
      config.ap.specificBssid = randomLocallyAdministeredMac();
      config.ap.bssidMode = 'specific';
      await writeConfig(config);

      response.json({
        ok: true,
        bssid: config.ap.specificBssid,
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.post('/api/admin/apply', async (request, response) => {
    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const unitName = `vaultdrop-apply-${Date.now()}`;
      await runCommand('sudo', [
        'systemd-run',
        '--unit',
        unitName,
        '--property',
        'Type=oneshot',
        '--collect',
        'env',
        `VAULTDROP_APP_ROOT=${APP_ROOT}`,
        `VAULTDROP_DATA_DIR=${DATA_DIR}`,
        path.join(APP_ROOT, 'scripts', 'apply-system-config.sh'),
      ]);
      response.json({ ok: true, unit: unitName });
    } catch (error) {
      response.status(500).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Failed to apply system configuration.',
      });
    }
  });

  app.get('/api/admin/files', async (request, response) => {
    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const config = await readConfig();
      response.json({
        ok: true,
        files: await listStorageFiles(config.storage.containersDir),
      });
    } catch (error) {
      response.status(401).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Unauthorized.',
      });
    }
  });

  app.delete('/api/admin/files', async (request, response) => {
    const body = z.object({ names: z.array(z.string()).min(1) }).safeParse(request.body);

    if (!body.success) {
      response.status(400).json({ ok: false, issues: body.error.issues });
      return;
    }

    try {
      requireAdminToken(readToken(request.header('x-admin-token')));
      const config = await readConfig();
      const deleted: string[] = [];

      for (const name of body.data.names) {
        const safeName = path.basename(name);
        await secureDeleteContainer(path.join(config.storage.containersDir, safeName));
        deleted.push(safeName);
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
