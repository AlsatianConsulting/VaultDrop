#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
if [[ -n "${VAULTDROP_DATA_DIR:-}" ]]; then
  DATA_DIR="${VAULTDROP_DATA_DIR}"
elif [[ "${APP_ROOT}" == "/opt/vaultdrop" && -f "/var/lib/vaultdrop/config.json" ]]; then
  DATA_DIR="/var/lib/vaultdrop"
else
  DATA_DIR="${APP_ROOT}/data"
fi

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=()
else
  SUDO=(sudo)
fi

"${SUDO[@]}" systemctl stop hostapd dnsmasq nginx 2>/dev/null || true
"${SUDO[@]}" systemctl stop vaultdrop-hostapd.service vaultdrop-dnsmasq.service vaultdrop-ap.service 2>/dev/null || true
"${SUDO[@]}" env VAULTDROP_APP_ROOT="${APP_ROOT}" VAULTDROP_DATA_DIR="${DATA_DIR}" node "${SCRIPT_DIR}/render-runtime-config.mjs"
"${SUDO[@]}" ln -sf /etc/nginx/sites-available/vaultdrop.conf /etc/nginx/sites-enabled/vaultdrop.conf
"${SUDO[@]}" rm -f /etc/nginx/sites-enabled/default
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/networkmanager/10-vaultdrop-unmanaged.conf" /etc/NetworkManager/conf.d/10-vaultdrop-unmanaged.conf
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-ap.service" /etc/systemd/system/vaultdrop-ap.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-hostapd.service" /etc/systemd/system/vaultdrop-hostapd.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-dnsmasq.service" /etc/systemd/system/vaultdrop-dnsmasq.service
"${SUDO[@]}" systemctl disable --now hostapd dnsmasq 2>/dev/null || true
"${SUDO[@]}" systemctl unmask hostapd 2>/dev/null || true
"${SUDO[@]}" nmcli device set "${VAULTDROP_WIFI_IFACE:-wlan0}" managed no 2>/dev/null || true
"${SUDO[@]}" systemctl daemon-reload
"${SUDO[@]}" systemctl enable vaultdrop.service vaultdrop-ap.service vaultdrop-dnsmasq.service vaultdrop-hostapd.service nginx
"${SUDO[@]}" systemctl restart nginx vaultdrop-ap.service vaultdrop-dnsmasq.service vaultdrop-hostapd.service

echo "VaultDrop system configuration applied from ${DATA_DIR}/config.json"
