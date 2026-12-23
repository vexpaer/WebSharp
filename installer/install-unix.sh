#!/usr/bin/env bash
# WebSharp cross-platform Unix installer (macOS & Linux).
# Installs binaries into a user-private (0700) directory, registers Native
# Messaging Hosts for Chrome, Chromium, Edge, Opera, and Firefox (plus Safari
# enablement on macOS), and configures user-session autostart.
set -euo pipefail

OS="$(uname -s)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BIN_SRC="${WEBSHARP_BIN_DIR:-${REPO_ROOT}/target/release}"

if [[ "${OS}" == "Darwin" ]]; then
  INSTALL_ROOT="${HOME}/Library/Application Support/WebSharp"
  CHROME_NM="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  CHROMIUM_NM="${HOME}/Library/Application Support/Chromium/NativeMessagingHosts"
  EDGE_NM="${HOME}/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
  OPERA_NM="${HOME}/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts"
  FIREFOX_NM="${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
  SAFARI_ENABLED="true"
  SAFARI_JSON_ENTRY=', "Safari"'
elif [[ "${OS}" == "Linux" ]]; then
  INSTALL_ROOT="${XDG_DATA_HOME:-${HOME}/.local/share}/websharp"
  CHROME_NM="${HOME}/.config/google-chrome/NativeMessagingHosts"
  CHROMIUM_NM="${HOME}/.config/chromium/NativeMessagingHosts"
  EDGE_NM="${HOME}/.config/microsoft-edge/NativeMessagingHosts"
  OPERA_NM="${HOME}/.config/opera/NativeMessagingHosts"
  FIREFOX_NM="${HOME}/.mozilla/native-messaging-hosts"
  SAFARI_ENABLED="false"
  SAFARI_JSON_ENTRY=""
else
  echo "Unsupported Unix OS: ${OS}" >&2
  exit 1
fi

# Default deterministic extension IDs from installer/browser-keys.json (override via env if sideloading).
CHROME_ID="${WEBSHARP_CHROME_ID:-eabkhmniagfalhaghnicjfgnccniiiob}"
EDGE_ID="${WEBSHARP_EDGE_ID:-akndfhhbhdnmlmpdpnkppefgkjifliji}"
OPERA_ID="${WEBSHARP_OPERA_ID:-idjoimjbhclinaeeindfkdkljjpbbmco}"
FIREFOX_ADDON_ID="websharp@vexpaer.com"

if [[ -f "${REPO_ROOT}/dist/extension-ids.json" ]] && command -v jq >/dev/null 2>&1; then
  CHROME_ID="${WEBSHARP_CHROME_ID:-$(jq -r '.chrome.extensionId' "${REPO_ROOT}/dist/extension-ids.json")}"
  EDGE_ID="${WEBSHARP_EDGE_ID:-$(jq -r '.edge.extensionId' "${REPO_ROOT}/dist/extension-ids.json")}"
  OPERA_ID="${WEBSHARP_OPERA_ID:-$(jq -r '.opera.extensionId' "${REPO_ROOT}/dist/extension-ids.json")}"
fi

for bin in websharp supervisor websharp-host; do
  if [[ ! -x "${BIN_SRC}/${bin}" ]]; then
    echo "Missing binary: ${BIN_SRC}/${bin} (build with 'cargo build --workspace --release' first)" >&2
    exit 1
  fi
done

umask 077
mkdir -p "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/config" "${INSTALL_ROOT}/state" "${INSTALL_ROOT}/spool"
chmod 700 "${INSTALL_ROOT}" "${INSTALL_ROOT}/state" "${INSTALL_ROOT}/config"

for bin in websharp supervisor websharp-host; do
  install -m 755 "${BIN_SRC}/${bin}" "${INSTALL_ROOT}/bin/${bin}"
done
if [[ -x "${BIN_SRC}/websharp-backend" ]]; then
  install -m 755 "${BIN_SRC}/websharp-backend" "${INSTALL_ROOT}/bin/websharp-backend"
fi

SECRET="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
SOCKET_PATH="${INSTALL_ROOT}/state/supervisor.sock"
HOST_BIN="${INSTALL_ROOT}/bin/websharp-host"

cat > "${INSTALL_ROOT}/config/install.json" <<EOF
{
  "autoStart": true,
  "browsers": ["Chrome", "Edge", "Opera", "Firefox"${SAFARI_JSON_ENTRY}],
  "origins": [
    "chrome-extension://${CHROME_ID}/",
    "chrome-extension://${EDGE_ID}/",
    "chrome-extension://${OPERA_ID}/"
  ],
  "firefox": true,
  "opera": true,
  "safari": ${SAFARI_ENABLED},
  "socket": "${SOCKET_PATH}",
  "secret": "${SECRET}"
}
EOF
chmod 600 "${INSTALL_ROOT}/config/install.json"

CHROMIUM_MANIFEST="${INSTALL_ROOT}/config/chromium.json"
cat > "${CHROMIUM_MANIFEST}" <<EOF
{
  "name": "dev.websharp.runtime",
  "description": "WebSharp Native Host",
  "path": "${HOST_BIN}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${CHROME_ID}/",
    "chrome-extension://${EDGE_ID}/",
    "chrome-extension://${OPERA_ID}/"
  ]
}
EOF

FIREFOX_MANIFEST="${INSTALL_ROOT}/config/dev.websharp.runtime.json"
cat > "${FIREFOX_MANIFEST}" <<EOF
{
  "name": "dev.websharp.runtime",
  "description": "WebSharp Native Host",
  "path": "${HOST_BIN}",
  "type": "stdio",
  "allowed_extensions": [
    "${FIREFOX_ADDON_ID}"
  ]
}
EOF

for dir in "${CHROME_NM}" "${CHROMIUM_NM}" "${EDGE_NM}" "${OPERA_NM}"; do
  mkdir -p "${dir}"
  cp "${CHROMIUM_MANIFEST}" "${dir}/dev.websharp.runtime.json"
done

mkdir -p "${FIREFOX_NM}"
ln -sf "${FIREFOX_MANIFEST}" "${FIREFOX_NM}/dev.websharp.runtime.json"

if [[ "${OS}" == "Darwin" ]]; then
  PLIST="${HOME}/Library/LaunchAgents/dev.websharp.supervisor.plist"
  mkdir -p "$(dirname "${PLIST}")"
  cat > "${PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.websharp.supervisor</string>
  <key>ProgramArguments</key>
  <array>
    <string>${INSTALL_ROOT}/bin/supervisor</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
EOF
  launchctl unload "${PLIST}" >/dev/null 2>&1 || true
  launchctl load "${PLIST}" >/dev/null 2>&1 || true
elif [[ "${OS}" == "Linux" ]]; then
  UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  mkdir -p "${UNIT_DIR}"
  cat > "${UNIT_DIR}/websharp-supervisor.service" <<EOF
[Unit]
Description=WebSharp Local Runtime Supervisor
After=graphical-session.target

[Service]
ExecStart=${INSTALL_ROOT}/bin/supervisor
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user enable --now websharp-supervisor.service >/dev/null 2>&1 || true
  fi
fi

echo "WebSharp installed to ${INSTALL_ROOT}."
echo "Registered Native Messaging Hosts for Chrome, Chromium, Edge, Opera, and Firefox."
if [[ "${OS}" == "Darwin" ]]; then
  echo "Safari macOS: enable WebSharp.app in Safari -> Settings -> Extensions."
fi
