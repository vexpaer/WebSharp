import { build } from "vite";
import { resolve } from "node:path";
export async function bundle(
  entry,
  outDir,
  file,
  name,
  { formats = ["iife"], define = {}, watch = false } = {},
) {
  return build({
    configFile: false,
    logLevel: "warn",
    resolve: {
      alias: { "@positron/sdk": resolve("packages/web-sdk/index.ts") },
    },
    define: {
      ...define,
      "process.env.NODE_ENV": '"production"',
    },
    build: {
      emptyOutDir: false,
      ...(watch ? { watch: {}, minify: false } : {}),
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

export function html(page, js, lang = "en") {
  return (
    '<!doctype html><html lang="' +
    lang +
    '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Positron · ' +
    page +
    '</title><link rel="stylesheet" href="' +
    js +
    '.css"><body><div id="root"></div><script src="' +
    js +
    '.js"></script></body></html>'
  );
}
