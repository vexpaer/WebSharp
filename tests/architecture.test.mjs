import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { groups, localAccessMeta } from "../packages/extension/categories.ts";

const specs = JSON.parse(readFileSync("contracts/request.schema.json", "utf8"))
  .properties.op.oneOf;

test("public operations are unique and exclude private controls", () => {
  const names = specs.map((s) => s.const);
  assert.equal(names.length, new Set(names).size);
  for (const spec of specs) {
    const name = spec.const;
    assert.doesNotMatch(name, /^(?:hello$|(?:admin|grant|local|manager)\.)/);
    assert.equal(
      spec["x-permission"] === "session",
      name.startsWith("session."),
      name,
    );
  }
});

test("the permission center covers the public operations", () => {
  // Session lifecycle is internal to the connection. Background is a modifier
  // of a launch, never an independent device operation. Local access is a
  // top-level 3-tier boundary rendered separately from capability switches.
  const primary = new Set(specs.map((s) => s["x-permission"]));
  assert.ok(primary.delete("session"));
  assert.ok(!primary.has("background"));
  assert.ok(localAccessMeta.title[0] && localAccessMeta.title[1]);
  assert.deepEqual(
    new Set([...groups, "localAccess"]),
    new Set([...primary, "background"]),
  );
});

test("platform TypeScript imports respect the SDK and extension boundaries", () => {
  const config = ts.getParsedCommandLineOfConfigFile(
    "tsconfig.json",
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) =>
        assert.fail(String(d.messageText)),
    },
  );
  const local = (file) => relative(".", file).replaceAll("\\", "/");
  assert.ok(config.fileNames.length, "No platform source files to check");
  for (const file of config.fileNames) {
    const source = local(file);
    if (source.includes("/dist/")) continue;
    const layer = source.split("/")[1];
    // Resolve aliases as the compiler does. No matching on app names or comments.
    for (const { fileName: spec } of ts.preProcessFile(
      readFileSync(file, "utf8"),
    ).importedFiles) {
      const mod = ts.resolveModuleName(
        spec,
        file,
        config.options,
        ts.sys,
      ).resolvedModule;
      if (mod?.isExternalLibraryImport) continue;
      if (!mod && !spec.startsWith(".") && !spec.startsWith("/")) continue;
      const target = local(
        mod?.resolvedFileName ?? resolve(dirname(file), spec),
      );
      if (target === "packages/extension/manager.ts") {
        assert.ok(["packages/extension/native.ts", "packages/extension/worker.ts"].includes(source),
          source + " must not control manager connections");
      }
      const allowed =
        target.startsWith("packages/" + layer + "/") ||
        target.startsWith("contracts/") ||
        (layer === "extension" &&
          (target.startsWith("packages/ui/") ||
            target === "packages/web-sdk/types.ts" ||
            target === "packages/web-sdk/site.ts"));
      assert.ok(allowed, source + " imports " + target);
    }
  }
});
