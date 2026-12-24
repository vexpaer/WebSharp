import { runtime, uuid } from "../tests/runtime.mjs";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const rt = await runtime();
try {
  const a = await rt.host(),
    b = await rt.host();
  const ok = (r) => {
    if (!r.ok) throw Error(JSON.stringify(r.error));
    return r.result;
  };
  const sessionId = ok(
    await a.call(
      "session.open",
      {},
      { origin: "https://cache.test", doc: uuid() },
    ),
  );
  const opts = { sessionId };
  const params = { ref: { root: "cache", path: "note.tmp" }, mode: "truncate" };
  const close = async (h) =>
    ok(await a.call("fs.close", { handleId: h.handleId }, opts));
  await close(ok(await a.call("fs.open", params, opts)));
  const root = join(
    rt.root,
    "apps",
    readdirSync(join(rt.root, "apps"))[0],
    "cache",
  );
  ok(await b.call("admin.ping"));
  const med = (v) =>
    Number(v.sort((a, b) => a - b)[Math.floor(v.length / 2)].toFixed(2));
  let n = 0;
  for (const [rootKind, target] of [
    ["cache", 0],
    ["cache", 1000],
    ["cache", 3000],
    ["app", 3000],
  ]) {
    while (n < target) writeFileSync(join(root, "e" + ++n), "");
    params.ref.root = rootKind;
    const opens = [],
      pings = [];
    for (let j = 0; j < 9; j++) {
      const t = performance.now();
      const h = a.call("fs.open", params, opts).then((r) => {
        opens.push(performance.now() - t);
        return ok(r);
      });
      await sleep(3);
      const t2 = performance.now();
      ok(await b.call("admin.ping"));
      pings.push(performance.now() - t2);
      await close(await h);
    }
    console.log({
      root: params.ref.root,
      files: target,
      openMedianMs: med(opens),
      otherConnPingMedianMs: med(pings),
      samples: opens.length,
    });
  }
} finally {
  await rt.close();
}
