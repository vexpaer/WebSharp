import { useEffect, useRef, useState } from "react";
import {
  Activity,
  TriangleAlert,
  FileText,
  FolderOpen,
  FolderSearch,
  Globe,
  HardDrive,
  Monitor,
  ShieldAlert,
  SquareTerminal,
} from "lucide-react";
import { displaySite } from "./site";
import {
  categoryName,
  type PermissionGroup,
  type Translate,
} from "./categories";
import type { AppIdentity, LocalAccess } from "../web-sdk/types";

type Intent = {
  invalidSignature?: false;
  review?: { full: boolean };
  category: PermissionGroup;
  localAccess: LocalAccess;
  sensitive?: boolean;
  storageScope?: boolean;
  canRemember: boolean;
  background?: boolean;
  identity?: AppIdentity;
  origin: string;
  op: string;
  params: {
    ref?: { path?: string };
    from?: { path?: string };
    to?: { path?: string };
    command?: string;
    executable?: string | { root?: string; path?: string };
    shell?: string;
    io?: string;
    lifetime?: string;
    cwd?: string | { root?: string; path?: string };
    args?: string[];
    process?: Intent["params"];
    mode?: string;
    method?: string;
    url?: string;
    sha256?: string;
    recursive?: boolean;
    tool?: string;
  };
};
function formatExecutable(
  exe: string | { root?: string; path?: string } | undefined,
) {
  if (!exe) return undefined;
  if (typeof exe === "string") return exe;
  return exe.root ? `${exe.root}/${exe.path ?? ""}` : exe.path;
}
function description(
  { op, params, background, localAccess, storageScope }: Intent,
  t: Translate,
) {
  if (op === "access.global.request") {
    return {
      Icon: ShieldAlert,
      title: t(
        "Allow global access (disable sandbox)?",
        "允许全局访问（关闭沙箱）吗？",
      ),
      warning: t(
        "This site is requesting to leave sandbox isolation. Once approved, it can read and edit any file on your device, and any approved programs or terminals will run with your full system privileges.",
        "此网站申请关闭沙箱隔离。批准后，网站可访问和编辑此电脑上的任意文件，且已批准运行的程序和终端将以你的完整系统权限运行。",
      ),
      target: undefined,
    };
  }
  if (op === "fs.storage.request" || storageScope) {
    return {
      Icon: HardDrive,
      title: t(
        "Allow a sandboxed workspace folder?",
        "允许使用专属沙箱工作目录吗？",
      ),
      warning: t(
        "Web# will allocate an isolated workspace folder for this site to store and edit files. Other files on your device remain isolated.",
        "Web# 将为此网站分配独立的沙箱工作目录用于存储和编辑文件，不会接触你电脑上的其他文件。",
      ),
      target: undefined,
    };
  }
  if (op === "artifact.ensure") {
    const hash = params.sha256
      ? ` · SHA-256 ${params.sha256.slice(0, 12)}`
      : "";
    return {
      Icon: Globe,
      title: t(
        "Download and verify a local package?",
        "允许下载并校验此本地资源包吗？",
      ),
      target: (params.url ?? "") + hash,
    };
  }
  if (op === "artifact.remove" || op === "artifact.list") {
    return {
      Icon: FolderOpen,
      title:
        op === "artifact.remove"
          ? t("Remove a cached package?", "允许移除已缓存的本地资源包吗？")
          : t("View cached packages?", "允许查看已缓存的本地资源包吗？"),
      target: params.sha256
        ? `artifact:${params.sha256.slice(0, 12)}`
        : undefined,
    };
  }
  if (op === "network.open") {
    const method = params.method ?? "GET";
    return {
      Icon: Globe,
      title:
        method === "POST"
          ? t("Send data to this address?", "允许向此地址发送数据吗？")
          : method === "PUT" || method === "PATCH"
            ? t(
                "Update data at this address (" + method + ")?",
                "允许通过 " + method + " 更新此地址的数据吗？",
              )
            : method === "DELETE"
              ? t(
                  "Delete data at this address?",
                  "允许向此地址发送删除请求吗？",
                )
              : method === "HEAD"
                ? t(
                    "Check headers at this address?",
                    "允许检查此地址的响应头吗？",
                  )
                : t("Get data from this address?", "允许从此地址获取数据吗？"),
      target: params.url,
    };
  }
  if (op === "fs.watch.subscribe") {
    return {
      Icon: FolderSearch,
      title: params.recursive
        ? t(
            "Monitor this folder and subfolders?",
            "允许监控此文件夹和子文件夹的变化吗？",
          )
        : t("Monitor file changes?", "允许监控文件变化吗？"),
      target: params.ref?.path,
    };
  }
  const p = op === "service.launch" ? (params.process ?? {}) : params;
  const program =
    p.shell === "powershell"
      ? "PowerShell"
      : p.shell === "cmd"
        ? "CMD"
        : p.shell === "bash"
          ? "Bash"
          : p.shell === "wsl"
            ? "WSL"
            : p.shell === "zsh"
              ? "Zsh"
              : p.shell === "sh"
                ? "sh"
                : t("system", "系统");
  const target = params.ref?.path;
  const actions: Record<
    string,
    [title: string, path?: string, warning?: string]
  > = {
    "fs.list": [
      t("View the contents of this folder?", "允许查看文件列表吗？"),
      target,
    ],
    "fs.stat": [t("View file information?", "允许查看文件信息吗？"), target],
    "fs.open": [
      params.mode === "read"
        ? t("Open this file for reading?", "允许打开并读取这个文件吗？")
        : t(
            "Open this file for reading and editing?",
            "允许打开并读写这个文件吗？",
          ),
      target,
    ],
    "fs.read.open": [t("Read this file?", "允许读取这个文件吗？"), target],
    "fs.write.open": [
      params.mode === "create"
        ? t("Create a file?", "允许新建文件吗？")
        : params.mode === "replace"
          ? t("Replace this file?", "允许覆盖这个文件吗？")
          : t("Append to this file?", "允许追加文件内容吗？"),
      target,
    ],
    "fs.move": [
      t("Move this item?", "允许移动文件吗？"),
      [params.from?.path, params.to?.path].join(" → "),
      t("This may replace the destination.", "目标位置的同名文件可能被覆盖。"),
    ],
    "fs.mkdir": [t("Create a folder?", "允许新建文件夹吗？"), target],
    "fs.remove": [
      t("Delete this item?", "允许删除所选项目吗？"),
      target,
      params.recursive
        ? t(
            "This permanently deletes everything inside.",
            "其中的文件和子文件夹也会被删除，无法撤销。",
          )
        : t("This cannot be undone.", "此操作无法撤销。"),
    ],
    "system.snapshot": [
      t(
        "View CPU, memory and GPU usage?",
        "允许查看处理器、内存和显卡负载吗？",
      ),
    ],
    "environment.resolve": [
      t("Locate a program?", "允许查看这个程序的安装位置吗？"),
      p.tool,
    ],
    "environment.inspect": [
      t("View system and hardware information?", "允许查看系统与硬件信息吗？"),
    ],
  };
  if (op === "terminal.open")
    return {
      Icon: SquareTerminal,
      title: background
        ? t(
            "Run a " + program + " terminal in the background?",
            "允许在后台运行 " + program + " 终端吗？",
          )
        : t(
            "Use " + program + " terminal?",
            "允许使用 " + program + " 终端吗？",
          ),
      warning:
        t(
          localAccess === "global"
            ? "Global access is active: this terminal runs outside the sandbox with your full system privileges."
            : "The terminal runs in the site sandbox and is confined to the site's workspace and selected folders.",
          localAccess === "global"
            ? "当前处于全局访问模式：终端将在沙箱外运行，拥有你的完整系统权限。"
            : "终端在网站沙箱中运行，影响范围局限于工作目录和已选目录。",
        ) +
        (!background
          ? t(" Closing the page ends this terminal.", "关闭网页后终端结束。")
          : t(
              " The terminal may keep running after you close the page.",
              "关闭网页后终端仍可能运行。",
            )),
      target: typeof p.cwd === "string" ? p.cwd : undefined,
    };
  if (["process.shell", "process.spawn", "service.launch"].includes(op)) {
    const isShell = op === "process.shell";
    const title = isShell
      ? t(
          "Run a " + program + " command?",
          "允许用 " + program + " 运行命令吗？",
        )
      : t("Run a program?", "允许运行本机程序吗？");
    return {
      Icon: SquareTerminal,
      title: background
        ? isShell
          ? t(
              "Run a " + program + " command in the background?",
              "允许在后台运行 " + program + " 命令吗？",
            )
          : t("Run this program in the background?", "允许在后台运行此程序吗？")
        : title,
      warning:
        t(
          localAccess === "global"
            ? "Global access is active: this program runs outside the sandbox with your full system privileges."
            : "The program runs in the site sandbox and cannot affect files outside the site's workspace.",
          localAccess === "global"
            ? "当前处于全局访问模式：程序将在沙箱外运行，拥有你的完整系统权限。"
            : "程序在网站沙箱中运行，造成的影响不能超出网站的工作目录。",
        ) +
        (background
          ? t(
              " It can continue after you close the page.",
              "关页后仍可继续运行。",
            )
          : ""),
      target: isShell
        ? typeof p.cwd === "string"
          ? p.cwd
          : undefined
        : formatExecutable(p.executable),
    };
  }
  const task: Record<string, string> = {
    "job.list": t("View tasks?", "允许查看任务列表吗？"),
    "service.list": t("View services?", "允许查看服务列表吗？"),
    "job.wait": t(
      "Wait for this task to finish?",
      "允许等待任务结束并查看结果吗？",
    ),
    "job.output.open": t("Read task output?", "允许读取任务输出吗？"),
    "job.stop": t("Stop a task?", "允许结束任务吗？"),
    "service.stop": t("Stop a service?", "允许停止服务吗？"),
    "job.forget": t("Delete task history?", "允许删除任务记录吗？"),
    "job.input.open": t("Send input to a task?", "允许向任务输入内容吗？"),
    "job.closeStdin": t("Close task input?", "允许关闭任务输入吗？"),
    "service.channel.open": t(
      "Exchange data with a service?",
      "允许与本机服务交换数据吗？",
    ),
    "terminal.resize": t("Resize a terminal?", "允许调整终端大小吗？"),
  };
  const [title, path, warning] = actions[op] ?? [
    task[op] ??
      t("Access this site's task information?", "允许查看本站的任务信息吗？"),
  ];
  const Icon =
    op === "fs.list" || op === "fs.mkdir"
      ? FolderOpen
      : op.startsWith("fs.")
        ? FileText
        : actions[op]
          ? Monitor
          : Activity;
  return { Icon, title, warning, target: path };
}

const clean = (value: string) =>
  String(value).replace(
    /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,
    encodeURIComponent,
  );

const focusTitle = (title: HTMLHeadingElement | null) =>
  title?.focus({ preventScroll: true });

export function Consent() {
  const [intent, setIntent] = useState<
    Intent | { invalidSignature: true; origin: string }
  >();
  const [lang, language] = useState(
    navigator.language.startsWith("zh") ? "zh" : "en",
  );
  const t: Translate = (en, zh) => (lang === "zh" ? zh : en);
  const channel = useRef<chrome.runtime.Port | null>(null);
  useEffect(() => {
    void chrome.storage.local.get("lang").then((x) => {
      if (x.lang) language(x.lang);
    });
    const port = chrome.runtime.connect({ name: "websharp.decision" });
    channel.current = port;
    port.onMessage.addListener(setIntent);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      channel.current = null;
      setIntent(undefined);
      if (location.hash) window.close();
    });
    return () => port.disconnect();
  }, []);
  if (!intent)
    return (
      <main className="consent">
        <h1>Web#</h1>
      </main>
    );
  const answer = (value: string) => channel.current?.postMessage(value);
  if (intent.invalidSignature)
    return (
      <main className="consent" lang={lang}>
        <div className="request">
          <div className="symbol">
            <TriangleAlert size={22} />
          </div>
          <div>
            <b dir="ltr">{displaySite(intent.origin)}</b>
            <h1 tabIndex={-1} ref={focusTitle}>
              {t("Invalid signature", "应用签名无效")}
            </h1>
          </div>
        </div>
        <p className="warning">
          {t(
            "Connection blocked. Get a new copy from the publisher.",
            "已阻止连接。请从开发者处重新获取此文件。",
          )}
        </p>
        <button className="primary" onClick={() => answer("close")}>
          {t("Close", "关闭")}
        </button>
      </main>
    );
  const { op, origin, params, identity } = intent;
  const { title, warning, target, Icon } = description(intent, t);
  const p = op === "service.launch" ? (params.process ?? {}) : params;
  const shell =
    op === "process.shell" || op === "process.spawn" || op === "service.launch";
  const detail = shell
    ? (op === "process.shell"
        ? [p.command]
        : [
            formatExecutable(p.executable),
            ...(Array.isArray(p.args) ? p.args : []),
          ]
      )
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .map(clean)
        .join(" ")
    : "";
  if (intent.review) {
    const warning =
      identity?.mode === "https"
        ? t(
            "Scripts changed or could not be checked. Always trust lets future versions on this origin reuse existing permissions.",
            "脚本已变化或无法核验。始终信任将允许该来源的未来版本沿用已有权限。",
          )
        : t(
            "This file could not be verified. Its location matches a previous app.",
            "只能确认文件位置相同，无法核实当前内容。",
          );
    const category = categoryName(intent.category, t);
    const scope = [
      t(`This page requested ${category}.`, `本页正在申请「${category}」。`),
      intent.review.full &&
        t("The previous grant includes full access.", "原授权包括完全访问。"),
      intent.localAccess === "global" &&
        t(
          "Global access is active (sandbox disabled). Files and programs run with your system privileges.",
          "原授权已开启全局访问（关闭沙箱），文件和程序可用你的完整系统权限运行。",
        ),
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <main className="consent" lang={lang}>
        <div className="request">
          <div className="symbol">
            <TriangleAlert size={22} />
          </div>
          <div>
            <b dir="ltr">{displaySite(origin).replace(/^https:\/\//, "")}</b>
            <h1 tabIndex={-1} ref={focusTitle}>
              {identity?.mode === "https"
                ? t("Continue trusting this app?", "是否继续信任此应用？")
                : t("Identity uncertain. Keep permissions?", "身份存疑，沿用原有授权吗？")}
            </h1>
          </div>
        </div>
        <p className="warning">
          {warning} {scope}
        </p>
        <div className="choices">
          <button onClick={() => answer("keep")}>
            {identity?.mode === "https"
              ? t("Allow once", "本次允许")
              : t("Keep for page", "本页沿用")}
          </button>
          {identity?.mode === "https" ? (
            <button className="primary" onClick={() => answer("trust")}>
              {t("Always trust", "始终信任")}
            </button>
          ) : (
            <button className="primary" onClick={() => answer("fresh")}>
              {t("Ask again", "重新询问")}
            </button>
          )}
          <button className="decline" onClick={() => answer("reject")}>
            {t("Deny", "拒绝")}
          </button>
        </div>
      </main>
    );
  }
  const sensitive = !!intent.sensitive;
  return (
    <main
      className={"consent" + (sensitive ? " sensitive" : "")}
      lang={lang}
      aria-label={"Web# · " + categoryName(intent.category, t)}
    >
      <div className="request">
        <div className={"symbol" + (sensitive ? " symbol-warn" : "")}>
          <Icon size={22} strokeWidth={1.7} />
        </div>
        <div>
          <b dir="ltr">
            {identity?.mode === "signed"
              ? `${identity.appId} (${identity.fingerprint.slice(0, 8)}…)`
              : displaySite(origin).replace(/^https:\/\//, "")}
          </b>
          {sensitive && (
            <small className="sensitive-badge">
              {t("⚠️ Sensitive permission", "⚠️ 敏感权限")}
            </small>
          )}
          {identity &&
            identity.mode !== "https" &&
            identity.mode !== "unverified" && (
              <small className="identity-meta">
                {identity.mode === "signed"
                  ? t("Signed local app", "已签名本地应用")
                  : identity.mode === "unsigned" && identity.sha256
                    ? t(
                        "Unsigned local file · SHA-256 " +
                          identity.sha256.slice(0, 8),
                        "未签名本地文件 · SHA-256 " +
                          identity.sha256.slice(0, 8),
                      )
                    : t("Unsigned local file", "未签名本地文件")}
              </small>
            )}
          <h1 tabIndex={-1} ref={focusTitle}>
            {title}
          </h1>
        </div>
      </div>
      {identity?.mode === "unverified" && (
        <p className="warning">
          {t(
            "The file could not be verified. Only allow this request if you trust its source.",
            "文件身份存疑。仅在信任来源时允许本次操作。",
          )}
        </p>
      )}
      {identity?.mode === "unsigned" && identity.contentChanged && (
        <p className="warning identity-warn">
          {t(
            "This file has changed. Please review its request again.",
            "文件内容已更改，请重新确认权限。",
          )}
        </p>
      )}
      {(identity?.mode === "signed" || identity?.mode === "unsigned") &&
        identity.hasExternalScripts && (
          <p className="warning">
            {t(
              "This file references external scripts. Access is limited to this request.",
              "此文件引用了外部脚本，只能允许本次操作。",
            )}
          </p>
        )}
      {target && (
        <div dir="ltr" className="location">
          {clean(target)}
        </div>
      )}
      {warning && <p className="warning">{warning}</p>}
      {detail && (
        <details>
          <summary>{t("Review command", "查看将运行的命令")}</summary>
          <pre dir="ltr">{detail}</pre>
        </details>
      )}
      <div className="choices">
        <button className="primary" onClick={() => answer("once")}>
          {sensitive
            ? t("This session", "仅本次会话")
            : t("Only this time", "仅本次")}
        </button>
        {intent.canRemember && (
          <button onClick={() => answer("always")}>
            {t("Always", "始终允许")}
          </button>
        )}
        <button className="decline" onClick={() => answer("deny")}>
          {t("Deny", "拒绝")}
        </button>
      </div>
    </main>
  );
}
