#!/usr/bin/env bash
# Builds the macOS WebSharp.app bundle + distributable DMG (with optional
# Developer ID signing and Apple notarization via xcrun notarytool).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('${REPO_ROOT}/packages/extension/manifest.json','utf8')).version")"
OUT_DIR="${REPO_ROOT}/release/macos"
APP_BUNDLE="${OUT_DIR}/WebSharp.app"

rm -rf "${APP_BUNDLE}"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" \
  "${APP_BUNDLE}/Contents/Resources/safari-extension" \
  "${APP_BUNDLE}/Contents/Resources/extensions"

for bin in websharp supervisor websharp-host; do
  install -m 755 "${REPO_ROOT}/target/release/${bin}" "${APP_BUNDLE}/Contents/MacOS/${bin}"
done
if [[ -f "${REPO_ROOT}/target/release/websharp-backend" ]]; then
  install -m 755 "${REPO_ROOT}/target/release/websharp-backend" "${APP_BUNDLE}/Contents/MacOS/websharp-backend"
fi

cp -r "${REPO_ROOT}/dist/safari/." "${APP_BUNDLE}/Contents/Resources/safari-extension/"
cp -r "${REPO_ROOT}/dist/extension" "${APP_BUNDLE}/Contents/Resources/extensions/chromium"
cp "${REPO_ROOT}/dist/websharp-firefox.xpi" "${APP_BUNDLE}/Contents/Resources/extensions/websharp-firefox.xpi"
install -m 755 "${SCRIPT_DIR}/install-unix.sh" "${APP_BUNDLE}/Contents/Resources/install-user.sh"
install -m 755 "${SCRIPT_DIR}/uninstall-unix.sh" "${APP_BUNDLE}/Contents/Resources/uninstall-user.sh"

cat > "${APP_BUNDLE}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>supervisor</string>
  <key>CFBundleIdentifier</key>
  <string>dev.websharp.runtime</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>WebSharp</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
</dict>
</plist>
EOF

if [[ -n "${APPLE_DEVELOPER_ID:-}" ]] && command -v codesign >/dev/null 2>&1; then
  codesign --force --options runtime --timestamp --sign "${APPLE_DEVELOPER_ID}" \
    "${APP_BUNDLE}/Contents/MacOS/"* "${APP_BUNDLE}"
fi

DMG_PATH="${OUT_DIR}/WebSharp-${VERSION}-macOS.dmg"
if command -v hdiutil >/dev/null 2>&1; then
  rm -f "${DMG_PATH}"
  hdiutil create -volname "WebSharp ${VERSION}" -srcfolder "${APP_BUNDLE}" -ov -format UDZO "${DMG_PATH}"
  if [[ -n "${APPLE_NOTARY_PROFILE:-}" ]] && command -v xcrun >/dev/null 2>&1; then
    xcrun notarytool submit "${DMG_PATH}" --keychain-profile "${APPLE_NOTARY_PROFILE}" --wait
    xcrun stapler staple "${DMG_PATH}"
  fi
  echo "Built ${DMG_PATH}"
else
  echo "Prepared ${APP_BUNDLE} (run on macOS with hdiutil to finalize DMG)"
fi
