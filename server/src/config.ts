import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AppConfig } from './types.js';
import { hashPassword, isPasswordHash, verifyPassword } from './password.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export const APP_ROOT = path.resolve(process.env.VAULTDROP_APP_ROOT ?? path.join(MODULE_DIR, '..', '..'));
export const DATA_DIR = path.resolve(process.env.VAULTDROP_DATA_DIR ?? path.join(APP_ROOT, 'data'));
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const DEFAULT_CONTAINERS_DIR = path.join(DATA_DIR, 'containers');
export const DEFAULT_SSID = 'VaultDrop';
export const DEFAULT_WIFI_PASSPHRASE = 'changeme12345';
export const DEFAULT_DOWNLOAD_PASSWORD = 'download';
export const DEFAULT_ADMIN_PASSWORD = 'admin';

export const defaultConfig: AppConfig = {
  ap: {
    ssid: DEFAULT_SSID,
    encryption: 'wpa2-psk',
    passphrase: DEFAULT_WIFI_PASSPHRASE,
    channel: 6,
    powerDbm: 20,
    macMode: 'disabled',
    macList: [],
    bssidMode: 'hardware',
    specificBssid: '',
  },
  storage: {
    containersDir: DEFAULT_CONTAINERS_DIR,
  },
  users: {
    downloadPassword: DEFAULT_DOWNLOAD_PASSWORD,
    adminPassword: DEFAULT_ADMIN_PASSWORD,
  },
};

export function isInitialSetupRequired(config: AppConfig) {
  const usesDefaultAdminPassword = verifyPassword(DEFAULT_ADMIN_PASSWORD, config.users.adminPassword);
  const usesDefaultSsid = config.ap.ssid.trim() === DEFAULT_SSID;
  const usesDefaultWifiPassword =
    config.ap.encryption === 'wpa2-psk' && config.ap.passphrase === DEFAULT_WIFI_PASSPHRASE;

  return usesDefaultAdminPassword || usesDefaultSsid || usesDefaultWifiPassword;
}

export async function ensureDataDirs() {
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(DEFAULT_CONTAINERS_DIR, { recursive: true });
}

export async function readConfig(): Promise<AppConfig> {
  await ensureDataDirs();

  try {
    const raw = await readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw) as AppConfig;
    const config = {
      ...defaultConfig,
      ...parsed,
      ap: { ...defaultConfig.ap, ...parsed.ap },
      storage: { ...defaultConfig.storage, ...parsed.storage },
      users: { ...defaultConfig.users, ...parsed.users },
    };
    let mutated = false;

    if (!isPasswordHash(config.users.downloadPassword)) {
      config.users.downloadPassword = hashPassword(config.users.downloadPassword);
      mutated = true;
    }

    if (!isPasswordHash(config.users.adminPassword)) {
      config.users.adminPassword = hashPassword(config.users.adminPassword);
      mutated = true;
    }

    if (mutated) {
      await writeConfig(config);
    }

    return config;
  } catch {
    const initialConfig = {
      ...defaultConfig,
      users: {
        downloadPassword: hashPassword(defaultConfig.users.downloadPassword),
        adminPassword: hashPassword(defaultConfig.users.adminPassword),
      },
    };
    await writeConfig(initialConfig);
    return initialConfig;
  }
}

export async function writeConfig(nextConfig: AppConfig) {
  await ensureDataDirs();
  await writeFile(CONFIG_PATH, JSON.stringify(nextConfig, null, 2));
}
