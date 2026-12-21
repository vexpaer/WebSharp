import { useEffect, useState } from "react";
import { siteKey, displaySite } from "./site";
import { createRoot } from "react-dom/client";
import {
  Settings,
  Globe,
  Activity,
  ArrowUpRight,
  Shield,
  Zap,
  Circle,
  CheckCircle2,
  Terminal,
  ChevronRight,
} from "lucide-react";
import "../ui/style.css";
import type { SystemSnapshot, JobInfo } from "../web-sdk/types";
type Grant = {
  origin: string;
  mode: string;
  remember: boolean;
  createdAt: string;
  rules?: Record<string, { op: string; decision: string; at: string }>;
};
type Status = {
  snapshot: SystemSnapshot;
  version: string;
  grants: Grant[];
  jobs: (JobInfo & { origin: string; executable: string; terminal: boolean })[];
  sessions: number;
};
const popup = location.pathname === "/popup.html",
  trust = location.pathname === "/trust.html",
  key = location.hash.slice(1);
async function ask(op: string, data: object = {}) {
  const m = await chrome.runtime.sendMessage({ op, ...data });
  if (!m?.ok) throw Error(m?.error ?? "NOT_CONNECTED");
  return m.result;
}
const dashboard = (tab = "Applications") =>
  chrome.tabs.create({ url: "dashboard.html#" + tab });
function App() {
  const [status, set] = useState<Status>(),
    [tab, setTab] = useState(key || "Applications"),
    [origin, site] = useState(""),
    [intent, setIntent] = useState<{ op: string; params: unknown }>(),
    [address, addressChange] = useState(""),
    [error, fail] = useState(""),
    [offline, lost] = useState(""),
    [busy, lock] = useState(false),
    [theme, appearance] = useState("normal"),
    [lang, language] = useState(
      navigator.language.startsWith("zh") ? "zh" : "en",
    ),
    [logs, show] = useState(""),
    [query, filter] = useState("");
  const t = (en: string, zh: string) => (lang === "zh" ? zh : en);
  function run(action: () => Promise<unknown>) {
    lock(true);
    fail("");
    action()
      .catch((e) => fail(e.message))
      .finally(() => lock(false));
  }
  async function refresh() {
    try {
      set(await ask("admin.status"));
      lost("");
    } catch (e) {
      set(undefined);
      lost((e as Error).message);
    }
  }
  useEffect(() => {
    chrome.storage.local.get(["theme", "lang"]).then((x) => {
      appearance(x.theme ?? "normal");
      if (x.lang) language(x.lang);
    });
    if (trust) {
      addEventListener("keydown", (e) => {
        if (e.key === "Escape") window.close();
      });
      run(async () => {
        const info = await ask("intent", { key });
        site(info.origin);
        setIntent(info);
      });
      return;
    }
    if (popup)
      chrome.tabs.query({ active: true, currentWindow: true }).then(([a]) => {
        if (a && !a.incognito && siteKey(a.url)) {
          site(siteKey(a.url));
        }
      });
    let pending = false;
    const poll = async () => {
      if (!document.hidden && !pending) {
        pending = true;
        await refresh();
        pending = false;
      }
    };
    poll();
    const i = setInterval(poll, 1000);
    return () => clearInterval(i);
  }, []);
  useEffect(() => {
    document.documentElement.style.colorScheme =
      theme === "normal" ? "light dark" : theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);
  const local = origin.startsWith("file:");
  const grant = status?.grants.find((g) => g.origin === origin);
  const active =
    status?.jobs.filter((j) =>
      ["running", "starting", "stopping"].includes(j.state),
    ) ?? [];
  const metrics = status?.snapshot;
  const gpu = metrics?.gpu[0];
  const alert = error && (
    <p role="alert" className="danger">
      {error}
    </p>
  );
  const logo = <img alt="" width="48" src="icon128.png" />;

  function setMode(origin: string, mode: string) {
    if (!origin) return;
    if (
      mode === "full" &&
      !confirm(
        displaySite(origin) +
          "\n\n" +
          t(
            "Full access lets all scripts at this address execute commands and modify local files without further prompts, including after a restart. Continue?",
            "完全访问允许此地址的所有脚本执行命令和修改文件，以后无需确认，重启后仍然有效。是否继续？",
          ),
      )
    )
      return;
    run(async () => {
      await ask("mode", { origin, mode });
      addressChange("");
      await refresh();
    });
  }
  function selector(origin: string, mode?: string) {
    return (
      <select
        disabled={busy || !status || !origin}
        aria-label={t("Access level", "权限模式")}
        value={mode ?? ""}
        onChange={(e) => setMode(origin, e.target.value)}
      >
        {!mode && (
          <option disabled value="">
            {t("Ask on first use", "首次询问")}
          </option>
        )}
        {mode === "limited" && (
          <option disabled value="limited">
            {t("Read only", "只读")}
          </option>
        )}
        <option value="basic">{t("Basic", "基础权限")}</option>
        <option value="full">{t("Full access", "完全访问")}</option>
        <option value="blocked">{t("Blocked", "已拒绝")}</option>
      </select>
    );
  }
  if (trust) {
    const connecting = !intent || intent.op === "session.open";
    const labels: Record<string, string> = {
      "process.spawn": "运行程序",
      "process.shell": "执行命令",
      "terminal.open": "启动交互终端",
      "service.launch": "启动本机服务",
      "fs.select": "打开文件选择器",
      "fs.stat": "查看文件信息",
      "fs.list": "列出目录",
      "fs.read.open": "读取文件",
      "fs.write.open": "写入文件",
      "fs.remove": "删除文件或目录",
      "fs.move": "移动文件或目录",
      "fs.mkdir": "创建目录",
      "fs.watch.subscribe": "监听文件变化",
      "system.snapshot": "读取硬件使用情况",
      "environment.inspect": "读取系统环境",
      "environment.resolve": "查找本机程序",
      "job.list": "读取任务列表",
      "job.output.open": "读取任务输出",
      "job.stop": "停止任务",
      "job.input.open": "向任务写入数据",
    };
    const op = intent?.op ?? "";
    const answer = (decision: string) =>
      run(async () => {
        await ask("answer", { key, decision });
        window.close();
      });
    return (
      <main className="trust">
        <div>
          {logo}
          <h1>
            {connecting
              ? t(
                  "Allow this page to use Positron?",
                  "允许此网页使用 Positron？",
                )
              : t(
                  "Allow this operation?",
                  "允许" + (labels[op] ?? "此操作") + "？",
                )}
          </h1>
        </div>
        <section className="card">
          <b dir="ltr">{displaySite(origin)}</b>
          {connecting ? (
            <p>
              {t(
                "Basic access connects automatically on future visits. Files and commands require separate permission.",
                "允许后将自动连接。访问文件、运行程序等操作仍会单独询问。",
              )}
            </p>
          ) : (
            <>
              <small>{op}</small>
              <pre dir="ltr">
                {JSON.stringify(intent.params ?? {}, null, 2).replace(
                  /[\u202a-\u202e\u2066-\u2069]/g,
                  (c) => encodeURIComponent(c),
                )}
              </pre>
              {[
                "process.spawn",
                "process.shell",
                "terminal.open",
                "service.launch",
              ].includes(op) && (
                <b className="danger">
                  {t(
                    "This process can access your computer, including files and network. Approval includes its input and output.",
                    "程序能以你的身份访问文件和网络。授权包含本次任务的输入、输出和控制。",
                  )}
                </b>
              )}
            </>
          )}
          <small>
            {connecting
              ? t(
                  "You can change this later in Applications.",
                  "可在扩展的应用设置中更改。",
                )
              : t(
                  "Always and deny remember this operation with these exact parameters.",
                  "始终及拒绝仅记住当前操作和相同参数，可在应用设置中重置。",
                )}
          </small>
        </section>
        {alert}
        <div className="choices">
          {!connecting && (
            <button
              className="primary"
              disabled={!intent || busy}
              onClick={() => answer("once")}
            >
              {t("Only this time", "仅本次")}
            </button>
          )}
          <button
            disabled={!intent || busy}
            className={connecting ? "primary" : ""}
            onClick={() => answer("always")}
          >
            {connecting ? t("Allow access", "允许") : t("Always", "始终")}
          </button>
          <button
            className="danger"
            disabled={!intent || busy}
            onClick={() => answer("deny")}
          >
            {t("Deny", "拒绝")}
          </button>
        </div>
      </main>
    );
  }
  return (
    <main className={popup ? "popup" : ""}>
      <header>
        {logo}
        <div>
          <h1>Positron</h1>
          <small>Runtime {status?.version ?? "—"} · Windows x64</small>
        </div>
        {popup ? (
          <button
            className="icon"
            aria-label="Settings"
            onClick={() => dashboard("Settings")}
          >
            <Settings />
          </button>
        ) : (
          <small>
            {status?.sessions ?? "—"} {t("sessions", "个会话")}
          </small>
        )}
      </header>
      <div className="row">
        <b className={status ? "good" : "muted"}>
          ●{" "}
          {status
            ? t("Runtime connected", "运行时已连接")
            : offline
              ? t("Runtime disconnected", "运行时未连接")
              : t("Checking runtime…", "检测中…")}
        </b>
        {status ? (
          <button
            onClick={() =>
              run(async () => {
                if (
                  confirm(
                    t(
                      "Disconnect web sessions? Persistent tasks will continue.",
                      "断开网页会话？持久任务会继续运行。",
                    ),
                  )
                )
                  await ask("disconnect");
              })
            }
          >
            {t("Disconnect", "断开连接")}
          </button>
        ) : (
          <button onClick={refresh}>{t("Retry", "重试")}</button>
        )}
      </div>
      {offline && (
        <section className="card">
          <b>Setup · {offline}</b>
          <p>
            {t(
              "Run Install.ps1 with this extension ID. Start the installed supervisor, then retry.",
              "用以下扩展 ID 运行 Install.ps1，启动已安装的 supervisor 后重试。",
            )}
          </p>
          <code>{chrome.runtime.id}</code>
        </section>
      )}
      {alert}
      {popup && (
        <section>
          <h3>{t("Current website", "当前网站")}</h3>
          <div className="row card">
            <span className="tile">
              <Globe size={20} />
            </span>
            <div className="grow">
              <b>
                {displaySite(origin) ||
                  t(
                    "Open local HTML or HTTPS",
                    "请打开本地 HTML 或 HTTPS 网页",
                  )}
              </b>
              <small>{t("Automatic connection", "自动连接")}</small>
            </div>
            {selector(origin, grant?.mode)}
          </div>
          {(local || !origin) && (
            <small>
              {t(
                "For local HTML, enable access to file URLs in the extension details.",
                "使用本地 HTML 时，请在扩展详情中开启「允许访问文件网址」。",
              )}
            </small>
          )}
        </section>
      )}
      <section>
        <div className="row">
          <h3>{t("Local resources", "本机资源")}</h3>
          <small>
            {metrics ? new Date(metrics.timestamp).toLocaleTimeString() : "—"}
          </small>
        </div>
        <div className="metrics">
          {[
            metrics?.cpu.usage,
            gpu?.engineUtilization,
            metrics
              ? (100 * Number(metrics.memory.usedBytes)) /
                Number(metrics.memory.totalBytes)
              : null,
          ].map((n, i) => (
            <div className="metric" key={i}>
              <small>{["CPU", "GPU", "RAM"][i]}</small>
              <strong>{n == null ? "—" : Math.round(n) + "%"}</strong>
              {n == null ? (
                <small>{t("Unavailable", "暂无数据")}</small>
              ) : (
                <div className="track">
                  <div style={{ width: n + "%" }} />
                </div>
              )}
            </div>
          ))}
        </div>
        {!popup &&
          metrics?.gpu.map((g) => (
            <small key={g.name}>
              {g.name} · {g.engineUtilization}%
            </small>
          ))}
      </section>
      {popup ? (
        <>
          <button className="row card" onClick={() => dashboard("Processes")}>
            <Activity />
            <span className="grow">
              {status
                ? active.length + " " + t("active processes", "个活动进程")
                : "—"}
            </span>
            <ChevronRight />
          </button>
          <button className="primary" onClick={() => dashboard()}>
            {t("Open dashboard", "打开管理中心")}
            <ArrowUpRight />
          </button>
        </>
      ) : (
        <>
          <nav>
            {["Applications", "Processes", "Settings"].map((v, i) => (
              <button
                key={v}
                aria-pressed={tab === v}
                onClick={() => {
                  setTab(v);
                  show("");
                }}
              >
                {t(v, ["应用", "进程", "设置"][i])}
              </button>
            ))}
          </nav>
          {tab === "Applications" && (
            <section>
              {status && !status.grants.length && (
                <p className="card">
                  {t(
                    "Sites appear here after their first request.",
                    "网页首次请求连接后会显示在这里。",
                  )}
                </p>
              )}
              {status?.grants.map((g) => (
                <div className="row card" key={g.origin}>
                  <Globe />
                  <div className="grow">
                    <b>{displaySite(g.origin)}</b>
                    {Object.keys(g.rules ?? {}).length > 0 && (
                      <details>
                        <summary>
                          {t("Remembered rules", "已记住的权限")} ·{" "}
                          {Object.keys(g.rules ?? {}).length}
                        </summary>
                        {Object.entries(g.rules ?? {}).map(([key, r]) => (
                          <div className="row" key={key}>
                            <small>
                              {r.op} ·{" "}
                              {r.decision === "always"
                                ? t("Always", "始终")
                                : t("Deny", "拒绝")}{" "}
                              · {new Date(r.at).toLocaleString()}
                            </small>
                            <button
                              onClick={() =>
                                run(async () => {
                                  await ask("reset", { origin: g.origin, key });
                                  await refresh();
                                })
                              }
                            >
                              {t("Reset", "重置")}
                            </button>
                          </div>
                        ))}
                      </details>
                    )}
                    <small>
                      {g.mode} ·{" "}
                      {g.remember
                        ? t("Remembered", "持久")
                        : t("This document", "当前文档")}{" "}
                      · {new Date(g.createdAt).toLocaleString()}
                    </small>
                  </div>
                  {selector(g.origin, g.mode)}
                  {[false, true].map((stop) => (
                    <button
                      key={String(stop)}
                      className={stop ? "danger" : ""}
                      onClick={() =>
                        run(async () => {
                          if (
                            confirm(
                              g.origin +
                                " — " +
                                (stop
                                  ? t(
                                      "Revoke and force stop managed tasks?",
                                      "撤销并强制停止受管任务？",
                                    )
                                  : t("Revoke access?", "撤销授权？")),
                            )
                          ) {
                            await ask("revoke", { origin: g.origin, stop });
                            await refresh();
                          }
                        })
                      }
                    >
                      {stop
                        ? t("Revoke & stop", "撤销并停止")
                        : t("Revoke", "撤销")}
                    </button>
                  ))}
                </div>
              ))}
            </section>
          )}
          {tab === "Processes" && (
            <section>
              <input
                placeholder={t(
                  "Filter by site, ID or program",
                  "按网站、ID 或程序筛选",
                )}
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
              {status && !status.jobs.length && (
                <p>{t("No tasks yet", "暂无任务")}</p>
              )}
              {status?.jobs
                .filter((j) =>
                  JSON.stringify(j).toLowerCase().includes(query.toLowerCase()),
                )
                .map((j) => (
                  <div className="card row" key={j.id}>
                    <Terminal />
                    <div className="grow">
                      <b>
                        {j.executable} · {j.state}
                      </b>
                      <small>
                        {j.origin} · PID {j.pid} · {j.lifetime} ·{" "}
                        {j.exitCode ?? "—"}
                      </small>
                      <code>{j.id}</code>
                    </div>
                    <div className="actions">
                      {(j.terminal ? ["pty"] : ["stdout", "stderr"]).map(
                        (channel) => (
                          <button
                            key={channel}
                            onClick={() =>
                              run(async () =>
                                show(
                                  (
                                    await ask("admin.logs", {
                                      params: { id: j.id, channel },
                                    })
                                  ).text,
                                ),
                              )
                            }
                          >
                            {channel}
                          </button>
                        ),
                      )}
                      {active.includes(j) &&
                        [false, true].map((force) => (
                          <button
                            key={String(force)}
                            onClick={() =>
                              run(async () => {
                                if (
                                  !force ||
                                  confirm(
                                    t(
                                      "Force stop the process tree?",
                                      "强制停止进程树？",
                                    ),
                                  )
                                )
                                  await ask("admin.stop", {
                                    params: { id: j.id, force },
                                  });
                              })
                            }
                          >
                            {force
                              ? t("Force stop", "强制停止")
                              : t("Stop", "停止")}
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
              {logs && <pre>{logs}</pre>}
            </section>
          )}
          {tab === "Settings" && (
            <section className="card">
              <h2>{t("Website permissions", "网页权限")}</h2>
              <div className="row">
                <input
                  className="grow"
                  placeholder="https://…  /  file:///C:/…/demo.html"
                  value={address}
                  onChange={(e) => addressChange(e.target.value)}
                />
                {selector(
                  siteKey(address),
                  status?.grants.find((g) => g.origin === siteKey(address))
                    ?.mode,
                )}
              </div>
              <small>
                {displaySite(siteKey(address)) ||
                  t(
                    "Enter an HTTPS address or a local HTML URL. Manage existing rules under Applications.",
                    "填写 HTTPS 地址或本地 HTML 的文件网址。在「应用」中可管理已保存的权限。",
                  )}
              </small>
              <button onClick={() => setTab("Applications")}>
                {t("Manage permissions", "管理已授权网页")}
              </button>
              <label>
                {t("Appearance", "外观")}
                <select
                  value={theme}
                  onChange={(e) => {
                    appearance(e.target.value);
                    chrome.storage.local.set({ theme: e.target.value });
                  }}
                >
                  <option value="normal">System</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </label>
              <label>
                Language
                <select
                  value={lang}
                  onChange={(e) => {
                    language(e.target.value);
                    chrome.storage.local.set({ lang: e.target.value });
                  }}
                >
                  <option value="en">English</option>
                  <option value="zh">中文</option>
                </select>
              </label>
              <details>
                <summary>{t("Diagnostics", "诊断")}</summary>
                <pre>
                  {JSON.stringify(
                    {
                      id: chrome.runtime.id,
                      version: status?.version,
                      offline,
                      metrics,
                    },
                    null,
                    2,
                  )}
                </pre>
                <a
                  download="positron.json"
                  href={
                    "data:application/json," +
                    encodeURIComponent(
                      JSON.stringify({
                        id: chrome.runtime.id,
                        version: status?.version,
                        offline,
                        metrics,
                      }),
                    )
                  }
                >
                  {t("Export JSON", "导出 JSON")}
                </a>
              </details>
            </section>
          )}
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
