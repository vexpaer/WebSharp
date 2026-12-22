#!/usr/bin/env bash
# Positron cross-platform Unix uninstaller (macOS & Linux).
set -euo pipefail

OS="$(uname -s)"
if [[ "${OS}" == "Darwin" ]]; then
  INSTALL_ROOT="${HOME}/Library/Application Support/Positron"
  PLIST="${HOME}/Library/LaunchAgents/dev.positron.supervisor.plist"
  if [[ -f "${PLIST}" ]]; then
    launchctl unload "${PLIST}" >/dev/null 2>&1 || true
    rm -f "${PLIST}"
  fi
  NM_FILES=(
    "${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/Library/Application Support/Chromium/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/Library/Application Support/Microsoft Edge/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts/dev.positron.runtime.json"
  )
elif [[ "${OS}" == "Linux" ]]; then
  INSTALL_ROOT="${XDG_DATA_HOME:-${HOME}/.local/share}/positron"
  UNIT="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/positron-supervisor.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now positron-supervisor.service >/dev/null 2>&1 || true
  fi
  rm -f "${UNIT}"
  NM_FILES=(
    "${HOME}/.config/google-chrome/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/.config/chromium/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/.config/microsoft-edge/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/.config/opera/NativeMessagingHosts/dev.positron.runtime.json"
    "${HOME}/.mozilla/native-messaging-hosts/dev.positron.runtime.json"
  )
else
  echo "Unsupported Unix OS: ${OS}" >&2
  exit 1
fi

if [[ -x "${INSTALL_ROOT}/bin/positron" ]]; then
  "${INSTALL_ROOT}/bin/positron" shutdown >/dev/null 2>&1 || true
fi

for f in "${NM_FILES[@]}"; do
  rm -f "${f}"
done

rm -rf "${INSTALL_ROOT}"
echo "Positron uninstalled from ${INSTALL_ROOT}."
