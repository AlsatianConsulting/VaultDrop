#!/usr/bin/env bash
set -euo pipefail

CERT_DIR="/etc/vaultdrop/tls"
CERT_PATH="${CERT_DIR}/server.crt"
KEY_PATH="${CERT_DIR}/server.key"
OPENSSL_CONFIG="$(mktemp /tmp/vaultdrop-cert-XXXXXX.cnf)"
AP_IP="${VAULTDROP_CERT_AP_IP:-192.168.5.1}"
EXTRA_IPS="${VAULTDROP_CERT_EXTRA_IPS:-127.0.0.1}"
EXTRA_DNS="${VAULTDROP_CERT_EXTRA_DNS:-localhost}"
RENEW_CERT="${VAULTDROP_CERT_RENEW:-0}"

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=()
else
  SUDO=(sudo)
fi

"${SUDO[@]}" mkdir -p "${CERT_DIR}"

cat > "${OPENSSL_CONFIG}" <<EOF
[req]
default_bits = 4096
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3_req

[dn]
CN = vaultdrop.local

[v3_req]
subjectAltName = @alt_names

[alt_names]
DNS.1 = vaultdrop.local
EOF

dns_index=2
for dns_name in ${EXTRA_DNS}; do
  cat >> "${OPENSSL_CONFIG}" <<EOF
DNS.${dns_index} = ${dns_name}
EOF
  dns_index=$((dns_index + 1))
done

ip_index=1
for ip_value in "${AP_IP}" ${EXTRA_IPS}; do
  cat >> "${OPENSSL_CONFIG}" <<EOF
IP.${ip_index} = ${ip_value}
EOF
  ip_index=$((ip_index + 1))
done

trap 'rm -f "${OPENSSL_CONFIG}"' EXIT

if [[ "${RENEW_CERT}" == "1" || ! -f "${CERT_PATH}" || ! -f "${KEY_PATH}" ]]; then
  "${SUDO[@]}" openssl req -x509 -nodes -newkey rsa:4096 \
    -keyout "${KEY_PATH}" \
    -out "${CERT_PATH}" \
    -days 3650 \
    -config "${OPENSSL_CONFIG}" \
    -extensions v3_req
fi
