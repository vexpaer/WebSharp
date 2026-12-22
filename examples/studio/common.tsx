import {
  useState,
  useEffect,
  useRef,
  createContext,
  useContext,
  type ReactNode,
  type ComponentType,
} from "react";
import { createRoot } from "react-dom/client";
import { autoConnect, connect, type Session } from "@positron/sdk";
import { get, set } from "idb-keyval";
import {
  Sparkles,
  Code2,
  Clapperboard,
  FileText,
  Presentation,
  Check,
  ChevronDown,
  X,
  Plug,
  FolderOpen,
  Undo2,
  Redo2,
  Download,
} from "lucide-react";
import "./studio.css";
export const apps = {
  code: ["代码", Code2, "#5283d5"],
  agent: ["Agent", Sparkles, "#272729"],
  video: ["剪辑", Clapperboard, "#008979"],
  word: ["文稿", FileText, "#0068d8"],
  ppt: ["演示", Presentation, "#da582d"],
} as const;
export type App = keyof typeof apps;
export const uid = () => crypto.randomUUID();
export function errorText(e: unknown) {
  if (!(e instanceof Error)) return String(e);
  if ("code" in e) {
    switch (e.code) {
      case "NOT_CONNECTED":
      case "HOST_MISSING":
        return "无法连接本机服务。请重新运行「快速启动」，或检查 Web# 扩展是否已启用。";
      case "INACTIVE_TAB":
      case "USER_GESTURE_REQUIRED":
        return "请回到当前页面，再点一次。";
      case "DENIED":
        return "未获许可。你可以在 Web# 管理中心查看网站权限。";
      case "SANDBOX_RESTRICTED":
        return "当前运行于 OS 沙箱模式，已拦截宿主机绝对路径访问。如需放开，请在 Web# 扩展管理中心手动切换为「无沙箱」。";
      case "BUSY":
        return "请先完成正在进行的操作。";
      case "REVOKED":
      case "SESSION_EXPIRED":
        return "本次访问已结束，请重新连接或选择文件。";
    }
  }
  return e.message;
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function dataURL(f: Blob) {
  return new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = no;
    r.readAsDataURL(f);
  });
}
export function choose(accept: string, multi = false) {
  return new Promise<File[]>((ok) => {
    const el = document.createElement("input");
    el.type = "file";
    el.multiple = multi;
    el.accept = accept;
    el.onchange = () => ok(Array.from(el.files || []));
    el.oncancel = () => ok([]);
    el.click();
  });
}
export function Icon({
  label,
  children,
  active,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon"
      aria-pressed={active}
      title={label}
      aria-label={label}
      {...props}
    >
      {children}
    </button>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    el.current?.showModal();
  }, []);
  return (
    <dialog
      ref={el}
      onCancel={close}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
    >
      <div className="dialogBody">
        <div className="line">
          <h2>{title}</h2>
          <span className="fill" />
          <Icon label="关闭" onClick={close}>
            <X />
          </Icon>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Menu({
  label,
  children,
  side = "right",
}: {
  label: ReactNode;
  children: ReactNode;
  side?: string;
}) {
  const [open, toggle] = useState(false),
    ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) toggle(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") toggle(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button aria-expanded={open} onClick={() => toggle(!open)}>
        {label}
      </button>
      {open && (
        <div className={"drop " + side} onClick={() => toggle(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
type Runtime = {
  rt?: Session;
  mode: string;
  sandboxMode: "sandbox" | "unsandboxed" | "";
  platform: string;
  notice: (text: string) => void;
  run: (f: () => Promise<unknown>) => void;
  app: App;
  settings: () => void;
};
const Context = createContext<Runtime>(null!);
export const useApp = () => useContext(Context);
export function mount(app: App, View: ComponentType) {
  function Root() {
    const [rt, session] = useState<Session>(),
      [mode, access] = useState(""),
      [sandboxMode, setSandboxMode] = useState<"sandbox" | "unsandboxed" | "">(
        "",
      ),
      [platform, setPlatform] = useState(""),
      [text, notice] = useState(""),
      [modal, settings] = useState(false),
      [busy, wait] = useState(false);
    useEffect(
      () =>
        autoConnect((s, level) => {
          session(s);
          access(level);
          if (!s) {
            setSandboxMode("");
            setPlatform("");
          } else {
            void s
              .info()
              .then((info) => {
                setSandboxMode(info.sandboxMode ?? "sandbox");
                setPlatform(info.platform ?? "");
              })
              .catch(() => {});
          }
        }),
      [],
    );
    useEffect(() => {
      if (text) {
        const id = setTimeout(() => notice(""), 5500);
        return () => clearTimeout(id);
      }
    }, [text]);
    const run = (fn: () => Promise<unknown>) => {
      fn().catch((e) => {
        if (e?.code === "CANCELLED") return;
        if (["SESSION_EXPIRED", "NOT_CONNECTED", "REVOKED"].includes(e?.code)) {
          session(undefined);
          setSandboxMode("");
          setPlatform("");
        }
        notice(errorText(e));
      });
    };
    return (
      <Context.Provider
        value={{
          app,
          rt,
          mode,
          sandboxMode,
          platform,
          notice,
          run,
          settings: () => settings(true),
        }}
      >
        <View />
        {text && (
          <button className="toast" role="status" onClick={() => notice("")}>
            {text} <X />
          </button>
        )}
        {modal && (
          <Dialog close={() => settings(false)} title="Web# 本地连接">
            <p>
              {rt
                ? `已连接 · ${mode} · ${sandboxMode === "unsandboxed" ? "无沙箱" : "OS 沙箱"}${platform ? " · " + platform : ""}`
                : location.protocol === "file:"
                  ? "本地文件需要浏览器允许 Web# 扩展访问文件网址。也可从「快速启动」打开测试应用。"
                  : "页面会自动连接。若未连接，请检查 Web# 扩展和本机服务，或在扩展中查看此站点是否被阻止。"}
            </p>
            <code style={{ overflowWrap: "anywhere" }}>
              {location.protocol === "file:"
                ? decodeURI(location.pathname)
                : location.origin}
            </code>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  wait(true);
                  try {
                    if (rt) {
                      await rt.disconnect();
                      session(undefined);
                      setSandboxMode("");
                      setPlatform("");
                    } else {
                      const s = await connect();
                      const info = await s.info();
                      access(info.mode);
                      setSandboxMode(info.sandboxMode ?? "sandbox");
                      setPlatform(info.platform ?? "");
                      session(s);
                    }
                    settings(false);
                  } catch (e) {
                    settings(false);
                    throw e;
                  } finally {
                    wait(false);
                  }
                })
              }
            >
              {busy ? "连接中…" : rt ? "断开连接" : "连接 Web#"}
            </button>
          </Dialog>
        )}
      </Context.Provider>
    );
  }
  document.title = apps[app][0] + " · Web#";
  document.documentElement.style.setProperty("--accent", apps[app][2]);
  document.body.classList.add(app);
  createRoot(document.getElementById("root")!).render(<Root />);
}
export function Header({
  title,
  rename,
  children,
  leading,
}: {
  title?: string;
  rename?: (s: string) => void;
  children?: ReactNode;
  leading?: ReactNode;
}) {
  const { app, rt, settings } = useApp(),
    [name, Logo] = apps[app];
  return (
    <header className="top">
      <Menu
        side="left"
        label={
          <>
            <Logo className="logo" />
            <b>{name}</b>
            <ChevronDown size={13} />
          </>
        }
      >
        {(Object.keys(apps) as App[]).map((k) => {
          const [label, Glyph, color] = apps[k];
          return (
            <a key={k} href={k + ".html"}>
              <Glyph color={color} />
              {label}
              {k === app && <Check />}
            </a>
          );
        })}
      </Menu>
      {leading}
      <div className="headline">
        {title !== undefined && (
          <input
            aria-label="项目名称"
            placeholder="未命名"
            value={title}
            onChange={(e) => rename?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        )}
      </div>
      <div className="line rightBar">
        <button className="connect" title="Web# 本地连接" onClick={settings}>
          <Plug />
          <span>{rt ? "已连接" : "本地连接"}</span>
          {rt && <i />}
        </button>
        {children}
      </div>
    </header>
  );
}
export function History({
  history: h,
}: {
  history: {
    canUndo: boolean;
    canRedo: boolean;
    undo: () => void;
    redo: () => void;
  };
}) {
  return (
    <div className="line history">
      <Icon label="撤销" disabled={!h.canUndo} onClick={h.undo}>
        <Undo2 />
      </Icon>
      <Icon label="重做" disabled={!h.canRedo} onClick={h.redo}>
        <Redo2 />
      </Icon>
    </div>
  );
}
export function useProject<T>(key: string, initial: () => T) {
  const { notice } = useApp();
  const [data, update] = useState<T>(initial),
    [ready, loaded] = useState(false),
    [status, save] = useState("正在恢复…");
  const prev = useRef<T[]>([]),
    next = useRef<T[]>([]),
    current = useRef(data),
    dirty = useRef(false);
  function apply(x: T, markDirty = true) {
    if (markDirty) dirty.current = true;
    current.current = x;
    update(x);
  }
  function change(x: T | ((t: T) => T), remember = true) {
    const before = current.current;
    const v = typeof x === "function" ? (x as (t: T) => T)(before) : x;
    if (remember) prev.current = [...prev.current.slice(-49), before];
    next.current = [];
    apply(v);
  }
  function undo() {
    if (prev.current.length) {
      next.current.push(current.current);
      apply(prev.current.pop()!);
    }
  }
  function redo() {
    if (next.current.length) {
      prev.current.push(current.current);
      apply(next.current.pop()!);
    }
  }
  useEffect(() => {
    get<T>(key)
      .then((v) => {
        if (v) apply(v, false);
      })
      .catch(() => notice("无法读取草稿，请及时导出"))
      .finally(() => {
        save("已存于此设备");
        loaded(true);
      });
  }, []);
  useEffect(() => {
    if (!ready || !dirty.current) return;
    save("保存中…");
    const write = () => {
      if (!dirty.current) return;
      dirty.current = false;
      void set(key, data)
        .then(() => save("已存于此设备"))
        .catch(() => save("草稿保存失败，请导出"));
    };
    const t = setTimeout(write, 360);
    window.addEventListener("pagehide", write);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pagehide", write);
    };
  }, [data, ready]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !editing(e) &&
        ["z", "y"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        if (e.shiftKey || e.key === "y") redo();
        else undo();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return {
    data,
    change,
    replace: (value: T) => {
      prev.current = [];
      next.current = [];
      apply(value);
    },
    ready,
    status,
    undo,
    redo,
    canUndo: !!prev.current.length,
    canRedo: !!next.current.length,
  };
}
export function editing(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t.isContentEditable || !!t.closest("input,textarea,select,dialog");
}
export async function nativeFile(rt: Session) {
  const ref = await rt.fs.select({ kind: "file", access: "read" });
  const blob = await new Response(await rt.fs.read(ref)).blob();
  return new File([blob], ref.path?.split(/[\\/]/).pop() || "本地文件");
}
export async function saveNative(rt: Session, blob: Blob, name: string) {
  const dir = await rt.fs.select({ kind: "directory", access: "create" });
  if (!dir.path || /[<>:"/\\|?*]/.test(name)) throw Error("请使用有效的文件名");
  const target = rt.fs.child(dir, name);
  await blob.stream().pipeTo(await rt.fs.write(target, { mode: "create" }));
}
export function Files({
  open,
  pick,
  pickNative,
  accept,
  reset,
  extra,
}: {
  open: (file: File) => Promise<void>;
  pick?: () => Promise<void>;
  pickNative?: () => Promise<void>;
  accept: string;
  reset: () => void;
  extra?: ReactNode;
}) {
  const { rt, run } = useApp();
  return (
    <Menu
      side="left"
      label={
        <>
          文件
          <ChevronDown />
        </>
      }
    >
      <button onClick={reset}>新建空白项目</button>
      <button
        onClick={() =>
          run(async () => {
            if (pick) return pick();
            const [file] = await choose(accept);
            if (file) await open(file);
          })
        }
      >
        <FolderOpen />
        打开文件…
      </button>
      {rt && (
        <button
          onClick={() =>
            run(pickNative ?? (async () => open(await nativeFile(rt))))
          }
        >
          通过 Web# 打开…
        </button>
      )}
      {extra}
    </Menu>
  );
}
export function Export({
  items,
}: {
  items: Record<string, () => Promise<Blob>>;
}) {
  const { rt, run, notice } = useApp();
  return (
    <Menu
      label={
        <span className="primary line">
          <Download />
          导出
        </span>
      }
    >
      {Object.entries(items).map(([name, build]) => (
        <button
          key={name}
          onClick={() => run(async () => download(await build(), name))}
        >
          {name.split(".").pop()?.toUpperCase()}
        </button>
      ))}
      {rt &&
        Object.entries(items).map(([name, build]) => (
          <button
            key={name}
            onClick={() =>
              run(async () => {
                await saveNative(rt, await build(), name);
                notice("已写入所选目录");
              })
            }
          >
            保存 {name.split(".").pop()?.toUpperCase()} 到本地…
          </button>
        ))}
    </Menu>
  );
}
