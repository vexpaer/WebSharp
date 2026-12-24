import { bundle, html } from "../tools/bundle.mjs";
import { writeFileSync } from "node:fs";

const pageIcons = {
  "terminal-workspace":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#1b1f2a"/><path d="M18 23l11 9-11 9M33 41h13" fill="none" stroke="#4cc38a" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  "data-lab":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#15803d"/><path d="M16 47h32M21 47V31M32 47V19M43 47V26" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>',
  "compute-agent":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#5b50d6"/><rect x="20" y="20" width="24" height="24" rx="4" fill="none" stroke="#fff" stroke-width="4"/><path d="M26 12v8M38 12v8M26 44v8M38 44v8M12 26h8M12 38h8M44 26h8M44 38h8" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/></svg>',
};

await bundle(
  "examples/main.tsx",
  "dist/examples",
  "examples",
  "WebSharpExamples",
);
for (const name of ["terminal-workspace", "data-lab", "compute-agent"])
  writeFileSync("dist/examples/" + name + ".html", html(name, "examples", pageIcons[name]));
