#!/usr/bin/env bash
# Builds a Linux Debian package (.deb) and portable tarball containing the
# WebSharp runtime binaries, graphical websharp-manager desktop launcher,
# 5-browser extensions, and CLI helpers.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('${REPO_ROOT}/packages/extension/manifest.json','utf8')).version")"
ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"
OUT_DIR="${REPO_ROOT}/release/linux"
PKG_ROOT="${OUT_DIR}/websharp_${VERSION}_${ARCH}"

rm -rf "${PKG_ROOT}"
mkdir -p "${PKG_ROOT}/DEBIAN" \
  "${PKG_ROOT}/usr/lib/websharp/bin" \
  "${PKG_ROOT}/usr/lib/websharp/extensions" \
  "${PKG_ROOT}/usr/bin" \
  "${PKG_ROOT}/usr/share/websharp" \
  "${PKG_ROOT}/usr/share/applications" \
  "${PKG_ROOT}/usr/share/icons/hicolor/128x128/apps"

for bin in websharp supervisor websharp-host websharp-manager; do
  install -m 755 "${REPO_ROOT}/target/release/${bin}" "${PKG_ROOT}/usr/lib/websharp/bin/${bin}"
done
if [[ -f "${REPO_ROOT}/target/release/websharp-backend" ]]; then
  install -m 755 "${REPO_ROOT}/target/release/websharp-backend" "${PKG_ROOT}/usr/lib/websharp/bin/websharp-backend"
fi

ln -sf /usr/lib/websharp/bin/websharp "${PKG_ROOT}/usr/bin/websharp"
ln -sf /usr/lib/websharp/bin/websharp-manager "${PKG_ROOT}/usr/bin/websharp-manager"

cp -r "${REPO_ROOT}/dist/extension" "${PKG_ROOT}/usr/lib/websharp/extensions/chromium"
cp -r "${REPO_ROOT}/dist/firefox" "${PKG_ROOT}/usr/lib/websharp/extensions/firefox"
cp "${REPO_ROOT}/dist/websharp-firefox.xpi" "${PKG_ROOT}/usr/lib/websharp/extensions/websharp-firefox.xpi"
install -m 755 "${SCRIPT_DIR}/install-unix.sh" "${PKG_ROOT}/usr/share/websharp/install-user.sh"
install -m 755 "${SCRIPT_DIR}/uninstall-unix.sh" "${PKG_ROOT}/usr/share/websharp/uninstall-user.sh"

if [[ -f "${REPO_ROOT}/dist/extension/icon128.png" ]]; then
  install -m 644 "${REPO_ROOT}/dist/extension/icon128.png" \
    "${PKG_ROOT}/usr/share/icons/hicolor/128x128/apps/websharp.png"
fi

cat > "${PKG_ROOT}/usr/share/applications/websharp.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Web#
GenericName=Web# Runtime Manager
Comment=Manage local Web# runtime and browser bridges
Exec=/usr/bin/websharp-manager
Icon=websharp
Terminal=false
Categories=Utility;Development;
StartupNotify=true
EOF

cat > "${PKG_ROOT}/DEBIAN/control" <<EOF
Package: websharp-runtime
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Maintainer: WebSharp Contributors
Description: Web# local web app runtime & manager (Landlock sandbox + PB2 multiplexed native host)
 Connects trusted HTTPS sites and local HTML apps across Chrome, Edge, Opera, and Firefox.
 Includes the zero-dependency graphical Web# Runtime Manager (websharp-manager).
EOF

mkdir -p "${OUT_DIR}"
if command -v dpkg-deb >/dev/null 2>&1; then
  dpkg-deb --build "${PKG_ROOT}" "${OUT_DIR}/websharp_${VERSION}_${ARCH}.deb"
  echo "Built ${OUT_DIR}/websharp_${VERSION}_${ARCH}.deb"
fi

tar -czf "${OUT_DIR}/websharp-linux-${ARCH}-${VERSION}.tar.gz" -C "${PKG_ROOT}/usr/lib" websharp
echo "Built ${OUT_DIR}/websharp-linux-${ARCH}-${VERSION}.tar.gz"
