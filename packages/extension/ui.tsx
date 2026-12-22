import { Consent } from "./consent";
import {
  Permissions,
  SitePermissions,
  running,
  type Status,
} from "./permissions";
import { useEffect, useRef, useState } from "react";
import { displaySite, grantKey, siteKey } from "./site";
import { createRoot } from "react-dom/client";
import {
  Settings,
  Activity,
  ArrowUpRight,
  Terminal,
  ChevronRight,
  ShieldCheck,
  Globe,
} from "lucide-react";
import "../ui/style.css";
const popup = location.pathname === "/popup.html",
  trust = location.pathname === "/trust.html",
  [key, encodedSite] = location.hash.slice(1).split("/");
function initialSite() {
  try {
    return grantKey(decodeURIComponent(encodedSite ?? ""));
  } catch {
    return "";
  }
}
async function ask(op: string, data: object = {}) {
  const m = await chrome.runtime.sendMessage({ op, ...data });
  if (!m?.ok) throw Error(m?.error ?? "NOT_CONNECTED");
  return m.result;
}
const dashboard = (tab = "Permissions", origin = "") =>
  chrome.tabs.create({
    url:
      "dashboard.html#" +
      tab +
      (origin ? "/" + encodeURIComponent(origin) : ""),
  });
function App() {
  const [status, set] = useState<Status>(),
    [tab, setTab] = useState(
      key === "Settings" || key === "Processes" ? key : "Permissions",
    ),
    [origin, site] = useState(""),
    [tabId, setTabId] = useState<number | undefined>(),
    [tabSignal, setTabSignal] = useState<{
      detected: boolean;
      signal: "none" | "meta" | "sdk" | "probed" | "connected";
      origin: string;
    }>({ detected: false, signal: "none", origin: "" }),
    [forceManage, setForceManage] = useState(false),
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
  const serial = useRef(0);
  const tabIdRef = useRef<number | undefined>(undefined);
  tabIdRef.current = tabId;
  function run(action: () => Promise<unknown>) {
    if (busy) return;
    lock(true);
    fail("");
    action()
      .catch((e) =>
        fail(
          e.message === "NOT_FOUND" || e.message === "SESSION_EXPIRED"
            ? t("This item is no longer active.", "本次访问已经结束。")
            : t(
                "Could not apply this change. Check the connection and try again.",
                "更改未生效，请检查连接后重试。",
              ),
        ),
      )
      .finally(() => lock(false));
  }
  async function refresh() {
    const id = ++serial.current;
    try {
      const activeTabId = tabIdRef.current;
      const [next, presence] = await Promise.all([
        ask("admin.status"),
        popup && typeof activeTabId === "number"
          ? ask("tab.status", { tabId: activeTabId }).catch(() => ({
              detected: false,
              signal: "none",
              origin: "",
            }))
          : Promise.resolve(undefined),
      ]);
      if (serial.current !== id) return;
      if (!Array.isArray(next.origins)) throw Error("VERSION_MISMATCH");
      set(next);
      if (presence) setTabSignal(presence);
      lost("");
    } catch (e) {
      if (serial.current !== id) return;
      set(undefined);
      lost((e as Error).message);
    }
  }
  const live = tab === "Processes" || !!status?.jobs.some(running);
  useEffect(() => {
    chrome.storage.local.get(["theme", "lang"]).then((x) => {
      appearance(x.theme ?? "normal");
      if (x.lang) language(x.lang);
    });
    if (popup)
      chrome.tabs.query({ active: true, currentWindow: true }).then(([a]) => {
        if (a && !a.incognito && siteKey(a.url)) {
          const nextOrigin = siteKey(a.url);
          site(nextOrigin);
          setTabId(a.id);
          tabIdRef.current = a.id;
          if (typeof a.id === "number") {
            void ask("tab.status", { tabId: a.id })
              .then((presence) => setTabSignal(presence))
              .catch(() => {});
          }
        }
      });
  }, []);
  useEffect(() => {
    let pending = false;
    const poll = async () => {
      if (!document.hidden && !pending) {
        pending = true;
        await refresh();
        pending = false;
      }
    };
    const changed = (message: { op: string }) => {
      if (message.op === "statusChanged" && !document.hidden) void refresh();
    };
    chrome.runtime.onMessage.addListener(changed);
    poll();
    const i = live ? setInterval(poll, 1500) : undefined;
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      chrome.runtime.onMessage.removeListener(changed);
      clearInterval(i);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [tab, live]);
  useEffect(() => {
    document.documentElement.style.colorScheme =
      theme === "normal" ? "light dark" : theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);
  const active = status?.jobs.filter(running) ?? [];
  const metrics = status?.snapshot;
  const gpu = metrics?.gpu[0];
  const alert = error && (
    <p role="alert" className="danger">
      {error}
    </p>
  );
  const logo = <img alt="" width="48" src="icon128.png" />;

  const change = (op: string, data: object) =>
    run(async () => {
      try {
        await ask(op, data);
      } catch (error) {
        if (
          op !== "policy" ||
          !("category" in data) ||
          data.category !== "background" ||
          !("origin" in data) ||
          typeof data.origin !== "string" ||
          (error as Error).message !== "CONFLICT"
        )
          throw error;
        if (
          !confirm(
            displaySite(data.origin) +
              "\n\n" +
              t(
                "Turn off background activity and stop this site's background tasks? Unsaved work may be lost.",
                "关闭后台运行并停止该网站的后台任务吗？未保存的内容可能丢失。",
              ),
          )
        )
          return;
        await ask(op, { ...data, stop: true });
      }
      await refresh();
    });
  const viewJobs = () => {
    if (popup) void dashboard("Processes");
    else setTab("Processes");
  };
  const controls = status && { t, status, busy, change, viewJobs };
  return (
    <main className={popup ? "popup" : "dashboard"}>
      <header>
        {logo}
        <div>
          <h1>Web#</h1>
        </div>
        <small className={status ? "good" : "muted"} role="status">
          {status
            ? t("Runtime connected", "运行时已连接")
            : offline
              ? t("Runtime disconnected", "运行时未连接")
              : t("Checking runtime…", "检测中…")}
        </small>
        {popup && (
          <button
            className="icon"
            aria-label={t("Settings", "设置")}
            onClick={() => dashboard("Settings")}
          >
            <Settings />
          </button>
        )}
      </header>
      {offline && (
        <section className="card">
          <b>{t("Web# needs to reconnect", "暂时连不上这台电脑")}</b>
          <p>
            {t(
              "Try again. If the issue continues, reopen Web# or run setup to repair the installation.",
              "请重试。如果仍无法连接，重新打开 Web# 或运行安装程序修复。",
            )}
          </p>
          <details>
            <summary>{t("Diagnostics", "诊断信息")}</summary>
            <code>
              {offline} · {chrome.runtime.id}
            </code>
          </details>
        </section>
      )}
      {alert}
      {popup ? (
        <>
          {(() => {
            const effectiveOrigin =
              (origin && status?.identities?.[origin]?.grantOrigin) ||
              (origin &&
                status?.grants.find((g) => g.lastOrigin === origin)?.origin) ||
              origin;
            const hasSession =
              !!origin &&
              (!!status?.origins.includes(origin) ||
                !!status?.origins.includes(effectiveOrigin) ||
                !!status?.selections.some(
                  (s) => s.origin === origin || s.origin === effectiveOrigin,
                ));
            const hasJob =
              !!origin &&
              !!status?.jobs.some(
                (j) => j.origin === origin || j.origin === effectiveOrigin,
              );
            const hasGrant =
              !!origin &&
              !!status?.grants.some(
                (g) =>
                  g.origin === effectiveOrigin ||
                  g.origin === origin ||
                  g.lastOrigin === origin,
              );
            const tabDetected =
              hasSession ||
              hasJob ||
              (tabSignal.detected &&
                (!tabSignal.origin || tabSignal.origin === origin));
            const effectiveSignal =
              hasSession || tabSignal.signal === "connected"
                ? "connected"
                : tabSignal.signal !== "none"
                  ? tabSignal.signal
                  : hasJob
                    ? "connected"
                    : "none";
            const signalLabel =
              effectiveSignal === "connected"
                ? t("Connected on this page", "已在此页面连接")
                : effectiveSignal === "probed"
                  ? t("Web# detected (probed)", "已检测到 Web# 探测")
                  : effectiveSignal === "sdk"
                    ? t("Web# SDK loaded", "已检测到 Web# SDK")
                    : effectiveSignal === "meta"
                      ? t("Web# declared via page meta", "页面已声明支持 Web#")
                      : "";
            const showPermissions =
              !!effectiveOrigin && (tabDetected || hasGrant || forceManage);
            return (
              <>
                {controls &&
                  (effectiveOrigin ? (
                    showPermissions ? (
                      <>
                        {tabDetected ? (
                          <div className="presence-pill active">
                            <span className="presence-dot" />
                            <span>{signalLabel}</span>
                          </div>
                        ) : hasGrant ? (
                          <div className="presence-pill saved">
                            <span className="presence-dot" />
                            <span>
                              {t(
                                "Saved permissions · Not connected on this tab",
                                "此站点有历史授权 · 当前页暂未连接",
                              )}
                            </span>
                          </div>
                        ) : null}
                        <SitePermissions
                          origin={effectiveOrigin}
                          compact
                          {...controls}
                        />
                      </>
                    ) : (
                      <section className="nothing idle-site">
                        <Globe />
                        <b>
                          {t(
                            "This page isn't using Web# right now",
                            "此页面当前未请求 Web# 本机能力",
                          )}
                        </b>
                        <small className="idle-origin">
                          {displaySite(origin)}
                        </small>
                        <small>
                          {t(
                            "Web# stays inactive on regular sites. If this page supports Web#, clicking its connect action will activate it automatically.",
                            "普通网页不会获得本机访问权限。若该页支持 Web#，点击页内连接按钮后将自动启用。",
                          )}
                        </small>
                        <button
                          type="button"
                          className="text-button idle-manage"
                          onClick={() => setForceManage(true)}
                        >
                          {t(
                            "Pre-configure permissions for this site",
                            "预先管理此站权限",
                          )}
                        </button>
                      </section>
                    )
                  ) : (
                    <section className="nothing">
                      <Globe />
                      <b>
                        {t("No website selected", "当前页面没有可管理的网站")}
                      </b>
                      <small>
                        {t(
                          "Open an HTTPS site or a local HTML file to see its permissions.",
                          "打开 HTTPS 网页或本地 HTML 文件即可查看对应权限。",
                        )}
                      </small>
                    </section>
                  ))}
                <footer className="row">
                  <button className="text-button" onClick={viewJobs}>
                    <Activity size={17} />
                    {t("Processes", "进程")} · {active.length}
                  </button>
                  <button
                    className="primary"
                    onClick={() => dashboard("Permissions", effectiveOrigin)}
                  >
                    {t("Permission center", "权限管理中心")}
                    <ArrowUpRight size={17} />
                  </button>
                </footer>
              </>
            );
          })()}
        </>
      ) : (
        <>
          <nav>
            {["Permissions", "Processes", "Settings"].map((v, i) => {
              const Icon = [ShieldCheck, Activity, Settings][i];
              return (
                <button
                  key={v}
                  aria-pressed={tab === v}
                  onClick={() => {
                    setTab(v);
                    show("");
                  }}
                >
                  <Icon />
                  {t(v, ["权限", "进程", "设置"][i])}
                </button>
              );
            })}
          </nav>
          {tab === "Permissions" && controls && (
            <Permissions initial={initialSite()} {...controls} />
          )}
          {tab === "Processes" && (
            <section>
              <section>
                <div className="row">
                  <h3>{t("Local resources", "本机资源")}</h3>
                  <small>
                    {metrics
                      ? new Date(metrics.timestamp).toLocaleTimeString()
                      : "—"}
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
                        {j.origin} · PID {j.pid} ·{" "}
                        {j.lifetime === "persistent"
                          ? t("Background", "后台运行")
                          : t("Ends with page", "随页面结束")}{" "}
                        · {j.exitCode ?? "—"}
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
              <h2>{t("Settings", "设置")}</h2>
              <button className="row" onClick={() => setTab("Permissions")}>
                <ShieldCheck />
                {t("Website permissions", "网站权限")}
                <ChevronRight />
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
              <div className="row">
                <span>Web# {status?.version}</span>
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
                  download="websharp.json"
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
createRoot(document.getElementById("root")!).render(
  trust ? <Consent /> : <App />,
);
