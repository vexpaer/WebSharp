import { build } from "vite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const outDir = resolve(here, "dist");
mkdirSync(outDir, { recursive: true });

await build({
  configFile: false,
  logLevel: "warn",
  resolve: {
    alias: {
      "@websharp/sdk": resolve(repoRoot, "packages/web-sdk/index.ts"),
    },
  },
  build: {
    emptyOutDir: true,
    outDir,
    lib: {
      entry: resolve(here, "src/main.ts"),
      name: "WebSharpMinimalApp",
      formats: ["iife"],
      fileName: () => "app.js",
      cssFileName: "app",
    },
  },
});

const js = readFileSync(resolve(outDir, "app.js"), "utf8").replace(
  /<\/script/gi,
  "<\\/script",
);
const css = readFileSync(resolve(outDir, "app.css"), "utf8");
const favicon =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#6255de"/><path d="M18 22h28M18 32h20M18 42h24" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>',
  );

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="websharp" content="runtime" />
  <title>Web# · Minimal Single-HTML Starter</title>
  <link rel="icon" type="image/svg+xml" href="${favicon}" />
  <style>${css}</style>
</head>
<body>
  <div id="app"></div>
  <script>${js}</script>
</body>
</html>
`;

writeFileSync(resolve(outDir, "app.html"), html);
console.log("Built single-HTML Web# app:", resolve(outDir, "app.html"));
