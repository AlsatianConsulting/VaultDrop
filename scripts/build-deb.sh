#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ARCH="${1:-$(dpkg --print-architecture)}"
VERSION="$(
  node --input-type=module -e "import { readFileSync } from 'node:fs'; const pkg = JSON.parse(readFileSync('${APP_ROOT}/package.json', 'utf8')); process.stdout.write(pkg.version);"
)"
PACKAGE_NAME="vaultdrop"
BUILD_ROOT="${APP_ROOT}/dist/deb"
STAGE_DIR="$(mktemp -d /tmp/${PACKAGE_NAME}-deb-XXXXXX)"
APP_STAGE="${STAGE_DIR}/opt/vaultdrop"
SHARE_STAGE="${STAGE_DIR}/usr/share/vaultdrop"
DEBIAN_STAGE="${STAGE_DIR}/DEBIAN"
OUTPUT_DEB="${BUILD_ROOT}/${PACKAGE_NAME}_${VERSION}_${ARCH}.deb"

rm -rf "${BUILD_ROOT}"
mkdir -p "${BUILD_ROOT}"
mkdir -p "${APP_STAGE}/client" "${APP_STAGE}/server" "${APP_STAGE}/scripts" "${APP_STAGE}/deploy/systemd" "${APP_STAGE}/deploy/networkmanager" "${SHARE_STAGE}" "${DEBIAN_STAGE}"

cd "${APP_ROOT}"
npm run build

cp "${APP_ROOT}/package.json" "${APP_ROOT}/package-lock.json" "${APP_STAGE}/"
npm ci --omit=dev --prefix "${APP_STAGE}"

cp -R "${APP_ROOT}/client/dist" "${APP_STAGE}/client/"
cp -R "${APP_ROOT}/server/dist" "${APP_STAGE}/server/"
cp -R "${APP_ROOT}/scripts/." "${APP_STAGE}/scripts/"
cp -R "${APP_ROOT}/packaging/systemd/." "${APP_STAGE}/deploy/systemd/"
cp -R "${APP_ROOT}/deploy/networkmanager/." "${APP_STAGE}/deploy/networkmanager/"
cp "${APP_ROOT}/README.md" "${APP_STAGE}/README.md"
cp "${APP_ROOT}/packaging/default-config.json" "${SHARE_STAGE}/default-config.json"

chmod 0755 "${APP_STAGE}"/scripts/*.sh

sed \
  -e "s/@VERSION@/${VERSION}/g" \
  -e "s/@ARCH@/${ARCH}/g" \
  "${APP_ROOT}/packaging/deb/control" > "${DEBIAN_STAGE}/control"
cp "${APP_ROOT}/packaging/deb/postinst" "${DEBIAN_STAGE}/postinst"
cp "${APP_ROOT}/packaging/deb/prerm" "${DEBIAN_STAGE}/prerm"
chmod 0755 "${DEBIAN_STAGE}/postinst" "${DEBIAN_STAGE}/prerm"

dpkg-deb --build --root-owner-group "${STAGE_DIR}" "${OUTPUT_DEB}"
rm -rf "${STAGE_DIR}"
echo "${OUTPUT_DEB}"
