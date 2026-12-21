import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";

// Only reuse a local build when both the inputs and outputs still match.
export function buildCache(name, sources, outputs) {
  const mark = "dist/dev/" + name + ".sha256";
  const hash = createHash("sha256");
  for (const file of globSync([
    "pnpm-lock.yaml",
    "tsconfig.json",
    "tools/*.mjs",
    ...sources,
  ]).sort())
    hash.update(file).update(readFileSync(file));
  const digest = () => {
    const value = hash.copy();
    for (const file of outputs) value.update(readFileSync(file));
    return value.digest("hex");
  };
  return {
    current:
      existsSync(mark) &&
      outputs.every((file) => existsSync(file)) &&
      readFileSync(mark, "utf8") === digest(),
    record: () => writeFileSync(mark, digest()),
  };
}
