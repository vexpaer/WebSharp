import { bundle, html } from "./tools/bundle.mjs";
import { buildExtensions } from "./installer/extensions.mjs";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
execFileSync(process.execPath, [
  "node_modules/typescript/bin/tsc",
  "-p",
  "packages/web-sdk",
]);
await buildExtensions();
await bundle(
  "packages/web-sdk/index.ts",
  "packages/web-sdk/dist",
  "index",
  "WebSharp",
  { formats: ["es", "iife"] },
);
await bundle(
  "examples/main.tsx",
  "dist/examples",
  "examples",
  "WebSharpExamples",
);
for (const name of ["terminal-workspace", "data-lab", "compute-agent"])
  writeFileSync("dist/examples/" + name + ".html", html(name, "examples"));

