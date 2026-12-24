// Update checked-in native inputs with --write. CI and local builds check them by default.
import { readFileSync, writeFileSync } from "node:fs";
import { chromiumExtensionId, firefoxId, safariId } from "../installer/extensions.mjs";

const read = (f) => readFileSync(f, "utf8");
const { version } = JSON.parse(read("packages/web-sdk/package.json"));
const keys = JSON.parse(read("installer/browser-keys.json"));
const write = process.argv.includes("--write");
const stale = [];
function sync(file, replacements) {
  let src = read(file);
  for (const [re, value] of replacements) {
    if (!src.match(re)) throw Error(`Missing release field in ${file}: ${re}`);
    src = src.replace(re, (_, prefix) => prefix + value);
  }
  if (src !== read(file)) {
    if (write) writeFileSync(file, src);
    else stale.push(file);
  }
}
sync("packages/extension/manifest.json", [[/("version":\s*")[^"]+/, version]]);
sync("crates/runtime/Cargo.toml", [[/^(version\s*=\s*")[^"]+/m, version]]);
sync("Cargo.lock", [[/(name = "websharp"\r?\nversion = ")[^"]+/, version]]);
sync("installer/Runtime.cs", [
  [/(const string Version = ")[^"]+/, version],
  [/(const string Gecko = ")[^"]+/, firefoxId],
]);
sync("crates/runtime/src/bin/websharp-host.rs", [
  [/(const FIREFOX_ID: &str = ")[^"]+/, firefoxId],
  [/(const SAFARI_ID: &str = ")[^"]+/, safariId],
]);
sync("platforms/apple/SafariWebExtensionHandler.swift", [
  [/(let safariBundleId = ")[^"]+/, safariId],
]);
sync("installer/manager-ui.html", [
  [/((?:version|bundledVersion): ")[\d.]+/g, version],
]);
sync("benchmarks/run.mjs", [[/(runtime: ")[\d.]+/, version]]);
const swift = [
  [/(let kVersion = ")[^"]+/, version],
  [/(let kFirefoxGecko = ")[^"]+/, firefoxId],
];
const linux = [[/(const FIREFOX_GECKO: &str = ")[^"]+/, firefoxId]];
const unix = [[/(FIREFOX_ADDON_ID=")[^"]+/, firefoxId]];
for (const browser of ["Chrome", "Edge", "Opera"]) {
  const id = chromiumExtensionId(keys[browser]);
  linux.push([new RegExp('("' + browser + '" => Some\\(")[a-p]{32}'), id]);
  swift.push([new RegExp('("' + browser + '": ")[a-p]{32}'), id]);
  unix.push([new RegExp("(" + browser.toUpperCase() + "_ID:-)[a-p]{32}"), id]);
}
sync("installer/macos/WebSharpManager.swift", swift);
sync("installer/install-unix.sh", unix);
sync("crates/runtime/src/bin/websharp-manager.rs", linux);
if (stale.length)
  throw Error(
    "Run node tools/sync-release.mjs --write for " + stale.join(", "),
  );
