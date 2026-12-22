import { bundle, html } from "./tools/bundle.mjs";
import { buildExtensions } from "./installer/extensions.mjs";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import JSZip from "jszip";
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
  "Positron",
  { formats: ["es", "iife"] },
);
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
mkdirSync("release/WebSharp-Studio", { recursive: true });
for (const name of [
  "agent",
  "word",
  "ppt",
  "video",
  "code",
  "illustrator",
  "prompts",
]) {
  await bundle(
    "examples/studio/" + name + ".tsx",
    "dist/examples",
    name,
    "PositronStudio",
  );
  const page = html(name, name, "zh-CN");
  writeFileSync("dist/examples/" + name + ".html", page);
  const css = readFileSync("dist/examples/" + name + ".css", "utf8");
  const js = readFileSync("dist/examples/" + name + ".js", "utf8").replace(
    /<\/script/gi,
    "<\\/script",
  );
  const single = page
    .replace(
      /<link rel="stylesheet" [^>]*>/,
      () => "<style>" + css + "</style>",
    )
    .replace(/<script [^>]*><\/script>/, () => "<script>" + js + "</script>");
  writeFileSync("release/Positron-Studio/" + name + ".html", single);
  writeFileSync("release/WebSharp-Studio/" + name + ".html", single);
  studio.file(name + ".html", single);
}
studio.file("README.md", readFileSync("docs/studio.md"));
const studioZip = await studio.generateAsync({
  type: "nodebuffer",
  compression: "DEFLATE",
});
writeFileSync("release/Positron-Studio.zip", studioZip);
writeFileSync("release/WebSharp-Studio.zip", studioZip);
