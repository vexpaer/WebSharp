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
import { autoConnect, connect, type Session } from "@websharp/sdk";
import { get, set } from "idb-keyval";
import {
  Sparkles,
  Code2,
  Clapperboard,
  FileText,
  Presentation,
  PenTool,
  BookMarked,
  Check,
  ChevronDown,
  X,
  Plug,
  FolderOpen,
  Undo2,
  Redo2,
  Download,
  Globe,
} from "lucide-react";
import { L, useLang, type LangPref } from "./i18n";
import "./studio.css";

export const apps = {
  code: ["代码", "Code", Code2, "#5283d5"],
  agent: ["Agent", "Agent", Sparkles, "#272729"],
  illustrator: ["矢量绘图", "Illustrator", PenTool, "#e87a1e"],
  prompts: ["提示词本", "Prompts", BookMarked, "#7c5cf6"],
  video: ["剪辑", "Video", Clapperboard, "#008979"],
  word: ["文稿", "Word", FileText, "#0068d8"],
  ppt: ["演示", "Slides", Presentation, "#da582d"],
} as const;
export type App = keyof typeof apps;

export function appLabel(app: App, lang?: "zh" | "en"): string {
  const entry = apps[app];
  if (lang) return lang === "zh" ? entry[0] : entry[1];
  return L(entry[0], entry[1]);
}

export const uid = () => crypto.randomUUID();

export function errorText(e: unknown) {
  if (!(e instanceof Error)) return String(e);
  if ("code" in e) {
    switch (e.code) {
      case "NOT_CONNECTED":
      case "HOST_MISSING":
        return L(
          "无法连接本机服务。请重新运行「快速启动」，或检查 Web# 扩展是否已启用。",
          "Cannot connect to local runtime. Restart Web# host or check that the Web# extension is enabled.",
        );
      case "INACTIVE_TAB":
      case "USER_GESTURE_REQUIRED":
        return L(
          "请回到当前页面，再点一次。",
          "Return to this tab and click again.",
        );
      case "DENIED":
        return L(
          "未获许可。你可以在 Web# 管理中心查看网站权限。",
          "Permission denied. Check site permissions in the Web# Dashboard.",
        );
      case "SANDBOX_RESTRICTED":
        return L(
          "当前运行于 OS 沙箱模式，已拦截宿主机绝对路径访问。如需放开，请在 Web# 扩展管理中心手动切换为「无沙箱」。",
          'Running in OS Sandbox mode; host absolute path access is blocked. Switch to "Unsandboxed" manually in the Web# Dashboard if needed.',
        );
      case "BUSY":
        return L(
          "请先完成正在进行的操作。",
          "Please finish the ongoing operation first.",
        );
      case "REVOKED":
      case "SESSION_EXPIRED":
        return L(
          "本次访问已结束，请重新连接或选择文件。",
          "This session has ended. Please reconnect or re-select files.",
        );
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
  className,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useLang();
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    el.current?.showModal();
  }, []);
  return (
    <dialog
      ref={el}
      className={className}
      onCancel={close}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
    >
      <div className="dialogBody">
        <div className="line">
          <h2>{title}</h2>
          <span className="fill" />
          <Icon label={t("关闭", "Close")} onClick={close}>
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
  ariaLabel,
}: {
  label: ReactNode;
  children: ReactNode;
  side?: string;
  ariaLabel?: string;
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
      <button
        type="button"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => toggle(!open)}
      >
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
    const { lang, t } = useLang();
    const [rt, session] = useState<Session>(),
      [mode, access] = useState(""),
      [sandboxMode, setSandboxMode] = useState<"sandbox" | "unsandboxed" | "">(
        "",
      ),
      [platform, setPlatform] = useState(""),
      [text, notice] = useState(""),
      [modal, settings] = useState(false),
      [busy, wait] = useState(false);

    useEffect(() => {
      document.title = appLabel(app, lang) + " · Web#";
    }, [lang]);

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
          <Dialog
            close={() => settings(false)}
            title={t("Web# 本地连接", "Web# Local Connection")}
          >
            <p>
              {rt
                ? t(
                    `已连接 · ${mode} · ${sandboxMode === "unsandboxed" ? "无沙箱" : "OS 沙箱"}${platform ? " · " + platform : ""}`,
                    `Connected · ${mode} · ${sandboxMode === "unsandboxed" ? "Unsandboxed" : "OS Sandbox"}${platform ? " · " + platform : ""}`,
                  )
                : location.protocol === "file:"
                  ? t(
                      "本地文件需要浏览器允许 Web# 扩展访问文件网址。也可从「快速启动」打开测试应用。",
                      "Local files require enabling 'Allow access to file URLs' in the Web# extension details.",
                    )
                  : t(
                      "页面会自动连接。若未连接，请检查 Web# 扩展和本机服务，或在扩展中查看此站点是否被阻止。",
                      "Pages connect automatically. If disconnected, check the Web# extension and local host, or verify this site is not blocked.",
                    )}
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
              {busy
                ? t("连接中…", "Connecting…")
                : rt
                  ? t("断开连接", "Disconnect")
                  : t("连接 Web#", "Connect Web#")}
            </button>
          </Dialog>
        )}
      </Context.Provider>
    );
  }
  document.title = appLabel(app) + " · Web#";
  document.documentElement.style.setProperty("--accent", apps[app][3]);
  document.body.classList.add(app);
  createRoot(document.getElementById("root")!).render(<Root />);
}

export function LanguageMenu() {
  const { pref, setPref, t } = useLang();
  const options: [LangPref, string][] = [
    ["auto", t("跟随系统", "System Auto")],
    ["zh", "简体中文"],
    ["en", "English"],
  ];
  return (
    <Menu
      ariaLabel={t("语言", "Language")}
      label={
        <span className="langBtn line" title={t("切换语言", "Language")}>
          <Globe />
        </span>
      }
    >
      {options.map(([k, label]) => (
        <button key={k} type="button" onClick={() => setPref(k)}>
          <span className="fill" style={{ textAlign: "left" }}>
            {label}
          </span>
          {pref === k && <Check />}
        </button>
      ))}
    </Menu>
  );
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
  const { app, rt, settings } = useApp();
  const { lang, t } = useLang();
  const Logo = apps[app][2];
  const name = appLabel(app, lang);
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
          const Glyph = apps[k][2];
          const color = apps[k][3];
          return (
            <a key={k} href={k + ".html"}>
              <Glyph color={color} />
              {appLabel(k, lang)}
              {k === app && <Check />}
            </a>
          );
        })}
      </Menu>
      {leading}
      <div className="headline">
        {title !== undefined && (
          <input
            aria-label={t("项目名称", "Project name")}
            placeholder={t("未命名", "Untitled")}
            value={title}
            onChange={(e) => rename?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        )}
      </div>
      <div className="line rightBar">
        <LanguageMenu />
        <button
          className="connect"
          title={t("Web# 本地连接", "Web# Local Connection")}
          onClick={settings}
        >
          <Plug />
          <span>
            {rt ? t("已连接", "Connected") : t("本地连接", "Connect")}
          </span>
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
  const { t } = useLang();
  return (
    <div className="line history">
      <Icon label={t("撤销", "Undo")} disabled={!h.canUndo} onClick={h.undo}>
        <Undo2 />
      </Icon>
      <Icon label={t("重做", "Redo")} disabled={!h.canRedo} onClick={h.redo}>
        <Redo2 />
      </Icon>
    </div>
  );
}

export function useProject<T>(key: string, initial: () => T) {
  const { notice } = useApp();
  const { lang } = useLang();
  const [data, update] = useState<T>(initial),
    [ready, loaded] = useState(false),
    [statusKey, setStatusKey] = useState<
      "loading" | "saved" | "saving" | "failed"
    >("loading");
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
      .catch(() =>
        notice(
          L(
            "无法读取草稿，请及时导出",
            "Could not load local draft; please export regularly",
          ),
        ),
      )
      .finally(() => {
        setStatusKey("saved");
        loaded(true);
      });
  }, []);
  useEffect(() => {
    if (!ready || !dirty.current) return;
    setStatusKey("saving");
    const write = () => {
      if (!dirty.current) return;
      dirty.current = false;
      void set(key, data)
        .then(() => setStatusKey("saved"))
        .catch(() => setStatusKey("failed"));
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
  const status =
    statusKey === "loading"
      ? lang === "zh"
        ? "正在恢复…"
        : "Restoring…"
      : statusKey === "saving"
        ? lang === "zh"
          ? "保存中…"
          : "Saving…"
        : statusKey === "failed"
          ? lang === "zh"
            ? "草稿保存失败，请导出"
            : "Draft save failed; please export"
          : lang === "zh"
            ? "已存于此设备"
            : "Saved on this device";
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
    statusKey,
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
  return new File(
    [blob],
    ref.path?.split(/[\\/]/).pop() || L("本地文件", "Local file"),
  );
}

export async function saveNative(rt: Session, blob: Blob, name: string) {
  const dir = await rt.fs.select({ kind: "directory", access: "create" });
  if (!dir.path || /[<>:"/\\|?*]/.test(name))
    throw Error(L("请使用有效的文件名", "Please use a valid filename"));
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
  const { t } = useLang();
  return (
    <Menu
      side="left"
      label={
        <>
          {t("文件", "File")}
          <ChevronDown />
        </>
      }
    >
      <button onClick={reset}>{t("新建空白项目", "New Blank Project")}</button>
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
        {t("打开文件…", "Open File…")}
      </button>
      {rt && (
        <button
          onClick={() =>
            run(pickNative ?? (async () => open(await nativeFile(rt))))
          }
        >
          {t("通过 Web# 打开…", "Open via Web#…")}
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
  const { t } = useLang();
  return (
    <Menu
      label={
        <span className="primary line">
          <Download />
          {t("导出", "Export")}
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
        Object.entries(items).map(([name, build]) => {
          const ext = name.split(".").pop()?.toUpperCase();
          return (
            <button
              key={name}
              onClick={() =>
                run(async () => {
                  await saveNative(rt, await build(), name);
                  notice(t("已写入所选目录", "Saved to selected folder"));
                })
              }
            >
              {t(`保存 ${ext} 到本地…`, `Save ${ext} to Disk…`)}
            </button>
          );
        })}
    </Menu>
  );
}
