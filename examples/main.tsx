import {
  autoConnect,
  connect,
  type Session,
  type Job,
  type SelectedPath,
} from "@websharp/sdk";
import { useState, useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "../packages/ui/style.css";
const workspace = location.pathname.includes("terminal"),
  lab = location.pathname.includes("data-lab");
function Example() {
  const [rt, set] = useState<Session>(),
    [err, error] = useState(""),
    [file, path] = useState<SelectedPath>(),
    [folder, selectFolder] = useState<SelectedPath>(),
    [dir, cwd] = useState(""),
    [rows, items] = useState<string[]>([]),
    [cursor, next] = useState<string>(),
    [text, edit] = useState(""),
    [exe, program] = useState(lab ? "websharp-backend.exe" : "python"),
    [args, params] = useState(
      '["-u","-c","print(sum(i*i for i in range(1000000)))"]',
    ),
    [job, task] = useState<Job>(),
    [shell, choose] = useState<"cmd" | "bash" | "wsl" | "powershell">(
      "powershell",
    ),
    [state, status] = useState(""),
    [result, output] = useState(""),
    [api, url] = useState(""),
    [prompt, question] = useState("");
  const [page, setPage] = useState(0);
  useEffect(
    () =>
      autoConnect((s, level) => {
        set(s);
        status(level);
      }),
    [],
  );
  const box = useRef<HTMLDivElement>(null);
  const run = (f: () => Promise<unknown>) => {
    error("");
    f().catch((e) => error(e.message));
  };
  async function save(value: string, to?: SelectedPath) {
    const ref =
      to?.ref ??
      rt!.fs.child(
        (await rt!.fs.select({ kind: "directory", access: "create" })).ref,
        "summary.json",
      );
    const w = (
      await rt!.fs.write(ref, { mode: to ? "replace" : "create" })
    ).getWriter();
    await w.write(new TextEncoder().encode(value));
    await w.close();
  }
  async function list(folder: SelectedPath, from?: string) {
    const page = await rt!.fs.list(folder.ref, { cursor: from });
    cwd(folder.displayPath);
    selectFolder(folder);
    items(page.items.map((x) => x.name + (x.kind === "directory" ? "/" : "")));
    next(page.next);
  }
  async function load(f: SelectedPath, position = 0) {
    setPage(position);
    path(undefined);
    const stream = await rt!.fs.read(f.ref, {
      offset: String(position),
      length: lab ? "65536" : "1048577",
    });
    const bytes = await new Response(stream).arrayBuffer();
    if (bytes.byteLength > 1048576) throw Error("Editor limit 1 MiB");
    edit(new TextDecoder("utf-8", { fatal: !lab }).decode(bytes));
    path(f);
  }
  async function attach(j: Job) {
    task(j);
    localStorage.setItem("job", j.id);
    status((await j.info()).state);
  }
  useEffect(() => {
    if (!job) return;
    const abort = new AbortController(),
      decoder = new TextDecoder(),
      term = workspace ? new Terminal({ cols: 90, rows: 24 }) : null;
    if (term && box.current) {
      term.open(box.current);
      term.onData((s) => run(() => job.write(s)));
      term.focus();
    }
    run(async () => {
      for await (const e of job.output({
        follow: true,
        channel: workspace ? "pty" : undefined,
        signal: abort.signal,
      })) {
        if (term) term.write(e.bytes);
        else {
          const t = decoder.decode(e.bytes, { stream: true });
          output((s) => (s + t).slice(-65536));
        }
      }
      if (!abort.signal.aborted) {
        const info = await job.info();
        status(info.state + " " + (info.exitCode ?? ""));
      }
    });
    return () => {
      abort.abort();
      term?.dispose();
    };
  }, [job]);
  async function analyze() {
    const srv = await rt!.services.launch({
      process: { executable: exe },
      protocol: "stdio-framed-v1",
    });
    try {
      const ch = await srv.openChannel(),
        r = ch.readable.getReader(),
        w = ch.writable.getWriter();
      const read = async () =>
        JSON.parse(new TextDecoder().decode((await r.read()).value));
      if (!(await read()).ready) throw Error("Backend not ready");
      await w.write(
        new TextEncoder().encode(JSON.stringify({ path: file?.displayPath })),
      );
      output(JSON.stringify(await read(), null, 2));
      await w.close();
      await r.cancel();
    } finally {
      await srv.stop({ force: true });
    }
  }
  return (
    <main>
      <header>
        <h1>
          {workspace
            ? "Terminal workspace"
            : lab
              ? "Data lab"
              : "Compute & agent"}
        </h1>
        <button
          className="primary"
          onClick={() =>
            run(async () => {
              const session = await connect();
              set(session);
              status((await session.info()).mode);
            })
          }
        >
          {rt ? "Reconnect" : "Connect"}
        </button>
      </header>
      {err && (
        <p role="alert" className="danger">
          {err}
        </p>
      )}
      {!rt ? (
        <p className="card">
          Connecting automatically. Allow the first request in Web#. If no
          prompt appears, check site or file access.
        </p>
      ) : (
        <>
          <div className="row">
            <code>
              {location.protocol === "file:"
                ? location.pathname
                : location.origin}
            </code>
            <b>{state}</b>
          </div>
          {workspace ? (
            <>
              <div className="actions">
                <button
                  onClick={() =>
                    run(async () =>
                      list(
                        await rt.fs.select({
                          kind: "directory",
                          access: "readwrite",
                        }),
                      ),
                    )
                  }
                >
                  Choose workspace
                </button>
                {dir}
                <select
                  value={shell}
                  onChange={(e) => choose(e.target.value as typeof shell)}
                >
                  {["powershell", "cmd", "bash", "zsh", "sh", "wsl"].map(
                    (x) => (
                      <option key={x}>{x}</option>
                    ),
                  )}
                </select>
                <button
                  onClick={() =>
                    run(async () =>
                      attach(
                        await rt.terminal.open({
                          shell,
                          cwd: dir || undefined,
                          cols: 90,
                          rows: 24,
                        }),
                      ),
                    )
                  }
                >
                  New terminal
                </button>
              </div>
              <div ref={box} style={{ overflow: "auto" }} />
              {folder && (
                <div className="actions">
                  {rows.map((x) => {
                    const sep = dir.includes("\\") ? "\\" : "/";
                    const name = x.replace(/\/$/, "");
                    const child = {
                      ref: rt.fs.child(folder.ref, name),
                      displayPath: dir.replace(/[\\/]+$/, "") + sep + name,
                    };
                    return (
                      <button
                        key={x}
                        onClick={() =>
                          run(async () =>
                            x.endsWith("/") ? list(child) : load(child),
                          )
                        }
                      >
                        {x}
                      </button>
                    );
                  })}
                  {cursor && (
                    <button onClick={() => run(() => list(folder, cursor))}>
                      Next page
                    </button>
                  )}
                </div>
              )}
              {file && (
                <>
                  <code>{file.displayPath}</code>
                  <textarea
                    value={text}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <button
                    onClick={() =>
                      confirm("Replace " + file.displayPath + "?") &&
                      run(() => save(text, file))
                    }
                  >
                    Save UTF-8
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <label>
                {lab ? "Backend EXE" : "Executable"}
                <input
                  className="grow"
                  value={exe}
                  onChange={(e) => program(e.target.value)}
                />
              </label>
              {lab ? (
                <>
                  <div className="actions">
                    <button
                      onClick={() =>
                        run(async () =>
                          load(
                            await rt.fs.select({
                              kind: "file",
                              access: "read",
                            }),
                          ),
                        )
                      }
                    >
                      Open CSV
                    </button>
                    {file?.displayPath}
                    <button disabled={!file} onClick={() => run(analyze)}>
                      Aggregate numeric cells
                    </button>
                    <button
                      disabled={!result}
                      onClick={() =>
                        confirm("Replace summary?") && run(() => save(result))
                      }
                    >
                      Save summary
                    </button>
                  </div>
                  <div className="actions">
                    <button
                      disabled={!file || !page}
                      onClick={() => run(() => load(file!, page - 65536))}
                    >
                      Previous
                    </button>
                    <small>Preview · offset {page} bytes</small>
                    <button
                      disabled={!file || !text}
                      onClick={() => run(() => load(file!, page + 65536))}
                    >
                      Next 64 KiB
                    </button>
                  </div>
                  <pre>{text || "No preview"}</pre>
                </>
              ) : (
                <>
                  <label>
                    Working directory
                    <input
                      className="grow"
                      value={dir}
                      onChange={(e) => cwd(e.target.value)}
                    />
                  </label>
                  <label>
                    Arguments (JSON)
                    <input
                      className="grow"
                      value={args}
                      onChange={(e) => params(e.target.value)}
                    />
                  </label>
                  <button
                    className="primary"
                    onClick={() =>
                      run(async () => {
                        output("");
                        await attach(
                          await rt.process.spawn({
                            executable: exe,
                            lifetime: "persistent",
                            args: JSON.parse(args),
                            cwd: dir || undefined,
                          }),
                        );
                      })
                    }
                  >
                    Run persistent task
                  </button>
                  <details>
                    <summary>Optional model endpoint · POST JSON</summary>
                    <section>
                      <input
                        placeholder="https://…"
                        value={api}
                        onChange={(e) => url(e.target.value)}
                      />
                      <input
                        placeholder="Prompt"
                        value={prompt}
                        onChange={(e) => question(e.target.value)}
                      />
                      <button
                        onClick={() =>
                          run(async () => {
                            if (new URL(api).protocol !== "https:")
                              throw Error("HTTPS required");
                            const response = await fetch(api, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ prompt }),
                              credentials: "omit",
                            });
                            if (!response.ok) throw Error(response.statusText);
                            output(await response.text());
                          })
                        }
                      >
                        Send prompt only
                      </button>
                    </section>
                  </details>
                </>
              )}
              <pre>{result || "Output"}</pre>
            </>
          )}
          {!lab && (
            <div className="actions">
              <button
                onClick={() =>
                  run(async () =>
                    attach(
                      await rt.jobs.get(localStorage.getItem("job") ?? ""),
                    ),
                  )
                }
              >
                Restore last job
              </button>
              {job && (
                <>
                  <code>{job.id}</code>
                  <button onClick={() => run(() => job.stop())}>Stop</button>
                  <button
                    onClick={() =>
                      confirm("Stop process tree?") &&
                      run(() => job.stop({ force: true }))
                    }
                  >
                    Force stop
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Example />);
