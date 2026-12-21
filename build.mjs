import { build } from "vite";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import JSZip from "jszip";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
execFileSync(process.execPath, [
  "node_modules/typescript/bin/tsc",
  "-p",
  "packages/web-sdk",
]);
async function bundle(entry, outDir, file, name, formats = ["iife"]) {
  await build({
    configFile: false,
    resolve: {
      alias: { "@positron/sdk": resolve("packages/web-sdk/index.ts") },
    },
    define: {
      "process.env.NODE_ENV": '"production"',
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
await bundle(
  "packages/web-sdk/index.ts",
  "packages/web-sdk/dist",
  "index",
  "Positron",
  ["es", "iife"],
);
import { html } from "./installer/firefox-build.mjs";
await bundle(
  "examples/main.tsx",
  "dist/examples",
  "examples",
  "PositronExamples",
);
for (const name of ["terminal-workspace", "data-lab", "compute-agent"])
  writeFileSync("dist/examples/" + name + ".html", html(name, "examples"));
const studio = new JSZip();
mkdirSync("release/Positron-Studio", { recursive: true });
for (const name of ["agent", "word", "ppt", "video", "code"]) {
  await bundle(
    "examples/studio/" + name + ".tsx",
    "dist/examples",
    name,
    "PositronStudio",
  );
  const page = html(name, name).replace('lang="en"', 'lang="zh-CN"');
  writeFileSync("dist/examples/" + name + ".html", page);
  const css = readFileSync("dist/examples/" + name + ".css", "utf8");
  const js = readFileSync("dist/examples/" + name + ".js", "utf8").replace(
    /<\/script/gi,
    "<\\/script",
  );
  const single = page
    .replace(/<link [^>]*>/, () => "<style>" + css + "</style>")
    .replace(/<script [^>]*><\/script>/, () => "<script>" + js + "</script>");
  writeFileSync("release/Positron-Studio/" + name + ".html", single);
  studio.file(name + ".html", single);
}
studio.file("README.md", readFileSync("docs/studio.md"));
writeFileSync(
  "release/Positron-Studio.zip",
  await studio.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
);
