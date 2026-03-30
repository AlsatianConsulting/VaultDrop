#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=()
else
  SUDO=(sudo)
fi

"${SCRIPT_DIR}/install-runtime-deps.sh"

"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop.service" /etc/systemd/system/vaultdrop.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-apply.service" /etc/systemd/system/vaultdrop-apply.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-ap.service" /etc/systemd/system/vaultdrop-ap.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-hostapd.service" /etc/systemd/system/vaultdrop-hostapd.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/systemd/vaultdrop-dnsmasq.service" /etc/systemd/system/vaultdrop-dnsmasq.service
"${SUDO[@]}" install -m 0644 "${APP_ROOT}/deploy/networkmanager/10-vaultdrop-unmanaged.conf" /etc/NetworkManager/conf.d/10-vaultdrop-unmanaged.conf

"${SUDO[@]}" systemctl daemon-reload
"${SUDO[@]}" systemctl enable vaultdrop.service

"${SCRIPT_DIR}/apply-system-config.sh"
