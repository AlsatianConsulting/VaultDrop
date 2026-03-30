#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="$(
  node --input-type=module -e "import { readFileSync } from 'node:fs'; const pkg = JSON.parse(readFileSync('${APP_ROOT}/package.json', 'utf8')); process.stdout.write(pkg.version);"
)"
ARCH="${1:-$(dpkg --print-architecture)}"
PACKAGE_PATH="${APP_ROOT}/dist/deb/vaultdrop_${VERSION}_${ARCH}.deb"
EXTRACT_DIR="$(mktemp -d /tmp/vaultdrop-pkg-XXXXXX)"

cleanup() {
  rm -rf "${EXTRACT_DIR}"
}
trap cleanup EXIT

if [[ ! -f "${PACKAGE_PATH}" ]]; then
  echo "Package not found at ${PACKAGE_PATH}. Run npm run build:deb first."
  exit 1
fi

dpkg-deb -I "${PACKAGE_PATH}" >/dev/null
dpkg-deb -x "${PACKAGE_PATH}" "${EXTRACT_DIR}"

test -f "${EXTRACT_DIR}/opt/vaultdrop/server/dist/index.js"
test -f "${EXTRACT_DIR}/opt/vaultdrop/client/dist/index.html"
test -f "${EXTRACT_DIR}/opt/vaultdrop/scripts/apply-system-config.sh"
test -f "${EXTRACT_DIR}/usr/share/vaultdrop/default-config.json"

echo "Package validation passed for ${PACKAGE_PATH}"
