export type MacMode = 'disabled' | 'whitelist' | 'blacklist';

export interface ApOptions {
  ssid: string;
  encryption: 'wpa2-psk' | 'open';
  passphrase: string;
  channel: number;
  powerDbm: number;
  macMode: MacMode;
  macList: string[];
  bssidMode: 'hardware' | 'specific' | 'random-per-boot';
  specificBssid: string;
}

export interface StorageOptions {
  containersDir: string;
}

export interface UserOptions {
  downloadPassword: string;
  adminPassword: string;
}

export interface AppConfig {
  ap: ApOptions;
  storage: StorageOptions;
  users: UserOptions;
}

export interface RuntimeStatus {
  freeBytes: number;
  totalBytes: number;
  containerCount: number;
  activeUploadSessions: number;
}
