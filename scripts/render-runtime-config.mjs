import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(process.env.VAULTDROP_APP_ROOT ?? path.join(SCRIPT_DIR, '..'));
const DATA_DIR = path.resolve(process.env.VAULTDROP_DATA_DIR ?? path.join(APP_ROOT, 'data'));
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const RUNTIME_DIR = '/run/vaultdrop';

const env = {
  wifiInterface: process.env.VAULTDROP_WIFI_IFACE ?? 'wlan0',
  apAddress: process.env.VAULTDROP_AP_ADDRESS ?? '192.168.5.1',
  countryCode: process.env.VAULTDROP_COUNTRY_CODE ?? 'US',
  dhcpRangeStart: process.env.VAULTDROP_DHCP_START ?? '192.168.5.10',
  dhcpRangeEnd: process.env.VAULTDROP_DHCP_END ?? '192.168.5.200',
};

function randomLocallyAdministeredMac() {
  const bytes = randomBytes(6);
  bytes[0] = (bytes[0] | 0x02) & 0xfe;
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join(':');
}

function sanitizeConfigValue(value) {
  // Strip newlines and null bytes to prevent config injection into
  // key=value style config files (hostapd, dnsmasq).
  return String(value).replace(/[\n\r\x00]/g, '');
}

function buildHostapdConfig(config, bssid) {
  const ssid = sanitizeConfigValue(config.ap.ssid);
  const lines = [
    `interface=${env.wifiInterface}`,
    'driver=nl80211',
    `ssid=${ssid}`,
    'hw_mode=g',
    `channel=${config.ap.channel}`,
    `country_code=${env.countryCode}`,
    'ieee80211n=1',
    'wmm_enabled=1',
    'auth_algs=1',
    'ignore_broadcast_ssid=0',
  ];

  if (bssid) {
    lines.push(`bssid=${bssid}`);
  }

  if (config.ap.encryption === 'wpa2-psk') {
    const passphrase = sanitizeConfigValue(config.ap.passphrase);
    lines.push(
      'wpa=2',
      `wpa_passphrase=${passphrase}`,
      'wpa_key_mgmt=WPA-PSK',
      'rsn_pairwise=CCMP',
    );
  }

  if (config.ap.macMode === 'whitelist') {
    lines.push('macaddr_acl=1', 'accept_mac_file=/etc/hostapd/vaultdrop.accept');
  }

  if (config.ap.macMode === 'blacklist') {
    lines.push('macaddr_acl=0', 'deny_mac_file=/etc/hostapd/vaultdrop.deny');
  }

  return `${lines.join('\n')}\n`;
}

function buildDnsmasqConfig() {
  const portalUrl = `http://${env.apAddress}/`;

  return [
    `interface=${env.wifiInterface}`,
    'bind-interfaces',
    `listen-address=${env.apAddress}`,
    `dhcp-range=${env.dhcpRangeStart},${env.dhcpRangeEnd},255.255.255.0,12h`,
    `dhcp-option=3,${env.apAddress}`,
    `dhcp-option=6,${env.apAddress}`,
    `dhcp-option=114,${portalUrl}`,
    `dhcp-option=160,${portalUrl}`,
    `address=/#/${env.apAddress}`,
    'no-resolv',
  ].join('\n');
}

function buildNginxConfig() {
  const portalUrl = `http://${env.apAddress}/`;

  return `
server {
  listen 80 default_server;
  listen [::]:80 default_server;
  server_name _;

  location = /generate_204 { return 302 ${portalUrl}; }
  location = /gen_204 { return 302 ${portalUrl}; }
  location = /hotspot-detect.html { return 302 ${portalUrl}; }
  location = /library/test/success.html { return 302 ${portalUrl}; }
  location = /connecttest.txt { return 302 ${portalUrl}; }
  location = /redirect { return 302 ${portalUrl}; }
  location = /success.txt { return 302 ${portalUrl}; }
  location = /ncsi.txt { return 302 ${portalUrl}; }
  location = /canonical.html { return 302 ${portalUrl}; }
  location = /fwlink { return 302 ${portalUrl}; }
  add_header X-Frame-Options DENY always;
  add_header X-Content-Type-Options nosniff always;
  add_header Referrer-Policy no-referrer always;
  add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'" always;
  client_max_body_size 20g;
  client_body_timeout 900s;
  send_timeout 900s;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto http;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 900s;
    proxy_send_timeout 900s;
  }
}
`.trimStart();
}

async function main() {
  const raw = await readFile(CONFIG_PATH, 'utf8');
  const config = JSON.parse(raw);
  const apAddressCidr = `${env.apAddress}/24`;

  const bssid =
    config.ap.bssidMode === 'random-per-boot'
      ? randomLocallyAdministeredMac()
      : config.ap.bssidMode === 'specific' && config.ap.specificBssid
        ? config.ap.specificBssid
        : null;

  await mkdir('/etc/hostapd', { recursive: true });
  await mkdir('/etc/dnsmasq.d', { recursive: true });
  await mkdir('/etc/nginx/sites-available', { recursive: true });
  await mkdir('/etc/nginx/sites-enabled', { recursive: true });
  await mkdir('/etc/NetworkManager/conf.d', { recursive: true });
  await mkdir(RUNTIME_DIR, { recursive: true });

  await writeFile('/etc/hostapd/hostapd.conf', buildHostapdConfig(config, bssid));
  await writeFile('/etc/dnsmasq.d/vaultdrop.conf', `${buildDnsmasqConfig()}\n`);
  await writeFile('/etc/nginx/sites-available/vaultdrop.conf', `${buildNginxConfig()}\n`);
  await writeFile(path.join(RUNTIME_DIR, 'bssid'), `${bssid ?? ''}\n`);
  await writeFile(path.join(RUNTIME_DIR, 'ap-address'), `${apAddressCidr}\n`);
  await writeFile(path.join(RUNTIME_DIR, 'power-dbm'), `${config.ap.powerDbm}\n`);
  await writeFile(
    '/etc/NetworkManager/conf.d/10-vaultdrop-unmanaged.conf',
    '[keyfile]\nunmanaged-devices=interface-name:wlan0\n',
  );

  const macList = `${config.ap.macList.join('\n')}\n`;
  await writeFile('/etc/hostapd/vaultdrop.accept', macList);
  await writeFile('/etc/hostapd/vaultdrop.deny', macList);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
