#!/usr/bin/env bash
# WebSharp cross-platform Unix uninstaller (macOS & Linux).
set -euo pipefail

OS="$(uname -s)"
if [[ "${OS}" == "Darwin" ]]; then
  INSTALL_ROOT="${HOME}/Library/Application Support/WebSharp"
  PLIST="${HOME}/Library/LaunchAgents/dev.websharp.supervisor.plist"
  if [[ -f "${PLIST}" ]]; then
    launchctl unload "${PLIST}" >/dev/null 2>&1 || true
    rm -f "${PLIST}"
  fi
  NM_FILES=(
    "${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/Library/Application Support/Chromium/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/Library/Application Support/Microsoft Edge/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts/dev.websharp.runtime.json"
  )
elif [[ "${OS}" == "Linux" ]]; then
  INSTALL_ROOT="${XDG_DATA_HOME:-${HOME}/.local/share}/websharp"
  UNIT="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/websharp-supervisor.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now websharp-supervisor.service >/dev/null 2>&1 || true
  fi
  rm -f "${UNIT}"
  NM_FILES=(
    "${HOME}/.config/google-chrome/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/.config/chromium/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/.config/microsoft-edge/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/.config/opera/NativeMessagingHosts/dev.websharp.runtime.json"
    "${HOME}/.mozilla/native-messaging-hosts/dev.websharp.runtime.json"
  )
else
  echo "Unsupported Unix OS: ${OS}" >&2
  exit 1
fi

if [[ -x "${INSTALL_ROOT}/bin/websharp" ]]; then
  "${INSTALL_ROOT}/bin/websharp" shutdown >/dev/null 2>&1 || true
fi

for f in "${NM_FILES[@]}"; do
  rm -f "${f}"
done

rm -rf "${INSTALL_ROOT}"
echo "WebSharp uninstalled from ${INSTALL_ROOT}."
