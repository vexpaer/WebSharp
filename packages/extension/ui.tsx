import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Consent } from "./consent";
import { DashboardApp, DASHBOARD_TABS, type DashboardTab } from "./dashboard";
import { siteLabels, running, type Status } from "./permissions";
import type { Category } from "./categories";
import { PopupApp } from "./popup";
import { displaySite, grantKey, siteKey } from "./site";
import {
  customAccentVars,
  defaultAppearance,
  fetchLatestRelease,
  resolveDark,
  type UiAppearance,
  type UpdateCheckState,
} from "./theme";
import "../ui/style.css";

const isPopup = location.pathname === "/popup.html";
const isTrust = location.pathname === "/trust.html";
const [hashKey, encodedSite] = location.hash.slice(1).split("/");

function initialTab(): DashboardTab {
  if (DASHBOARD_TABS.includes(hashKey as DashboardTab)) {
    return hashKey as DashboardTab;
  }
  return "Permissions";
}

function initialSite(): string {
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

function openDashboard(tab = "Permissions", origin = "") {
  void chrome.tabs.create({
    url:
      "dashboard.html#" +
      tab +
      (origin ? "/" + encodeURIComponent(origin) : ""),
  });
}

function App() {
  const [status, setStatus] = useState<Status>();
  const [tab, setTab] = useState<DashboardTab>(initialTab);
  const [origin, setOrigin] = useState("");
  const [tabId, setTabId] = useState<number | undefined>();
  const [tabSignal, setTabSignal] = useState<{
    detected: boolean;
    signal: "none" | "meta" | "sdk" | "probed" | "connected";
    origin: string;
    grantOrigin?: string;
    limited?: boolean;
    doc?: string;
  }>({ detected: false, signal: "none", origin: "" });
  const [error, setError] = useState("");
  const [offline, setOffline] = useState("");
  const [busy, setBusy] = useState(false);

  const [appearance, setAppearance] = useState<UiAppearance>(() =>
    defaultAppearance(),
  );
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined"
      ? !!window.matchMedia?.("(prefers-color-scheme: dark)").matches
      : false,
  );
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckState>();
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const reading = useRef<Promise<Status | undefined> | null>(null);
  const queued = useRef<Promise<Status | undefined> | null>(null);
  const tabIdRef = useRef<number | undefined>(undefined);
  tabIdRef.current = tabId;

  const t = useCallback(
    (en: string, zh: string) => (appearance.lang === "zh" ? zh : en),
    [appearance.lang],
  );

  const updateAppearance = useCallback((patch: Partial<UiAppearance>) => {
    setAppearance((prev) => {
      const next: UiAppearance = { ...prev, ...patch };
      const storagePatch: Record<string, unknown> = { uiAppearance: next };
      if (patch.theme !== undefined) storagePatch.theme = patch.theme;
      if (patch.lang !== undefined) storagePatch.lang = patch.lang;
      void chrome.storage.local.set(storagePatch).catch(() => {});
      return next;
    });
  }, []);

  const checkUpdates = useCallback(async () => {
    setCheckingUpdate(true);
    try {
      const next = await fetchLatestRelease();
      setUpdateCheck(next);
      void chrome.storage.local.set({ updateCheck: next }).catch(() => {});
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onMq = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.("change", onMq);
    return () => mq.removeEventListener?.("change", onMq);
  }, []);

  useEffect(() => {
    chrome.storage.local
      .get(["uiAppearance", "theme", "lang", "updateCheck"])
      .then((res) => {
        setAppearance((prev) => {
          const saved = (res.uiAppearance ?? {}) as Partial<UiAppearance>;
          return {
            ...prev,
            ...saved,
            theme: (res.theme ?? saved.theme ?? prev.theme) as UiAppearance["theme"],
            lang: (res.lang ?? saved.lang ?? prev.lang) as UiAppearance["lang"],
          };
        });
        if (res.updateCheck && typeof res.updateCheck === "object") {
          const cached = res.updateCheck as UpdateCheckState;
          setUpdateCheck(cached);
          if (!isPopup && Date.now() - (cached.checkedAt || 0) > 6 * 3600_000) {
            void checkUpdates();
          }
        } else if (!isPopup) {
          void checkUpdates();
        }
      })
      .catch(() => {});

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
    ) => {
      if (changes.uiAppearance?.newValue) {
        const next = changes.uiAppearance.newValue as Partial<UiAppearance>;
        setAppearance((prev) => ({ ...prev, ...next }));
      }
      if (changes.theme?.newValue) {
        setAppearance((prev) => ({
          ...prev,
          theme: changes.theme.newValue as UiAppearance["theme"],
        }));
      }
      if (changes.lang?.newValue) {
        setAppearance((prev) => ({
          ...prev,
          lang: changes.lang.newValue as UiAppearance["lang"],
        }));
      }
      if (changes.updateCheck?.newValue) {
        setUpdateCheck(changes.updateCheck.newValue as UpdateCheckState);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [checkUpdates]);

  const dark =
    appearance.theme === "dark"
      ? true
      : appearance.theme === "light"
        ? false
        : systemDark || resolveDark(appearance.theme);

  useEffect(() => {
    document.documentElement.style.colorScheme =
      appearance.theme === "normal" ? "light dark" : appearance.theme;
    document.documentElement.lang = appearance.lang;
  }, [appearance.theme, appearance.lang]);

  const run = useCallback(
    (action: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      setError("");
      action()
        .catch((e: Error) =>
          setError(
            e.message === "NOT_FOUND" || e.message === "SESSION_EXPIRED" || e.message === "REVOKED"
              ? t("The page or permission changed. Reopen this panel.", "页面或权限已变化，请重新打开面板。")
              : e.message === "DENIED"
                ? t("The runtime denied this change. Check page restrictions.", "运行时拒绝了更改，请检查此页面的授权限制。")
                : e.message === "NOT_SAVED"
                  ? t("The saved setting differs. Check the current permission.", "保存结果与选择不一致，请检查当前权限。")
                  : t("Could not save. Check the runtime connection.", "保存失败，请检查运行时连接。"),
          ),
        )
        .finally(() => setBusy(false));
    },
    [busy, t],
  );

  const readStatus = useCallback(async (): Promise<Status | undefined> => {
    try {
      const activeTabId = tabIdRef.current;
      const [next, presence] = await Promise.all([
        ask("admin.status"),
        isPopup && typeof activeTabId === "number"
          ? ask("tab.status", { tabId: activeTabId }).catch(() => ({
              detected: false,
              signal: "none",
              origin: "",
            }))
          : Promise.resolve(undefined),
      ]);
      if (!Array.isArray(next.origins) || !next.identities)
        throw Error("VERSION_MISMATCH");
      setStatus({ ...next, labels: siteLabels(next) });
      if (presence) setTabSignal(presence);
      setOffline("");
      return next;
    } catch (e) {
      setStatus(undefined);
      setOffline((e as Error).message);
    }
  }, []);

  // Collapse bursts of statusChanged without discarding every response on a
  // busy page. An edit arriving during an older read always gets a new read.
  const refresh = useCallback((): Promise<Status | undefined> => {
    function startRead() {
      const next = readStatus().finally(() => { reading.current = null; });
      reading.current = next;
      return next;
    }
    if (queued.current) return queued.current;
    if (!reading.current) return startRead();
    queued.current = reading.current.then(() => {
      queued.current = null;
      return startRead();
    });
    return queued.current;
  }, [readStatus]);

  useEffect(() => {
    if (!isPopup) return;
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([a]) => {
        if (a && !a.incognito && siteKey(a.url)) {
          const nextOrigin = siteKey(a.url);
          setOrigin(nextOrigin);
          setTabId(a.id);
          tabIdRef.current = a.id;
          if (typeof a.id === "number") void refresh();
        }
      })
      .catch(() => {});
  }, [refresh]);

  const live = tab === "Processes" || !!status?.jobs.some(running);

  useEffect(() => {
    let pending = false;
    const poll = async () => {
      if (!document.hidden && !pending) {
        pending = true;
        await refresh();
        pending = false;
      }
    };
    const onMessage = (message: { op: string }) => {
      if (message.op === "statusChanged" && !document.hidden) void refresh();
    };
    chrome.runtime.onMessage.addListener(onMessage);
    void poll();
    const timer = live ? setInterval(poll, 1500) : undefined;
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      clearInterval(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [tab, live, refresh]);

  const change = useCallback(
    (op: string, data: object) =>
      run(async () => {
        try {
          await ask(op, data);
        } catch (err) {
          if (op === "policy" && (err as Error).message !== "CONFLICT") {
            await refresh();
            throw err;
          }
          if (
            op !== "policy" ||
            !("category" in data) ||
            data.category !== "background" ||
            !("origin" in data) ||
            typeof data.origin !== "string" ||
            (err as Error).message !== "CONFLICT"
          )
            throw err;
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
        const saved = await refresh();
        if (isPopup && op === "policy" && "category" in data && "origin" in data && "policy" in data) {
          if (!saved) throw Error("NOT_CONNECTED");
          const result = saved.grants.find((g) => g.origin === data.origin);
          if (result?.policies?.[data.category as Category] !== data.policy)
            throw Error("NOT_SAVED");
        }
      }),
    [run, t, refresh],
  );

  // A local path is display metadata. Never substitute it for an identity
  // when the current document has not probed or connected to the runtime.
  const activeDoc = tabSignal.origin === origin ? tabSignal.doc : undefined;
  const session = activeDoc && status?.liveSessions?.find(
    (s) => s.doc === activeDoc && s.location === origin,
  );
  const effectiveOrigin = !isPopup ? "" : origin.startsWith("file:")
    ? (session && session.origin) || (activeDoc && tabSignal.grantOrigin) || ""
    : origin;
  const tabDetected = !!effectiveOrigin && !!activeDoc &&
    (tabSignal.signal === "connected" || tabSignal.signal === "probed");

  const accentStyle = useMemo(
    () =>
      customAccentVars(
        appearance.customAccent,
        dark,
      ) as React.CSSProperties,
    [appearance.customAccent, dark],
  );

  return (
    <div
      className={`ws-root ${dark ? "dark" : ""} ${isPopup ? "is-popup-root" : "is-dash-root"}`}
      data-style={appearance.style}
      data-seed={appearance.seed}
      style={accentStyle}
    >
      {isPopup ? (
        <PopupApp
          error={error}
          probeLimited={!!activeDoc && !!tabSignal.limited}
          opacity={appearance.popupOpacity}
          updateAppearance={updateAppearance}
          status={status}
          offline={offline}
          origin={origin}
          effectiveOrigin={effectiveOrigin}
          activeDoc={activeDoc}
          tabDetected={tabDetected}
          busy={busy}
          t={t}
          lang={appearance.lang}
          styleMode={appearance.style}
          dark={dark}
          change={(op, data) => {
            const probedOnly = op === "policy" && !!activeDoc && !session &&
              origin.startsWith("file:") && effectiveOrigin !== origin &&
              !status?.grants.some((g) => g.origin === effectiveOrigin);
            change(op, probedOnly ? { ...data, probeDoc: activeDoc, tabId } : data);
          }}
          refresh={refresh}
          ask={ask}
          openDashboard={openDashboard}
        />
      ) : (
        <DashboardApp
          tab={tab}
          setTab={setTab}
          initialSite={initialSite()}
          status={status}
          offline={offline}
          error={error}
          busy={busy}
          t={t}
          appearance={appearance}
          dark={dark}
          updateAppearance={updateAppearance}
          updateCheck={updateCheck}
          checkingUpdate={checkingUpdate}
          onCheckUpdate={() => void checkUpdates()}
          change={change}
          run={run}
          ask={ask}
          refresh={refresh}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  isTrust ? <Consent /> : <App />,
);
