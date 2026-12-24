import { bundle, html } from "../tools/bundle.mjs";
import sharp from "sharp";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";

export const firefoxId = "websharp@vexpaer.com";
export const safariId = "dev.websharp.runtime.SafariExtension";

/** Computes the deterministic 32-char a..p Chromium extension ID from a base64 SPKI DER public key. */
export function chromiumExtensionId(base64Key) {
  const digest = createHash("sha256")
    .update(Buffer.from(base64Key, "base64"))
    .digest("hex")
    .slice(0, 32);
  let out = "";
  for (const ch of digest) {
    out += String.fromCharCode("a".charCodeAt(0) + parseInt(ch, 16));
  }
  return out;
}

export async function buildExtensions() {
  const out = "dist/extension";
  mkdirSync(out, { recursive: true });
  const indicators = [];
  const logo = readFileSync("packages/ui/logo.svg", "utf8");
  for (const [state, color] of Object.entries({
    healthy: "#24d17c",
    error: "#ff434d",
    active: "#c14bff",
  })) {
    for (const n of [16, 32, 48]) {
      const name = state + n + ".png";
      const svg = logo.replace(
        "</svg>",
        '<circle cx="50" cy="50" r="12" stroke="white" stroke-width="4" fill="' +
          color +
          '"/></svg>',
      );
      await sharp(Buffer.from(svg))
        .resize(n)
        .png()
        .toFile(out + "/" + name);
      indicators.push(name);
    }
  }
  copyFileSync("packages/extension/manifest.json", out + "/manifest.json");
  for (const n of [16, 32, 48, 128])
    await sharp("packages/ui/logo.svg")
      .resize(n)
      .png()
      .toFile(out + "/icon" + n + ".png");
  for (const page of ["popup", "dashboard", "trust"])
    writeFileSync(out + "/" + page + ".html", html(page, "ui"));

  const baseManifest = JSON.parse(readFileSync(out + "/manifest.json", "utf8"));
  const sharedAssets = [
    ...Object.values(baseManifest.icons),
    ...indicators,
    "popup.html",
    "dashboard.html",
    "trust.html",
  ];

  // Firefox Desktop + Firefox Android MV3 build
  const gecko = "dist/firefox";
  mkdirSync(gecko, { recursive: true });
  const ffManifest = structuredClone(baseManifest);
  ffManifest.background = { scripts: ["worker.js"] };
  ffManifest.browser_specific_settings = {
    gecko: {
      id: firefoxId,
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    },
    gecko_android: {
      strict_min_version: "140.0",
    },
  };
  delete ffManifest.options_page;
  ffManifest.options_ui = { page: "dashboard.html", open_in_tab: true };
  writeFileSync(gecko + "/manifest.json", JSON.stringify(ffManifest, null, 2));
  for (const file of sharedAssets)
    copyFileSync(out + "/" + file, gecko + "/" + file);

  // Safari macOS + Safari iOS MV3 build
  const safari = "dist/safari";
  mkdirSync(safari, { recursive: true });
  const safariManifest = structuredClone(baseManifest);
  safariManifest.background = {
    service_worker: "worker.js",
  };
  delete safariManifest.options_page;
  safariManifest.options_ui = { page: "dashboard.html", open_in_tab: true };
  writeFileSync(
    safari + "/manifest.json",
    JSON.stringify(safariManifest, null, 2),
  );
  for (const file of sharedAssets)
    copyFileSync(out + "/" + file, safari + "/" + file);

  // Bundle worker, bridge, and UI for Chromium (Chrome/Edge/Opera), Firefox, and Safari
  for (const dir of [out, gecko, safari]) {
    const useBrowserGlobal = dir === gecko || dir === safari;
    for (const name of ["worker", "bridge", "ui"])
      await bundle(
        "packages/extension/" + name + (name === "ui" ? ".tsx" : ".ts"),
        dir,
        name,
        "WebSharp" + name,
        { define: useBrowserGlobal ? { chrome: "browser" } : {} },
      );
  }

  // Package ready-to-sign / sideload Firefox Desktop & Android .xpi archive
  const xpi = new JSZip();
  for (const file of readdirSync(gecko)) {
    xpi.file(file, readFileSync(gecko + "/" + file));
  }
  writeFileSync(
    "dist/websharp-firefox.xpi",
    await xpi.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  );

  // Emit deterministic 5-browser identity table for cross-platform installers
  const keys = JSON.parse(readFileSync("installer/browser-keys.json", "utf8"));
  const browserIds = {
    chrome: {
      extensionId: chromiumExtensionId(keys.Chrome),
      origin: `chrome-extension://${chromiumExtensionId(keys.Chrome)}/`,
    },
    edge: {
      extensionId: chromiumExtensionId(keys.Edge),
      origin: `chrome-extension://${chromiumExtensionId(keys.Edge)}/`,
    },
    opera: {
      extensionId: chromiumExtensionId(keys.Opera),
      origin: `chrome-extension://${chromiumExtensionId(keys.Opera)}/`,
    },
    firefox: {
      addonId: firefoxId,
    },
    safari: {
      bundleId: safariId,
    },
  };
  writeFileSync("dist/extension-ids.json", JSON.stringify(browserIds, null, 2));
}
