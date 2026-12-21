import { build } from "vite";
import sharp from "sharp";
import { copyFileSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
async function bundle(entry, outDir, file, name, formats = ["iife"]) {
  await build({
    configFile: false,
    define: {
      "process.env.NODE_ENV": '"production"',
      ...(outDir === "dist/firefox" ? { chrome: "browser" } : {}),
    },
    build: {
      emptyOutDir: false,
      outDir,
      lib: {
        entry,
        name,
        formats,
        fileName: (f) =>
          file + (formats.length > 1 && f === "iife" ? ".iife" : "") + ".js",
        cssFileName: file,
      },
    },
  });
}
const out = "dist/extension";
mkdirSync(out, { recursive: true });
const indicators = [];
for (const [state, color] of Object.entries({
  healthy: "#24d17c",
  error: "#ff434d",
  active: "#c14bff",
})) {
  for (const n of [16, 32, 48]) {
    const name = state + n + ".png";
    const svg = readFileSync("packages/ui/logo.svg", "utf8").replace(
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
for (const name of ["worker", "bridge", "ui"])
  await bundle(
    "packages/extension/" + name + (name === "ui" ? ".tsx" : ".ts"),
    out,
    name,
    "Positron" + name,
  );
export function html(page, js) {
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Positron · ' +
    page +
    '</title><link rel="stylesheet" href="' +
    js +
    '.css"><body><div id="root"></div><script src="' +
    js +
    '.js"></script></body></html>'
  );
}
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
for (const name of ["worker", "bridge", "ui"])
  await bundle(
    "packages/extension/" + name + (name === "ui" ? ".tsx" : ".ts"),
    gecko,
    name,
    "Positron" + name,
  );
