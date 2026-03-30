#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=()
else
  SUDO=(sudo)
fi

"${SUDO[@]}" apt-get update
"${SUDO[@]}" apt-get install -y hostapd dnsmasq nginx bleachbit sudo

if ! command -v veracrypt >/dev/null 2>&1; then
  ARCH="$(dpkg --print-architecture)"
  VERSION_CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"

  if [[ "${ARCH}" == "arm64" && "${VERSION_CODENAME}" == "trixie" ]]; then
    DEB_PATH="/tmp/veracrypt-console-1.26.24-Debian-13-arm64.deb"
    wget -O "${DEB_PATH}" https://launchpad.net/veracrypt/trunk/1.26.24/+download/veracrypt-console-1.26.24-Debian-13-arm64.deb
    "${SUDO[@]}" apt-get install -y "${DEB_PATH}"
  else
    echo "VeraCrypt auto-install is only scripted for Debian 13 arm64 right now."
    echo "Install VeraCrypt separately, then rerun uploads that require container creation."
  fi
fi
