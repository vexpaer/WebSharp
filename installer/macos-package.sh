#!/usr/bin/env bash
# Builds the macOS WebSharp.app bundle (with native Swift WKWebView Manager)
# + distributable DMG (with optional Developer ID signing and notarization).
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

# Compile native Swift + WKWebView Runtime Manager as the primary WebSharp.app executable
BUNDLE_EXE="supervisor"
if command -v swiftc >/dev/null 2>&1; then
  echo "Compiling native macOS WebSharp Runtime Manager (Swift + WKWebView)"
  swiftc -O -framework Cocoa -framework WebKit \
    "${SCRIPT_DIR}/macos/WebSharpManager.swift" \
    -o "${APP_BUNDLE}/Contents/MacOS/WebSharp"
  chmod 755 "${APP_BUNDLE}/Contents/MacOS/WebSharp"
  BUNDLE_EXE="WebSharp"
fi

cp "${SCRIPT_DIR}/manager-ui.html" "${APP_BUNDLE}/Contents/Resources/manager-ui.html"
cp -r "${REPO_ROOT}/dist/safari/." "${APP_BUNDLE}/Contents/Resources/safari-extension/"
cp -r "${REPO_ROOT}/dist/extension" "${APP_BUNDLE}/Contents/Resources/extensions/chromium"
cp "${REPO_ROOT}/dist/websharp-firefox.xpi" "${APP_BUNDLE}/Contents/Resources/extensions/websharp-firefox.xpi"
install -m 755 "${SCRIPT_DIR}/install-unix.sh" "${APP_BUNDLE}/Contents/Resources/install-user.sh"
install -m 755 "${SCRIPT_DIR}/uninstall-unix.sh" "${APP_BUNDLE}/Contents/Resources/uninstall-user.sh"

# Build crisp macOS .icns icon from dist/extension/icon128.png when running on macOS
ICON_KEY=""
if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1 && [[ -f "${REPO_ROOT}/dist/extension/icon128.png" ]]; then
  ICONSET="${OUT_DIR}/WebSharp.iconset"
  rm -rf "${ICONSET}"
  mkdir -p "${ICONSET}"
  for sz in 16 32 64 128; do
    sips -z "${sz}" "${sz}" "${REPO_ROOT}/dist/extension/icon128.png" --out "${ICONSET}/icon_${sz}x${sz}.png" >/dev/null
  done
  cp "${ICONSET}/icon_32x32.png" "${ICONSET}/icon_16x16@2x.png"
  cp "${ICONSET}/icon_64x64.png" "${ICONSET}/icon_32x32@2x.png"
  cp "${ICONSET}/icon_128x128.png" "${ICONSET}/icon_64x64@2x.png"
  iconutil -c icns "${ICONSET}" -o "${APP_BUNDLE}/Contents/Resources/WebSharp.icns"
  rm -rf "${ICONSET}"
  ICON_KEY=$'  <key>CFBundleIconFile</key>\n  <string>WebSharp</string>'
fi

cat > "${APP_BUNDLE}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Web#</string>
  <key>CFBundleExecutable</key>
  <string>${BUNDLE_EXE}</string>
  <key>CFBundleIdentifier</key>
  <string>dev.websharp.runtime</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Web#</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
${ICON_KEY}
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
  hdiutil create -volname "Web# ${VERSION}" -srcfolder "${APP_BUNDLE}" -ov -format UDZO "${DMG_PATH}"
  if [[ -n "${APPLE_NOTARY_PROFILE:-}" ]] && command -v xcrun >/dev/null 2>&1; then
    xcrun notarytool submit "${DMG_PATH}" --keychain-profile "${APPLE_NOTARY_PROFILE}" --wait
    xcrun stapler staple "${DMG_PATH}"
  fi
  echo "Built ${DMG_PATH}"
else
  echo "Prepared ${APP_BUNDLE} (run on macOS with hdiutil to finalize DMG)"
fi
