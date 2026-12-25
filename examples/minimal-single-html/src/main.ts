import {
  autoConnect,
  connect,
  probe,
  WebSharpError,
  type Session,
} from "@websharp/sdk";
import "./style.css";

const LOCAL_KEY = "websharp.minimal.note";
const APP_NOTE_REF = { root: "app" as const, path: "note.txt" };

const root = document.getElementById("app")!;
root.innerHTML = `
  <main class="wrap">
    <section class="card">
      <div class="row">
        <div>
          <h2 style="margin:0;font-size:18px;">Web# Minimal Single-HTML Starter</h2>
          <div style="font-size:12.5px;color:var(--muted);">Progressive browser fallback + sandboxed local runtime primitives</div>
        </div>
        <span id="status" class="pill">Checking Web#…</span>
      </div>
      <div class="row">
        <div class="row">
          <button id="btn-connect" class="primary">Connect Web#</button>
          <button id="btn-save-app" disabled>Save to app root</button>
          <button id="btn-load-app" disabled>Load from app root</button>
          <button id="btn-export-dir" disabled>Export to Local Folder…</button>
          <button id="btn-download">Browser Download (.txt)</button>
        </div>
      </div>
      <textarea id="editor" placeholder="Write notes here..."></textarea>
      <pre id="log">Ready.</pre>
    </section>
  </main>
`;

const statusEl = document.getElementById("status")!;
const editorEl = document.getElementById("editor") as HTMLTextAreaElement;
const logEl = document.getElementById("log")!;
const btnConnect = document.getElementById("btn-connect") as HTMLButtonElement;
const btnSaveApp = document.getElementById("btn-save-app") as HTMLButtonElement;
const btnLoadApp = document.getElementById("btn-load-app") as HTMLButtonElement;
const btnExportDir = document.getElementById(
  "btn-export-dir",
) as HTMLButtonElement;
const btnDownload = document.getElementById(
  "btn-download",
) as HTMLButtonElement;

let session: Session | undefined;

function log(msg: string) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  logEl.textContent = `${line}\n${logEl.textContent || ""}`.slice(0, 4000);
}

function explain(e: unknown): string {
  if (e instanceof WebSharpError) {
    if (e.code === "CANCELLED") return "Cancelled by user.";
    return `${e.code}: ${e.message}`;
  }
  return e instanceof Error ? e.message : String(e);
}

function syncButtons() {
  const connected = !!session;
  btnSaveApp.disabled = !connected;
  btnLoadApp.disabled = !connected;
  btnExportDir.disabled = !connected;
  btnConnect.textContent = connected ? "Disconnect" : "Connect Web#";
}

// Pure browser fallback persistence
try {
  editorEl.value =
    localStorage.getItem(LOCAL_KEY) ||
    "Hello from a standalone single-HTML Web# app!\n";
} catch {
  /* ignore */
}
editorEl.addEventListener("input", () => {
  try {
    localStorage.setItem(LOCAL_KEY, editorEl.value);
  } catch {
    /* ignore */
  }
});

// Fast side-effect-free probe on startup
void probe().then((p) => {
  if (!session) {
    statusEl.textContent = p.available
      ? `Web# ready (${p.localAccess ?? "sandbox"})`
      : "Pure Browser Mode (Web# not connected)";
  }
});

// Automatic lifecycle management
autoConnect((rt, mode) => {
  session = rt;
  syncButtons();
  if (!rt) {
    statusEl.className = "pill";
    statusEl.textContent = "Pure Browser Mode";
    return;
  }
  rt.on("revoked", () => {
    log("Permissions revoked — fell back to Pure Browser Mode.");
  });
  void rt
    .info()
    .then((info) => {
      statusEl.className = "pill ok";
      statusEl.textContent = `Connected · ${mode} · ${info.localAccess ?? "sandbox"}`;
      log(
        `Connected (${info.platform ?? "unknown"}, ${info.capabilities.length} capabilities).`,
      );
    })
    .catch((e) => log(explain(e)));
});

btnConnect.addEventListener("click", async () => {
  try {
    if (session) {
      await session.disconnect();
      session = undefined;
      syncButtons();
      statusEl.className = "pill";
      statusEl.textContent = "Disconnected";
      log("Disconnected.");
    } else {
      session = await connect();
      syncButtons();
      const info = await session.info();
      statusEl.className = "pill ok";
      statusEl.textContent = `Connected · ${info.mode} · ${info.localAccess ?? "sandbox"}`;
      log("Connected manually.");
    }
  } catch (e) {
    log(explain(e));
  }
});

btnSaveApp.addEventListener("click", async () => {
  if (!session) return;
  try {
    const stream = await session.fs.write(APP_NOTE_REF, { mode: "replace" });
    await new Blob([editorEl.value]).stream().pipeTo(stream);
    log("Saved to isolated PathRef { root: 'app', path: 'note.txt' }.");
  } catch (e) {
    log(explain(e));
  }
});

btnLoadApp.addEventListener("click", async () => {
  if (!session) return;
  try {
    const text = await new Response(await session.fs.read(APP_NOTE_REF)).text();
    editorEl.value = text;
    log("Loaded from isolated PathRef { root: 'app', path: 'note.txt' }.");
  } catch (e) {
    log(explain(e));
  }
});

btnExportDir.addEventListener("click", async () => {
  if (!session) return;
  try {
    const dir = await session.fs.select({
      kind: "directory",
      access: "create",
    });
    const file = session.fs.child(dir.ref, "websharp-note.txt");
    const stream = await session.fs.write(file, { mode: "replace" });
    await new Blob([editorEl.value]).stream().pipeTo(stream);
    log(`Exported to ${file.path} (selection-scoped).`);
  } catch (e) {
    log(explain(e));
  }
});

btnDownload.addEventListener("click", () => {
  const url = URL.createObjectURL(
    new Blob([editorEl.value], { type: "text/plain;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "websharp-note.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  log("Downloaded via browser fallback.");
});
