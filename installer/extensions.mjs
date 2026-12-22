import { bundle, html } from "../tools/bundle.mjs";
import sharp from "sharp";
import { copyFileSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";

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
  const gecko = "dist/firefox";
  mkdirSync(gecko, { recursive: true });
  const manifest = JSON.parse(readFileSync(out + "/manifest.json", "utf8"));
  manifest.background = { scripts: ["worker.js"] };
  manifest.browser_specific_settings = {
    gecko: {
      id: "positron@dev.positron.runtime",
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    },
  };
  delete manifest.options_page;
  manifest.options_ui = { page: "dashboard.html", open_in_tab: true };
  writeFileSync(gecko + "/manifest.json", JSON.stringify(manifest, null, 2));
  for (const file of [
    ...Object.values(manifest.icons),
    ...indicators,
    "popup.html",
    "dashboard.html",
    "trust.html",
  ])
    copyFileSync(out + "/" + file, gecko + "/" + file);
  for (const dir of [out, gecko])
    for (const name of ["worker", "bridge", "ui"])
      await bundle(
        "packages/extension/" + name + (name === "ui" ? ".tsx" : ".ts"),
        dir,
        name,
        "Positron" + name,
        { define: dir === gecko ? { chrome: "browser" } : {} },
      );
}
