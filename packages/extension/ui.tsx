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
    [tabId, target] = useState<number>(),
    [mode, select] = useState(""),
    [remember, save] = useState(false),
    [error, fail] = useState(""),
    [offline, lost] = useState(""),
    [busy, lock] = useState(false),
    [theme, appearance] = useState("normal"),
    [lang, language] = useState("en"),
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
      language(x.lang ?? "en");
    });
    if (trust) {
      addEventListener("keydown", (e) => {
        if (e.key === "Escape") window.close();
      });
      run(async () => site((await ask("intent", { key })).origin));
      return;
    }
    if (popup)
      chrome.tabs.query({ active: true, currentWindow: true }).then(([a]) => {
        if (a && !a.incognito && siteKey(a.url)) {
          target(a.id);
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
  const grant = !local && status?.grants.find((g) => g.origin === origin);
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
  if (trust)
    return (
      <main className="trust">
        <div>
          {logo}
          <h1>{t("Connect to Positron", "连接 Positron")}</h1>
          <p dir="ltr">{displaySite(origin)}</p>
          {local && (
            <small>
              {t(
                "This HTML document only. Reloading requires new approval.",
                "仅限当前 HTML 文档，刷新后需重新授权。",
              )}
            </small>
          )}
        </div>
        <section>
          {(["full", "limited"] as const).map((m) => (
            <button
              className="choice"
              key={m}
              aria-pressed={mode === m}
              onClick={() => {
                select(m);
                save(false);
              }}
            >
              {m === "full" ? <Zap /> : <Shield />}
              <span className="grow">
                {m === "full"
                  ? t("Full access", "完全访问")
                  : t("Limited access", "受限访问")}
                <small>
                  {m === "full"
                    ? t(
                        "Run programs, use hardware and read or write files.",
                        "运行程序、使用硬件和读写文件。",
                      )
                    : t(
                        "Read one file you choose in Windows. This document only.",
                        "仅当前文档可读取你在 Windows 中选择的单个文件。",
                      )}
                </small>
              </span>
              {mode === m ? <CheckCircle2 /> : <Circle />}
            </button>
          ))}
        </section>
        {mode === "full" && (
          <section>
            <p className="card grow">
              {local
                ? t(
                    "All scripts in this document can run programs and change files as your Windows user. Only allow HTML you trust.",
                    "此文档内的所有脚本都能以你的 Windows 身份运行程序和修改文件。请仅授权可信的 HTML。",
                  )
                : t(
                    "This site and future code from the same origin can run Bash or PowerShell as your Windows user, use the GPU and network, and change your files without further prompts. Revoking access cannot undo earlier actions.",
                    "此来源和后续同源代码可用你的 Windows 权限执行 Bash 或 PowerShell、调用 GPU 和网络、修改文件，无需逐条确认。撤销无法回退已执行的操作。",
                  )}
            </p>
            {!local && (
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => save(e.target.checked)}
                />
                {t("Remember this decision", "记住此授权")}
              </label>
            )}
          </section>
        )}
        {alert}
        <section>
          <button
            disabled={!origin || !mode || busy}
            className="primary"
            onClick={() =>
              run(async () => {
                if (
                  remember &&
                  !(await chrome.permissions.request({
                    origins: ["https://" + new URL(origin).hostname + "/*"],
                  }))
                )
                  throw Error("DENIED");
                await ask("approve", { key, mode, remember });
                window.close();
              })
            }
          >
            {t("Allow access", "允许访问")}
          </button>
          <button onClick={() => window.close()}>
            {t("Don't allow", "拒绝")}
          </button>
        </section>
      </main>
    );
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
              <small>
                {local
                  ? t("This document only", "仅当前文档")
                  : grant
                    ? grant.mode + " access"
                    : status
                      ? t("Not authorized", "未授权")
                      : "—"}
              </small>
            </div>
            <button
              disabled={busy || !status || !origin}
              onClick={() =>
                run(async () => {
                  if (
                    local &&
                    !chrome.runtime.getURL("").startsWith("moz-extension:") &&
                    !(await chrome.extension.isAllowedFileSchemeAccess())
                  )
                    throw Error(
                      t(
                        "Enable access to file URLs in the extension details.",
                        "请在扩展详情中开启「允许访问文件网址」。",
                      ),
                    );
                  return grant
                    ? ask("attach", { tabId, origin }).then(() => dashboard())
                    : ask("begin", { tabId, origin });
                })
              }
            >
              {grant ? t("Manage", "管理") : t("Connect", "连接")}
            </button>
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
                    "No authorized sites. Open the toolbar on an HTTPS page to connect.",
                    "暂无授权。请在 HTTPS 网页上打开扩展连接。",
                  )}
                </p>
              )}
              {status?.grants.map((g) => (
                <div className="row card" key={g.origin}>
                  <Globe />
                  <div className="grow">
                    <b>{displaySite(g.origin)}</b>
                    <small>
                      {g.mode} ·{" "}
                      {g.remember
                        ? t("Remembered", "持久")
                        : t("This document", "当前文档")}{" "}
                      · {new Date(g.createdAt).toLocaleString()}
                    </small>
                  </div>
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
