#!/usr/bin/env bash
# Builds a Linux Debian package (.deb) and portable tarball containing the
# Positron runtime binaries, 5-browser extensions, and user registration helper.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('${REPO_ROOT}/packages/extension/manifest.json','utf8')).version")"
ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"
OUT_DIR="${REPO_ROOT}/release/linux"
PKG_ROOT="${OUT_DIR}/positron_${VERSION}_${ARCH}"

rm -rf "${PKG_ROOT}"
mkdir -p "${PKG_ROOT}/DEBIAN" \
  "${PKG_ROOT}/usr/lib/positron/bin" \
  "${PKG_ROOT}/usr/lib/positron/extensions" \
  "${PKG_ROOT}/usr/share/positron"

for bin in positron supervisor positron-host; do
  install -m 755 "${REPO_ROOT}/target/release/${bin}" "${PKG_ROOT}/usr/lib/positron/bin/${bin}"
done
if [[ -f "${REPO_ROOT}/target/release/positron-backend" ]]; then
  install -m 755 "${REPO_ROOT}/target/release/positron-backend" "${PKG_ROOT}/usr/lib/positron/bin/positron-backend"
fi

cp -r "${REPO_ROOT}/dist/extension" "${PKG_ROOT}/usr/lib/positron/extensions/chromium"
cp -r "${REPO_ROOT}/dist/firefox" "${PKG_ROOT}/usr/lib/positron/extensions/firefox"
cp "${REPO_ROOT}/dist/positron-firefox.xpi" "${PKG_ROOT}/usr/lib/positron/extensions/positron-firefox.xpi"
install -m 755 "${SCRIPT_DIR}/install-unix.sh" "${PKG_ROOT}/usr/share/positron/install-user.sh"
install -m 755 "${SCRIPT_DIR}/uninstall-unix.sh" "${PKG_ROOT}/usr/share/positron/uninstall-user.sh"

cat > "${PKG_ROOT}/DEBIAN/control" <<EOF
Package: positron-runtime
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Maintainer: Positron Contributors
Description: Positron local web app runtime (Landlock sandbox + PB2 multiplexed native host)
 Connects trusted HTTPS sites and local HTML apps across Chrome, Edge, Opera, and Firefox.
EOF

mkdir -p "${OUT_DIR}"
if command -v dpkg-deb >/dev/null 2>&1; then
  dpkg-deb --build "${PKG_ROOT}" "${OUT_DIR}/positron_${VERSION}_${ARCH}.deb"
  echo "Built ${OUT_DIR}/positron_${VERSION}_${ARCH}.deb"
fi

tar -czf "${OUT_DIR}/positron-linux-${ARCH}-${VERSION}.tar.gz" -C "${PKG_ROOT}/usr/lib" positron
echo "Built ${OUT_DIR}/positron-linux-${ARCH}-${VERSION}.tar.gz"
