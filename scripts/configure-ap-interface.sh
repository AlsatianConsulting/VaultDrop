#!/usr/bin/env bash
set -euo pipefail

WIFI_IFACE="${VAULTDROP_WIFI_IFACE:-wlan0}"
AP_ADDRESS="${VAULTDROP_AP_ADDRESS:-192.168.5.1/24}"
POWER_DBM="${1:-}"

if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock wifi || true
fi

if command -v nmcli >/dev/null 2>&1; then
  nmcli device set "${WIFI_IFACE}" managed no || true
fi

ip link set "${WIFI_IFACE}" down
ip addr flush dev "${WIFI_IFACE}"
ip link set "${WIFI_IFACE}" up
ip addr add "${AP_ADDRESS}" dev "${WIFI_IFACE}"

if [[ -n "${POWER_DBM}" ]] && command -v iw >/dev/null 2>&1; then
  # iw expects mBm, not dBm.
  iw dev "${WIFI_IFACE}" set txpower fixed "$(( POWER_DBM * 100 ))" || true
fi
