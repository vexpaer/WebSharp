import "./tools/sync-release.mjs";
import { bundle } from "./tools/bundle.mjs";
import { buildExtensions } from "./installer/extensions.mjs";
import { execFileSync } from "node:child_process";
const tsc = "node_modules/typescript/bin/tsc";
for (const project of [".", "packages/web-sdk"])
  execFileSync(process.execPath, [tsc, "-p", project], {stdio:"inherit"});
await buildExtensions();
await bundle(
  "packages/web-sdk/index.ts",
  "packages/web-sdk/dist",
  "index",
  "WebSharp",
  { formats: ["es", "iife"] },
);
