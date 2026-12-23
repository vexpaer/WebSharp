import { build } from "vite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const pageIcons = {
  agent:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b7cf6"/><stop offset="1" stop-color="#4e43c9"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><ellipse cx="32" cy="32" rx="10" ry="22" fill="none" stroke="#fff" stroke-width="3" transform="rotate(-35 32 32)"/><ellipse cx="32" cy="32" rx="10" ry="22" fill="none" stroke="#fff" stroke-width="3" transform="rotate(35 32 32)"/><circle cx="32" cy="32" r="5" fill="#fff"/></svg>',
  code: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#3b73d1"/><path d="M25 22 14 32l11 10M39 22l11 10-11 10M35 18l-6 28" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  video:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#008979"/><rect x="13" y="17" width="38" height="30" rx="5" fill="none" stroke="#fff" stroke-width="4"/><path d="M27 25.5 40 32l-13 6.5z" fill="#fff"/></svg>',
  word: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0068d8"/><path d="M20 15h17l9 9v25a3 3 0 0 1-3 3H20a3 3 0 0 1-3-3V18a3 3 0 0 1 3-3z" fill="none" stroke="#fff" stroke-width="3.8" stroke-linejoin="round"/><path d="M23 30h18M23 38h18M23 45h11" stroke="#fff" stroke-width="3.8" stroke-linecap="round"/></svg>',
  ppt: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#da582d"/><rect x="13" y="16" width="38" height="26" rx="4" fill="none" stroke="#fff" stroke-width="4"/><path d="M32 42v9M23 51h18M22 33v-6M30 33V23M38 33v-9" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>',
  illustrator:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="gi" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#d95816"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#gi)"/><path d="M32 14 46 38 38 49H26L18 38 32 14z" fill="none" stroke="#fff" stroke-width="3.8" stroke-linejoin="round"/><path d="M32 14v18" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/><circle cx="32" cy="34" r="3.4" fill="#fff"/></svg>',
  prompts:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="gp" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9b82ff"/><stop offset="1" stop-color="#6142d6"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#gp)"/><path d="M21 15h22a3 3 0 0 1 3 3v31l-14-8-14 8V18a3 3 0 0 1 3-3z" fill="none" stroke="#fff" stroke-width="3.8" stroke-linejoin="round"/><path d="M26 26h12M26 33h8" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></svg>',
  "terminal-workspace":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#1b1f2a"/><path d="M18 23l11 9-11 9M33 41h13" fill="none" stroke="#4cc38a" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  "data-lab":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#15803d"/><path d="M16 47h32M21 47V31M32 47V19M43 47V26" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>',
  "compute-agent":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#5b50d6"/><rect x="20" y="20" width="24" height="24" rx="4" fill="none" stroke="#fff" stroke-width="4"/><path d="M26 12v8M38 12v8M26 44v8M38 44v8M12 26h8M12 38h8M44 26h8M44 38h8" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/></svg>',
};

function faviconHref(page) {
  const svg = pageIcons[page] || readFileSync("packages/ui/logo.svg", "utf8");
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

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
      alias: { "@websharp/sdk": resolve("packages/web-sdk/index.ts") },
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
    '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="websharp" content="v2"><title>Web# · ' +
    page +
    '</title><link rel="icon" type="image/svg+xml" href="' +
    faviconHref(page) +
    '"><link rel="stylesheet" href="' +
    js +
    '.css"><body><div id="root"></div><script src="' +
    js +
    '.js"></script></body></html>'
  );
}
