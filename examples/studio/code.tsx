import { useState, useEffect, useRef, useLayoutEffect, useMemo } from "react";
import { EditorView } from "@codemirror/view";
import { type EditorState } from "@codemirror/state";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { PositronError } from "@positron/sdk";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  Files,
  FolderOpen,
  Search,
  Plus,
  X,
  ChevronRight,
  ChevronDown,
  Folder,
  FileCode2,
  TerminalSquare,
  Sun,
  Moon,
  Save,
  PanelLeft,
  WrapText,
  FilePlus2,
  Play,
  SquareTerminal,
  Command,
  FileDown,
} from "lucide-react";
import {
  Header,
  Icon,
  mount,
  useApp,
  uid,
  download,
  choose,
  Dialog,
} from "./common";
import { L, useLang } from "./i18n";
import { codeState, restyle, language } from "./editor";
import "./code.css";

type Doc = {
  id: string;
  name: string;
  state: EditorState;
  initial?: EditorState["doc"];
  path?: string;
  handle?: FileSystemFileHandle;
  mtime?: number | string;
  crlf: boolean;
  bom: boolean;
  top?: number;
};
type Row = { path: string; dir: boolean; depth: number };
const picker = window as Window & {
  showOpenFilePicker?: (o: {
    multiple: true;
  }) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o: {
    suggestedName: string;
  }) => Promise<FileSystemFileHandle>;
};
const sampleZh = `// Aurora · 用一段时间序列计算移动平均值
const readings = [18, 21, 20, 26, 28, 24, 31, 30];

function movingAverage(values, size = 3) {
  const result = [];
  let sum = 0;

  for (const [index, value] of values.entries()) {
    sum += value;
    if (index >= size) sum -= values[index - size];
    if (index >= size - 1) {
      result.push(Number((sum / size).toFixed(2)));
    }
  }

  return result;
}

console.log("原始数据", readings);
console.log("移动平均", movingAverage(readings));
`;
const sampleEn = `// Aurora · Compute a moving average over a time series
const readings = [18, 21, 20, 26, 28, 24, 31, 30];

function movingAverage(values, size = 3) {
  const result = [];
  let sum = 0;

  for (const [index, value] of values.entries()) {
    sum += value;
    if (index >= size) sum -= values[index - size];
    if (index >= size - 1) {
      result.push(Number((sum / size).toFixed(2)));
    }
  }

  return result;
}

console.log("Raw readings", readings);
console.log("Moving average", movingAverage(readings));
`;
const base = (path: string) => path.split(/[\\/]/).pop() || path;
const dirty = (d: Doc) => !d.initial || !d.initial.eq(d.state.doc);

function ConsolePane({ cwd }: { cwd: string }) {
  const { rt, run, settings, notice } = useApp(),
    { t } = useLang(),
    ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"idle" | "starting" | "running">("idle");
  const active = phase !== "idle";
  useEffect(() => {
    if (!rt || !active || !ref.current) return;
    const ctrl = new AbortController(),
      node = ref.current,
      term = new Terminal({
        fontFamily: "Consolas,monospace",
        fontSize: 14,
        theme: { background: "#14171d" },
        cursorBlink: true,
      });
    let stop = () => {};
    run(async () => {
      const cols = () => Math.max(10, Math.floor(node.clientWidth / 8) - 2),
        rows = () => Math.max(3, Math.floor(node.clientHeight / 17) - 1);
      term.resize(cols(), rows());
      try {
        const job = await rt.terminal.open(
          {
            shell: "powershell",
            cwd: cwd || undefined,
            cols: term.cols,
            rows: term.rows,
            lifetime: "session",
          },
          { signal: ctrl.signal },
        );
        stop = () => void job.stop({ force: true }).catch(() => {});
        if (ctrl.signal.aborted) {
          stop();
          return;
        }
        const observer = new ResizeObserver(() => {
          if (!node.clientWidth) return;
          term.resize(cols(), rows());
          void job.resize(term.cols, term.rows).catch(() => {});
        });
        const writer = await job
          .openStdin(ctrl.signal)
          .then((s) => s.getWriter());
        if (ctrl.signal.aborted) return;
        term.open(node);
        term.focus();
        setPhase("running");
        observer.observe(node);
        const input = term.onData(
          (data) =>
            void writer.write(new TextEncoder().encode(data)).catch(() => {}),
        );
        try {
          for await (const e of job.output({
            follow: true,
            signal: ctrl.signal,
          }))
            term.write(e.bytes);
        } finally {
          observer.disconnect();
          input.dispose();
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        if (e instanceof PositronError && e.code === "CANCELLED") {
          notice(
            L(
              "PowerShell 启动已取消。可以重新点击启动。",
              "PowerShell launch cancelled. Click again to start.",
            ),
          );
          return;
        }
        throw e;
      } finally {
        if (!ctrl.signal.aborted) {
          stop();
          setPhase("idle");
        }
      }
    });
    return () => {
      ctrl.abort();
      stop();
      term.dispose();
    };
  }, [rt, active]);
  return active && rt ? (
    <div className="term">
      {phase === "starting" && (
        <span role="status">
          {t(
            "正在启动 PowerShell… 如有授权提示，请在浏览器工具栏确认。",
            "Starting PowerShell… Confirm any permission prompt in the browser toolbar.",
          )}
        </span>
      )}
      <div ref={ref} className="termHost" />
    </div>
  ) : (
    <button onClick={() => (rt ? setPhase("starting") : settings())}>
      <TerminalSquare />
      {t("启动 PowerShell", "Start PowerShell")} ·{" "}
      {cwd || t("默认目录", "Default folder")}
    </button>
  );
}

function Code() {
  const { rt, run, notice, settings } = useApp();
  const { t } = useLang();
  const [dark, theme] = useState(
      localStorage.getItem("code.theme") !== "light",
    ),
    [wrap, setWrap] = useState(false),
    [size, font] = useState(15);
  const [, rerender] = useState(0),
    refresh = () => rerender((x) => x + 1);
  const host = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null);
  function make(name: string, text: string, existing = false): Doc {
    const state = codeState(
      name,
      text,
      (u) => {
        if (u.docChanged || u.selectionSet) {
          const d = docs.current.find((d) => d.id === active.current);
          if (d) {
            d.state = u.state;
            refresh();
          }
        }
      },
      dark,
      wrap,
      size,
    );
    return {
      name,
      id: uid(),
      state,
      initial: existing ? state.doc : undefined,
      crlf: text.includes("\r\n"),
      bom: false,
    };
  }
  const docs = useRef<Doc[]>([]),
    active = useRef("");
  if (!active.current) {
    const d = make("moving-average.js", L(sampleZh, sampleEn), true);
    docs.current = [
      d,
      make("series.json", "[18, 21, 20, 26, 28, 24, 31, 30]", true),
    ];
    active.current = d.id;
  }
  const all = docs.current,
    current = all.find((d) => d.id === active.current)!;
  const [side, panel] = useState(true),
    [root, folder] = useState(""),
    [tree, rows] = useState<Row[]>([]),
    [expanded, expand] = useState<string[]>([]),
    [palette, show] = useState(false),
    [query, filter] = useState(""),
    [index, point] = useState(0),
    [bottom, setBottom] = useState<"" | "terminal" | "output">(""),
    [preview, render] = useState(""),
    [saving, wait] = useState(false);
  const locking = useRef(false);
  useLayoutEffect(() => {
    const v = new EditorView({ parent: host.current!, state: current.state });
    view.current = v;
    v.focus();
    const leave = (e: BeforeUnloadEvent) => {
      if (docs.current.some(dirty)) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      v.destroy();
      window.removeEventListener("beforeunload", leave);
    };
  }, []);
  useLayoutEffect(() => {
    if (view.current) restyle(view.current, dark, wrap, size);
    localStorage.setItem("code.theme", dark ? "dark" : "light");
  }, [dark, wrap, size]);
  function activate(d: Doc) {
    const v = view.current!,
      old = docs.current.find((x) => x.id === active.current);
    if (old) {
      old.state = v.state;
      old.top = v.scrollDOM.scrollTop;
    }
    if (!docs.current.includes(d)) docs.current = [...docs.current, d];
    active.current = d.id;
    v.setState(d.state);
    restyle(v, dark, wrap, size);
    v.scrollDOM.scrollTop = d.top || 0;
    v.focus();
    refresh();
  }
  function close(d: Doc) {
    if (
      dirty(d) &&
      !confirm(
        L(
          "放弃 " + d.name + " 的未保存修改？",
          "Discard unsaved changes in " + d.name + "?",
        ),
      )
    )
      return;
    const rest = docs.current.filter((x) => x !== d);
    docs.current = rest;
    if (active.current === d.id)
      activate(rest.at(-1) || make(L("未命名.txt", "untitled.txt"), "", true));
    else refresh();
  }
  function create() {
    const name = prompt(L("文件名", "File name"), "untitled.ts")?.trim();
    if (name) activate(make(base(name), ""));
  }
  async function read(name: string, bytes: Uint8Array, source: Partial<Doc>) {
    if (bytes.includes(0))
      throw Error(L("暂不支持二进制文件", "Binary files are not supported"));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    activate({
      ...make(name, text, true),
      ...source,
      bom: bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191,
    });
  }
  async function open() {
    const handles = picker.showOpenFilePicker
      ? await picker.showOpenFilePicker({ multiple: true })
      : await choose("", true);
    for (const item of handles) {
      const handle = item instanceof File ? undefined : item;
      if (handle) {
        let found = false;
        for (const d of docs.current)
          if (d.handle && (await d.handle.isSameEntry(handle))) {
            activate(d);
            found = true;
            break;
          }
        if (found) continue;
      }
      const file = item instanceof File ? item : await item.getFile();
      if (file.size > 16 * 1024 * 1024)
        throw Error(L("单个文件上限 16 MiB", "Maximum file size is 16 MiB"));
      await read(file.name, new Uint8Array(await file.arrayBuffer()), {
        handle,
        mtime: file.lastModified,
      });
    }
  }
  const joinPath = (dir: string, name: string) => {
    const sep = dir.includes("\\") ? "\\" : "/";
    return dir.replace(/[\\/]+$/, "") + sep + name;
  };
  const isInside = (child: string, dir: string) => {
    const sep = dir.includes("\\") ? "\\" : "/";
    return child.startsWith(dir.replace(/[\\/]+$/, "") + sep);
  };
  async function list(path: string, depth: number) {
    const items: Row[] = [];
    let cursor: string | undefined;
    do {
      const page = await rt!.fs.list({ path }, { cursor });
      for (const f of page.items)
        if (f.kind !== "other")
          items.push({
            path: joinPath(path, f.name),
            depth,
            dir: f.kind === "directory",
          });
      cursor = page.next;
    } while (cursor);
    return items.sort(
      (a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path),
    );
  }
  async function directory() {
    if (!rt) return settings();
    const path = (
      await rt.fs.select({ kind: "directory", access: "readwrite" })
    ).path;
    if (path) {
      const files = await list(path, 0);
      folder(path);
      rows(files);
      expand([]);
      panel(true);
    }
  }
  async function visit(r: Row) {
    if (!rt) return settings();
    const { path, depth } = r;
    if (r.dir) {
      if (expanded.includes(path)) {
        rows((a) => a.filter((x) => !isInside(x.path, path)));
        expand((a) => a.filter((x) => x !== path && !isInside(x, path)));
      } else {
        const children = await list(path, depth + 1);
        rows((a) =>
          a.includes(r) && !a.some((x) => isInside(x.path, path))
            ? a.flatMap((x) => (x === r ? [x, ...children] : [x]))
            : a,
        );
        expand((a) => [...a, path]);
      }
      return;
    }
    const prev = docs.current.find((d) => d.path === path);
    if (prev) return activate(prev);
    const stat = await rt.fs.stat({ path });
    if (Number(stat.size) > 16 * 1024 * 1024)
      throw Error(L("单个文件上限 16 MiB", "Maximum file size is 16 MiB"));
    await read(
      base(path),
      new Uint8Array(
        await new Response(await rt.fs.read({ path })).arrayBuffer(),
      ),
      { path, mtime: stat.modifiedAt },
    );
  }
  async function save(as = false) {
    if (locking.current) return;
    locking.current = true;
    wait(true);
    const d = current,
      doc = d.state.doc;
    try {
      const blob = new Blob(
        [
          d.bom ? "\ufeff" : "",
          doc.sliceString(0, doc.length, d.crlf ? "\r\n" : "\n"),
        ],
        { type: "text/plain;charset=utf-8" },
      );
      const conflict = L(
        "磁盘文件已修改，请另存为",
        "File changed on disk; please use Save As",
      );
      if (d.path && !as) {
        if (!rt)
          throw Error(
            L("请连接 Web# 或另存为", "Connect Web# or use Save As"),
          );
        const ref = { path: d.path };
        if ((await rt.fs.stat(ref)).modifiedAt !== d.mtime)
          throw Error(conflict);
        await blob.stream().pipeTo(await rt.fs.write(ref, { mode: "replace" }));
        d.mtime = (await rt.fs.stat(ref)).modifiedAt;
      } else {
        let h = as ? undefined : d.handle;
        if (!h) {
          if (!picker.showSaveFilePicker) {
            download(blob, d.name);
            notice(L("已请求下载副本", "Download copy requested"));
            return;
          }
          h = await picker.showSaveFilePicker({ suggestedName: d.name });
        } else if ((await h.getFile()).lastModified !== d.mtime)
          throw Error(conflict);
        const stream = await h.createWritable();
        await stream.write(blob);
        await stream.close();
        d.handle = h;
        d.path = undefined;
        d.mtime = (await h.getFile()).lastModified;
        d.name = h.name;
      }
      d.initial = doc;
      notice(L("已保存 ", "Saved ") + d.name);
    } finally {
      locking.current = false;
      wait(false);
    }
  }
  function play() {
    const code = current.state.doc.toString();
    const pre =
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:\"><style>body{font:14px/1.6 Consolas,monospace;color:" +
      (dark ? "#bdd8f8" : "#28364d") +
      ";white-space:pre-wrap}</style>";
    const script =
      '<script>const print=(...xs)=>document.body.append(xs.map(v=>typeof v==="object"?JSON.stringify(v):String(v)).join(" ")+"\\n");console.log=console.warn=console.error=print;window.onerror=m=>print(m)</script>';
    render(
      pre +
        "<body>" +
        (current.name.endsWith(".html")
          ? code
          : script +
            "<script>" +
            code.replace(/<\/script/gi, "<\\/script") +
            "</script>") +
        "<!--" +
        uid() +
        "-->",
    );
    setBottom("output");
  }
  const canRun = /\.(js|html)$/.test(current.name);
  const commands: [string, () => void, string][] = [
    [t("新建文件", "New File"), create, "Ctrl N"],
    [t("打开文件", "Open File"), () => run(open), "Ctrl O"],
    [t("打开文件夹", "Open Folder"), () => run(directory), "Web#"],
    [t("保存", "Save"), () => run(() => save()), "Ctrl S"],
    [t("另存为", "Save As"), () => run(() => save(true)), "Ctrl ⇧ S"],
    [
      t("查找和替换", "Find and Replace"),
      () => openSearchPanel(view.current!),
      "Ctrl F",
    ],
    [t("转到行", "Go to Line"), () => gotoLine(view.current!), "Ctrl G"],
    [
      t("切换终端", "Toggle Terminal"),
      () => setBottom(bottom === "terminal" ? "" : "terminal"),
      "Ctrl `",
    ],
    [t("切换自动换行", "Toggle Word Wrap"), () => setWrap(!wrap), "Alt Z"],
    [t("切换主题", "Toggle Theme"), () => theme(!dark), ""],
    [t("放大字体", "Zoom In"), () => font(Math.min(26, size + 1)), ""],
    [t("缩小字体", "Zoom Out"), () => font(Math.max(11, size - 1)), ""],
  ];
  const options: [string, () => void, string][] = [
    ...all.map((d): [string, () => void, string] => [
      d.name,
      () => activate(d),
      t("已打开", "Open"),
    ]),
    ...tree
      .filter((r) => !r.dir)
      .map((r): [string, () => void, string] => [
        r.path.slice(root.length + 1),
        () => run(() => visit(r)),
        t("文件", "File"),
      ]),
    ...commands,
  ].filter(([label]) => label.toLowerCase().includes(query.toLowerCase()));
  function quick() {
    filter("");
    point(0);
    show(true);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (palette || e.isComposing) return;
      const k = e.key.toLowerCase();
      if (e.altKey && k === "z") {
        e.preventDefault();
        setWrap(!wrap);
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      if ((e.target as Element)?.closest?.(".term") && k !== "`") return;
      const action: Record<string, () => void> = {
        s: () => run(() => save(e.shiftKey)),
        o: () => run(open),
        n: create,
        p: quick,
        b: () => panel(!side),
        g: () => gotoLine(view.current!),
        f: () => openSearchPanel(view.current!),
        "`": () => setBottom(bottom === "terminal" ? "" : "terminal"),
      };
      if (action[k]) {
        e.preventDefault();
        e.stopPropagation();
        action[k]();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  const syntax = useMemo(() => language(current.name).name, [current.name]);
  const pos = current.state.selection.main.head,
    line = current.state.doc.lineAt(pos);
  return (
    <div className={"shell studioCode " + (dark ? "night" : "day")}>
      <Header
        leading={
          <>
            <Icon label={t("切换侧栏", "Toggle Sidebar")} onClick={() => panel(!side)}>
              <PanelLeft />
            </Icon>
            <button className="quick" onClick={quick}>
              <Search />
              {base(root) || t("搜索文件和命令", "Search files & commands")}
              <kbd>Ctrl P</kbd>
            </button>
          </>
        }
      >
        <Icon label={t("打开文件", "Open File")} onClick={() => run(open)}>
          <FileDown />
        </Icon>
        <Icon
          label={t("保存", "Save")}
          disabled={saving}
          onClick={() => run(() => save())}
        >
          <Save />
        </Icon>
        <Icon label={t("切换主题", "Toggle Theme")} onClick={() => theme(!dark)}>
          {dark ? <Sun /> : <Moon />}
        </Icon>
        {canRun && (
          <Icon label={t("运行预览", "Run Preview")} onClick={play}>
            <Play color="#42bf8b" />
          </Icon>
        )}
      </Header>
      <div className="workspace fill">
        {side && (
          <aside className="explore scroll">
            <div className="line">
              <b className="fill">{t("资源管理器", "Explorer")}</b>
              <Icon label={t("新建文件", "New File")} onClick={create}>
                <FilePlus2 />
              </Icon>
              <Icon
                label={t("打开文件夹", "Open Folder")}
                onClick={() => run(directory)}
              >
                <FolderOpen />
              </Icon>
            </div>
            <h3>{t("已打开", "Open Editors")}</h3>
            {all.map((d) => (
              <button
                key={d.id}
                className="rowFile"
                aria-pressed={d === current}
                onClick={() => activate(d)}
              >
                <FileCode2 />
                {d.name}
                {dirty(d) ? " •" : ""}
              </button>
            ))}
            {root ? (
              <>
                <h3>{base(root)}</h3>
                {tree.map((r) => (
                  <button
                    className="rowFile"
                    title={r.path}
                    key={r.path}
                    style={{ paddingLeft: 8 + 12 * r.depth }}
                    onClick={() => run(() => visit(r))}
                  >
                    {r.dir ? (
                      <>
                        {expanded.includes(r.path) ? (
                          <ChevronDown />
                        ) : (
                          <ChevronRight />
                        )}
                        <Folder />
                      </>
                    ) : (
                      <FileCode2 />
                    )}
                    {base(r.path)}
                  </button>
                ))}
              </>
            ) : (
              <div className="openFolder">
                <FolderOpen />
                <p>
                  {t(
                    "打开本地项目，浏览文件与目录。",
                    "Open a local folder to browse files and directories.",
                  )}
                </p>
                <button onClick={() => run(directory)}>
                  {t("打开文件夹", "Open Folder")}
                </button>
              </div>
            )}
            <div className="shortcuts">
              <button onClick={quick}>
                <Command />
                {t("命令面板", "Command Palette")}
              </button>
              <button onClick={() => setBottom("terminal")}>
                <TerminalSquare />
                {t("集成终端", "Terminal")}
              </button>
            </div>
          </aside>
        )}
        <main className="editStack fill">
          <div className="docTabs">
            {all.map((d) => (
              <div key={d.id} className={d === current ? "activeDoc" : ""}>
                <button onClick={() => activate(d)} title={d.path || d.name}>
                  <FileCode2 />
                  {d.name}
                  {dirty(d) ? " •" : ""}
                </button>
                <Icon
                  label={t("关闭 ", "Close ") + d.name}
                  onClick={() => close(d)}
                >
                  <X />
                </Icon>
              </div>
            ))}
            <Icon label={t("新增标签", "New Tab")} onClick={create}>
              <Plus />
            </Icon>
          </div>
          <div className="crumb line">
            <Files />
            {root && isInside(current.path ?? "", root)
              ? current
                  .path!.slice(root.replace(/[\\/]+$/, "").length + 1)
                  .split(/[\\/]/)
                  .join("  /  ")
              : current.name}
            <span className="fill" />
            <Icon
              label={t("查找和替换", "Find and Replace")}
              onClick={() => openSearchPanel(view.current!)}
            >
              <Search />
            </Icon>
          </div>
          <div ref={host} className="editorHost fill" />
          {bottom && (
            <section className="bottomPanel">
              <div className="line">
                <button
                  aria-pressed={bottom === "terminal"}
                  onClick={() => setBottom("terminal")}
                >
                  {t("终端", "Terminal")}
                </button>
                <button
                  aria-pressed={bottom === "output"}
                  onClick={() => setBottom("output")}
                >
                  {t("输出", "Output")}
                </button>
                <span className="fill" />
                <Icon
                  label={t("关闭面板", "Close Panel")}
                  onClick={() => setBottom("")}
                >
                  <X />
                </Icon>
              </div>
              <div
                style={{
                  display: bottom === "terminal" ? "flex" : "none",
                  flex: 1,
                  minHeight: 0,
                }}
              >
                <ConsolePane cwd={root} />
              </div>
              {bottom === "output" && (
                <iframe
                  sandbox="allow-scripts"
                  title={t("运行结果", "Run Output")}
                  srcDoc={preview}
                />
              )}
            </section>
          )}
        </main>
      </div>
      <footer className="line">
        <button onClick={() => setBottom(bottom ? "" : "terminal")}>
          <SquareTerminal />
          {t("面板", "Panel")}
        </button>
        {saving
          ? t("保存中…", "Saving…")
          : dirty(current)
            ? t("未保存", "Unsaved")
            : current.path || current.handle
              ? t("已保存", "Saved")
              : t("就绪", "Ready")}
        <span className="fill" />
        <button onClick={() => gotoLine(view.current!)}>
          {t(
            `行 ${line.number}，列 ${pos - line.from + 1}`,
            `Ln ${line.number}, Col ${pos - line.from + 1}`,
          )}
        </button>
        <span>{current.crlf ? "CRLF" : "LF"} · UTF-8</span>
        <button
          onClick={() => setWrap(!wrap)}
          aria-pressed={wrap}
          title={t("自动换行", "Word Wrap")}
        >
          <WrapText />
        </button>
        {syntax}
      </footer>
      {palette && (
        <Dialog
          title={t("文件与命令", "Files & Commands")}
          close={() => show(false)}
        >
          <input
            autoFocus
            placeholder={t("输入文件名或命令…", "Type a file name or command…")}
            value={query}
            onChange={(e) => {
              filter(e.target.value);
              point(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && options[index]) {
                show(false);
                options[index][1]();
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const i = Math.max(
                  0,
                  Math.min(
                    options.length - 1,
                    index + (e.key === "ArrowDown" ? 1 : -1),
                  ),
                );
                point(i);
                document
                  .querySelectorAll(".choices button")
                  [i]?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
          <div className="choices scroll">
            {!options.length &&
              t("没有匹配的文件或命令", "No matching files or commands")}
            {options.map(([name, act, key], i) => (
              <button
                key={i}
                aria-pressed={index === i}
                onClick={() => {
                  show(false);
                  act();
                }}
              >
                {name}
                <span className="fill" />
                <kbd>{key}</kbd>
              </button>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
mount("code", Code);
