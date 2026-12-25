import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRightLeft,
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  Folder,
  FolderKanban,
  Globe,
  HardDrive,
  LayoutDashboard,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  categories,
  categoryName,
  groups,
  localAccessMeta,
  type PermissionGroup,
  type Translate,
} from "./categories";
import {
  Permissions,
  localAccessLabel,
  running,
  siteLabel,
  siteModeLabel,
  type Controls,
  type Status,
} from "./permissions";
import {
  POPUP_PRESETS,
  REPO_RELEASES_URL,
  SEEDS,
  channelLabel,
  compareSemver,
  defaultPopupLayout,
  type AuditEntry,
  type CustomEndpoint,
  type PopupLayoutConfig,
  type SeedColor,
  type ThemeMode,
  type UiAppearance,
  type UiStyle,
  type UpdateCheckState,
} from "./theme";
import { ArcGauge, BrandMark, GlassWallpaper, M3StatusBadge } from "./visuals";

export type DashboardTab =
  | "Overview"
  | "Permissions"
  | "Sandbox"
  | "Processes"
  | "Audit"
  | "Customize"
  | "Settings";

export const DASHBOARD_TABS: DashboardTab[] = [
  "Overview",
  "Permissions",
  "Sandbox",
  "Processes",
  "Audit",
  "Customize",
  "Settings",
];

export type DashboardAppProps = {
  tab: DashboardTab;
  setTab: (tab: DashboardTab) => void;
  initialSite: string;
  status?: Status;
  offline: string;
  error: string;
  busy: boolean;
  t: Translate;
  appearance: UiAppearance;
  dark: boolean;
  updateAppearance: (patch: Partial<UiAppearance>) => void;
  updateCheck?: UpdateCheckState;
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
  change: (op: string, data: object) => void;
  run: (action: () => Promise<unknown>) => void;
  ask: (op: string, data?: object) => Promise<any>;
  refresh: () => void;
};

function formatTime(ts: number | string): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatBytesGb(bytes: number | bigint | string | undefined): string {
  if (bytes == null) return "—";
  const gb = Number(bytes) / 1024 ** 3;
  return Number.isFinite(gb) ? `${gb.toFixed(1)} GB` : "—";
}

function VersionBadge({
  current,
  updateCheck,
  checking,
  t,
  onCheck,
}: {
  current?: string;
  updateCheck?: UpdateCheckState;
  checking: boolean;
  t: Translate;
  onCheck: () => void;
}) {
  if (!current) {
    return <span className="ws-pill err">{t("Offline", "未连接")}</span>;
  }
  if (checking) {
    return (
      <span className="ws-pill">
        {t("Checking…", "检查中…")}
      </span>
    );
  }
  const latest = updateCheck?.latestVersion;
  if (latest) {
    const cmp = compareSemver(current, latest);
    if (cmp >= 0) {
      return (
        <span className="ws-pill ok">
          <CheckCircle2 size={11} />
          {t("Latest", "已是最新版")}
        </span>
      );
    }
    return (
      <a
        className="ws-pill warn ws-pill-link"
        href={updateCheck.releaseUrl || REPO_RELEASES_URL}
        target="_blank"
        rel="noreferrer"
      >
        {t(`Update v${latest}`, `有新版 v${latest}`)}
        <ArrowUpRight size={11} />
      </a>
    );
  }
  return (
    <button type="button" className="ws-pill ws-pill-btn" onClick={onCheck}>
      {updateCheck?.error
        ? t("Retry check", "重试检查")
        : t("Check latest", "检查最新")}
    </button>
  );
}

export function DashboardApp({
  tab,
  setTab,
  initialSite,
  status,
  offline,
  error,
  busy,
  t,
  appearance,
  dark,
  updateAppearance,
  updateCheck,
  checkingUpdate,
  onCheckUpdate,
  change,
  run,
  ask,
  refresh,
}: DashboardAppProps) {
  const extVersion = chrome.runtime.getManifest().version;
  const lang = appearance.lang;

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [selectedSiteOverride, setSelectedSiteOverride] = useState(initialSite);

  // Processes state
  const [procQuery, setProcQuery] = useState("");
  const [logs, setLogs] = useState<{
    jobId: string;
    channel: string;
    text: string;
  } | null>(null);

  // Audit state
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditPaused, setAuditPaused] = useState(false);
  const [auditView, setAuditView] = useState<"sites" | "categories">("sites");
  const [auditKey, setAuditKey] = useState("__all__");
  const [auditOutcome, setAuditOutcome] = useState<
    "all" | "full" | "rule" | "deny"
  >("all");
  const [auditSearch, setAuditSearch] = useState("");

  // Sandbox migration state
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [workspacePrefPath, setWorkspacePrefPath] = useState("");
  const [migrateDraft, setMigrateDraft] = useState("");
  const [migrateSaved, setMigrateSaved] = useState(false);

  // Customize state
  const [popupLayout, setPopupLayout] = useState<PopupLayoutConfig>(() =>
    defaultPopupLayout(),
  );
  const [endpoints, setEndpoints] = useState<CustomEndpoint[]>([]);
  const [newEpName, setNewEpName] = useState("");
  const [newEpUrl, setNewEpUrl] = useState("");
  const [skinNotice, setSkinNotice] = useState("");
  const [copiedDiag, setCopiedDiag] = useState(false);

  useEffect(() => {
    chrome.storage.local
      .get([
        "auditLog",
        "auditPaused",
        "popupLayout",
        "customEndpoints",
        "sandboxWorkspacePath",
      ])
      .then((res) => {
        if (Array.isArray(res.auditLog))
          setAuditEntries(res.auditLog as AuditEntry[]);
        if (typeof res.auditPaused === "boolean")
          setAuditPaused(res.auditPaused);
        if (res.popupLayout && Array.isArray(res.popupLayout.items))
          setPopupLayout(res.popupLayout as PopupLayoutConfig);
        if (Array.isArray(res.customEndpoints))
          setEndpoints(res.customEndpoints as CustomEndpoint[]);
        if (typeof res.sandboxWorkspacePath === "string") {
          setWorkspacePrefPath(res.sandboxWorkspacePath);
          setMigrateDraft(res.sandboxWorkspacePath);
        }
      })
      .catch(() => {});

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
    ) => {
      if (Array.isArray(changes.auditLog?.newValue)) {
        setAuditEntries(changes.auditLog.newValue as AuditEntry[]);
      }
      if (typeof changes.auditPaused?.newValue === "boolean") {
        setAuditPaused(changes.auditPaused.newValue);
      }
      if (changes.popupLayout?.newValue?.items) {
        setPopupLayout(changes.popupLayout.newValue as PopupLayoutConfig);
      }
      if (Array.isArray(changes.customEndpoints?.newValue)) {
        setEndpoints(changes.customEndpoints.newValue as CustomEndpoint[]);
      }
      if (typeof changes.sandboxWorkspacePath?.newValue === "string") {
        setWorkspacePrefPath(changes.sandboxWorkspacePath.newValue);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  const activeJobs = useMemo(
    () => status?.jobs.filter(running) ?? [],
    [status],
  );
  const metrics = status?.snapshot;
  const gpu = metrics?.gpu[0];
  const cpuPct = metrics?.cpu.usage ?? null;
  const gpuPct = gpu?.engineUtilization ?? null;
  const ramPct = metrics
    ? (100 * Number(metrics.memory.usedBytes)) /
      Math.max(1, Number(metrics.memory.totalBytes))
    : null;

  const allSites = useMemo(() => {
    if (!status) return [];
    return Array.from(
      new Set([
        ...status.origins,
        ...status.grants.map((g) => g.origin),
        ...status.jobs.filter(running).map((j) => j.origin),
      ]),
    ).sort();
  }, [status]);

  const controls: Controls | undefined = status
    ? {
        status,
        t,
        busy,
        change,
        viewJobs: () => setTab("Processes"),
      }
    : undefined;

  const jumpToSite = (origin: string) => {
    setSelectedSiteOverride(origin);
    setTab("Permissions");
  };

  const navItems: {
    id: DashboardTab;
    en: string;
    zh: string;
    Icon: typeof LayoutDashboard;
    badge?: number;
  }[] = [
    { id: "Overview", en: "Overview", zh: "概览", Icon: LayoutDashboard },
    {
      id: "Permissions",
      en: "Sites & permissions",
      zh: "网站与权限",
      Icon: ShieldCheck,
      badge: allSites.length || undefined,
    },
    {
      id: "Sandbox",
      en: "Sandbox & folders",
      zh: "沙箱与目录",
      Icon: FolderKanban,
    },
    {
      id: "Processes",
      en: "Processes & monitor",
      zh: "进程与监控",
      Icon: Activity,
      badge: activeJobs.length || undefined,
    },
    {
      id: "Audit",
      en: "Activity log",
      zh: "操作日志",
      Icon: ClipboardList,
    },
    {
      id: "Customize",
      en: "Appearance & extensions",
      zh: "外观与扩展",
      Icon: Palette,
    },
    {
      id: "Settings",
      en: "Settings & diagnostics",
      zh: "设置与诊断",
      Icon: Settings,
    },
  ];

  // Audit derived lists
  const auditSites = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of auditEntries) {
      map.set(e.site, (map.get(e.site) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [auditEntries]);

  const auditCatCounts = useMemo(() => {
    const map = new Map<PermissionGroup, number>();
    for (const e of auditEntries) {
      map.set(e.category, (map.get(e.category) ?? 0) + 1);
    }
    return map;
  }, [auditEntries]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditEntries.filter((e) => {
      if (auditKey !== "__all__") {
        if (auditView === "sites" && e.site !== auditKey) return false;
        if (auditView === "categories" && e.category !== auditKey) return false;
      }
      if (auditOutcome !== "all" && e.outcome !== auditOutcome) return false;
      if (q) {
        const hay = `${e.site} ${e.op} ${e.detail} ${e.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditEntries, auditKey, auditView, auditOutcome, auditSearch]);

  const defaultPlatformWorkspace = useMemo(() => {
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) return "%LOCALAPPDATA%\\WebSharp\\workspaces";
    if (/Mac/i.test(ua))
      return "~/Library/Application Support/WebSharp/workspaces";
    return "~/.local/share/websharp/workspaces";
  }, []);

  const offlineCard = offline && (
    <section className="ws-card ws-offline-card">
      <div className="ws-row-inline" style={{ alignItems: "flex-start", gap: 14 }}>
        <M3StatusBadge kind="off" styleMode={appearance.style} size="md" />
        <div className="ws-min0" style={{ flex: 1 }}>
          <h2 className="ws-sec-title" style={{ marginBottom: 4 }}>
            {offline === "VERSION_MISMATCH"
              ? t("Version mismatch", "插件与本机 Runtime 版本不兼容")
              : t("Web# needs to reconnect", "暂时连不上这台电脑")}
          </h2>
          <p className="ws-muted-copy">
            {offline === "VERSION_MISMATCH"
              ? t(
                  "This extension and your local Web# runtime use different protocol versions. Update both to the latest release and reload the extension.",
                  "当前插件与本机 Web# 运行时的协议版本不一致。请同步更新至最新版本后刷新扩展。",
                )
              : t(
                  "Install or reopen the Web# local runtime (Windows / macOS / Linux), then retry.",
                  "请先安装或重新打开本机 Web# 运行时（支持 Windows / macOS / Linux），随后重试。",
                )}
          </p>
          <div className="ws-row-inline ws-wrap" style={{ marginTop: 12 }}>
            <button type="button" className="ws-btn primary sm" onClick={refresh}>
              <RefreshCw size={14} />
              {t("Retry", "重试连接")}
            </button>
            <a
              className="ws-btn tonal sm"
              href={REPO_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
            >
              {t("Download Web# Runtime", "下载本机 Web# 运行时")}
              <ArrowUpRight size={14} />
            </a>
          </div>
          <code className="ws-diag-inline">
            {offline} · ext v{extVersion} · {chrome.runtime.id}
          </code>
        </div>
      </div>
    </section>
  );

  const diagPayload = {
    id: chrome.runtime.id,
    extensionVersion: extVersion,
    runtimeVersion: status?.version ?? null,
    latestVersion: updateCheck?.latestVersion ?? null,
    offline: offline || null,
    sessions: status?.sessions ?? 0,
    style: appearance.style,
    metrics: metrics ?? null,
  };

  const applyPopupPreset = (presetKey: string) => {
    const p = POPUP_PRESETS[presetKey];
    if (!p) return;
    const next: PopupLayoutConfig = {
      width: p.width,
      height: p.height,
      cols: p.cols,
      aspect: p.aspect,
      activePreset: presetKey,
      decorSeq: popupLayout.decorSeq,
      items: structuredClone(p.items),
    };
    setPopupLayout(next);
    void chrome.storage.local.set({ popupLayout: next }).catch(() => {});
  };

  const saveEndpoints = (next: CustomEndpoint[]) => {
    setEndpoints(next);
    void chrome.storage.local.set({ customEndpoints: next }).catch(() => {});
  };

  const exportSkin = () => {
    const blob = new Blob(
      [JSON.stringify({ appearance, popupLayout }, null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "websharp-theme.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importSkin = (file: File) => {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const parsed = JSON.parse(String(rd.result || "{}")) as {
          appearance?: Partial<UiAppearance>;
          popupLayout?: PopupLayoutConfig;
        };
        if (parsed.appearance) updateAppearance(parsed.appearance);
        if (parsed.popupLayout && Array.isArray(parsed.popupLayout.items)) {
          setPopupLayout(parsed.popupLayout);
          void chrome.storage.local
            .set({ popupLayout: parsed.popupLayout })
            .catch(() => {});
        }
        setSkinNotice(t("Theme imported", "已导入皮肤配置"));
        setTimeout(() => setSkinNotice(""), 2500);
      } catch {
        setSkinNotice(t("Invalid JSON file", "无效的 JSON 文件"));
      }
    };
    rd.readAsText(file);
  };

  return (
    <div className={`ws-dash-shell ${railCollapsed ? "is-collapsed" : ""}`}>
      <GlassWallpaper />

      <aside className="ws-sidebar" aria-label={t("Navigation", "主导航")}>
        <div className="ws-sb-head">
          <div className="ws-sb-brand">
            <BrandMark size={28} />
            {!railCollapsed && <span className="ws-sb-brand-name">Web#</span>}
          </div>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label={t("Toggle sidebar", "折叠侧边栏")}
            onClick={() => setRailCollapsed((v) => !v)}
          >
            {railCollapsed ? (
              <PanelLeftOpen size={15} />
            ) : (
              <PanelLeftClose size={15} />
            )}
          </button>
        </div>

        <nav className="ws-sb-nav">
          {navItems.map(({ id, en, zh, Icon, badge }) => (
            <button
              key={id}
              type="button"
              className="ws-sb-item"
              aria-current={tab === id ? "page" : undefined}
              title={railCollapsed ? t(en, zh) : undefined}
              onClick={() => {
                setTab(id);
                setLogs(null);
              }}
            >
              <Icon size={17} strokeWidth={1.85} />
              {!railCollapsed && (
                <>
                  <span className="ws-sb-label">{t(en, zh)}</span>
                  {badge != null && (
                    <span className="ws-sb-badge ws-mono">{badge}</span>
                  )}
                </>
              )}
            </button>
          ))}
        </nav>

        <div className="ws-sb-foot">
          <button
            type="button"
            className="ws-sb-status"
            onClick={() => setTab("Settings")}
            title={
              status
                ? t(`Running v${status.version}`, `正在运行 v${status.version}`)
                : t("Runtime disconnected", "运行时未连接")
            }
          >
            <span className={`ws-live-dot ${status ? "" : "off"}`} />
            {!railCollapsed && (
              <span className="ws-sb-status-text">
                {status
                  ? `${t("Running", "正在运行")} v${status.version}`
                  : offline
                    ? t("Runtime disconnected", "运行时未连接")
                    : t("Connecting…", "连接中…")}
              </span>
            )}
          </button>
        </div>
      </aside>

      <main className="ws-dash-main dashboard">
        {error && (
          <div role="alert" className="ws-banner err">
            {error}
          </div>
        )}

        {/* PAGE 1: OVERVIEW */}
        {tab === "Overview" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head">
              <h1 className="ws-page-title">{t("Overview", "概览")}</h1>
              <div className="ws-page-actions">
                <button
                  type="button"
                  className="ws-btn soft sm"
                  onClick={refresh}
                >
                  <RefreshCw size={14} />
                  {t("Refresh", "刷新")}
                </button>
              </div>
            </div>

            {/* Hero Card + Version Status Place #1 */}
            <section className="ws-card ws-hero-card">
              <div className="ws-hero-left">
                <M3StatusBadge
                  kind={status ? "ok" : offline ? "off" : "idle"}
                  styleMode={appearance.style}
                  size="lg"
                />
                <div className="ws-min0">
                  <h2 className="ws-hero-title">
                    {status
                      ? t("Web# Runtime is running", "Web# 运行时正在运行")
                      : offline
                        ? t("Web# needs to reconnect", "暂时连不上本机运行时")
                        : t("Checking runtime…", "正在连接运行时…")}
                  </h2>
                  <div className="ws-hero-meta">
                    <span>
                      {t(
                        `${allSites.length} sites`,
                        `${allSites.length} 个站点`,
                      )}
                    </span>
                    <span>·</span>
                    <span>
                      {t(
                        `${activeJobs.length} running processes`,
                        `${activeJobs.length} 个运行中进程`,
                      )}
                    </span>
                    <span>·</span>
                    <span>
                      {t(
                        `${status?.sessions ?? 0} sessions`,
                        `${status?.sessions ?? 0} 个活跃会话`,
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Version Status Check #1: Extension + Runtime */}
              <div className="ws-ver-chips">
                <div className="ws-ver-chip">
                  <span className="ws-ver-name">
                    {t("Extension", "插件")}
                  </span>
                  <span className="ws-mono ws-ver-num">v{extVersion}</span>
                  <VersionBadge
                    current={extVersion}
                    updateCheck={updateCheck}
                    checking={checkingUpdate}
                    t={t}
                    onCheck={onCheckUpdate}
                  />
                </div>
                <div className="ws-ver-chip">
                  <span className="ws-ver-name">
                    {t("Runtime", "运行时")}
                  </span>
                  <span className="ws-mono ws-ver-num">
                    {status?.version ? `v${status.version}` : "—"}
                  </span>
                  <VersionBadge
                    current={status?.version}
                    updateCheck={updateCheck}
                    checking={checkingUpdate}
                    t={t}
                    onCheck={onCheckUpdate}
                  />
                </div>
              </div>
            </section>

            {offlineCard}

            {/* 270° Radial Arc Gauges */}
            <section className="ws-card">
              <div className="ws-sec-head">
                <span className="ws-sec-title">
                  {t("Local resources", "本机资源")}
                </span>
                <span className="ws-mono ws-muted-sm">
                  {metrics ? formatTime(metrics.timestamp) : "—"}
                </span>
              </div>
              <div className="ws-gauge-grid">
                <ArcGauge
                  id="ov_cpu"
                  value={cpuPct}
                  label="CPU"
                  sub={
                    metrics?.cpu.logicalCores
                      ? `${metrics.cpu.logicalCores} ${t("cores", "核")}`
                      : undefined
                  }
                  styleMode={appearance.style}
                  dark={dark}
                />
                <ArcGauge
                  id="ov_gpu"
                  value={gpuPct}
                  label="GPU"
                  sub={gpu?.name ? gpu.name.slice(0, 18) : undefined}
                  styleMode={appearance.style}
                  dark={dark}
                />
                <ArcGauge
                  id="ov_ram"
                  value={ramPct}
                  label="RAM"
                  sub={
                    metrics
                      ? `${formatBytesGb(metrics.memory.usedBytes)} / ${formatBytesGb(metrics.memory.totalBytes)}`
                      : undefined
                  }
                  styleMode={appearance.style}
                  dark={dark}
                />
              </div>
            </section>

            <div className="ws-two-col">
              {/* Active & Saved Sites */}
              <section className="ws-card">
                <div className="ws-sec-head">
                  <span className="ws-sec-title">
                    {t("Sites", "网站状态")}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ghost xs"
                    onClick={() => setTab("Permissions")}
                  >
                    {t("Manage", "管理")}
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                <div className="ws-list-stack">
                  {status && allSites.length ? (
                    allSites.slice(0, 5).map((o) => {
                      const g = status.grants.find((x) => x.origin === o);
                      const access =
                        status.identities[o]?.localAccess ??
                        g?.localAccess ??
                        "sandbox";
                      return (
                        <button
                          key={o}
                          type="button"
                          className="ws-row-item is-click"
                          onClick={() => jumpToSite(o)}
                        >
                          <div className="ws-row-main">
                            <Globe size={15} />
                            <span className="ws-row-title" dir="ltr">
                              {siteLabel(o, status)}
                            </span>
                          </div>
                          <div className="ws-row-inline">
                            <span
                              className={`ws-pill ${access === "global" ? "glob" : access === "none" ? "err" : "ok"}`}
                            >
                              {localAccessLabel(access, t)}
                            </span>
                            <span className="ws-pill">
                              {siteModeLabel(g?.mode ?? "basic", t)}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  ) : (
                    <div className="ws-empty-box">
                      {t("No active sites", "暂无活跃网站")}
                    </div>
                  )}
                </div>
              </section>

              {/* Recent Audit Activity */}
              <section className="ws-card">
                <div className="ws-sec-head">
                  <span className="ws-sec-title">
                    {t("Recent activity", "最近操作")}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ghost xs"
                    onClick={() => setTab("Audit")}
                  >
                    {t("All logs", "全部日志")}
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                <div className="ws-list-stack">
                  {auditEntries.length ? (
                    auditEntries.slice(0, 5).map((ev) => (
                      <div className="ws-row-item" key={ev.id}>
                        <div className="ws-row-main">
                          <span className="ws-mono ws-muted-sm">
                            {formatTime(ev.time)}
                          </span>
                          <span className="ws-row-title" dir="ltr">
                            {ev.site} · {ev.detail}
                          </span>
                        </div>
                        <span
                          className={`ws-pill ${ev.outcome === "deny" ? "err" : ev.outcome === "full" ? "pri" : "ok"}`}
                        >
                          {ev.outcome === "deny"
                            ? t("Blocked", "已拦截")
                            : ev.outcome === "full"
                              ? t("Full Access", "始终允许")
                              : t("Rule", "规则")}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="ws-empty-box">
                      {t("No activity recorded yet", "暂无操作记录")}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        {/* PAGE 2: SITES & PERMISSIONS */}
        {tab === "Permissions" &&
          (controls ? (
            <Permissions
              key={selectedSiteOverride}
              initial={selectedSiteOverride}
              {...controls}
            />
          ) : (
            <div className="ws-page-wrap">
              <div className="ws-page-head">
                <h1 className="ws-page-title">
                  {t("Sites & permissions", "网站与权限")}
                </h1>
              </div>
              {offlineCard || (
                <section className="ws-card">
                  <div className="ws-empty-box">
                    {t("Checking runtime…", "连接中…")}
                  </div>
                </section>
              )}
            </div>
          ))}

        {/* PAGE 3: SANDBOX & DIRECTORIES */}
        {tab === "Sandbox" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head">
              <h1 className="ws-page-title">
                {t("Sandbox & folders", "沙箱与目录")}
              </h1>
            </div>

            {offlineCard}

            <section className="ws-card">
              <div className="ws-sec-head ws-wrap">
                <div className="ws-row-inline">
                  <HardDrive size={17} />
                  <span className="ws-sec-title">
                    {t("Sandbox workspace directory", "沙箱默认工作目录")}
                  </span>
                </div>
                <button
                  type="button"
                  className="ws-btn tonal sm"
                  onClick={() => {
                    setMigrateDraft(
                      workspacePrefPath || defaultPlatformWorkspace,
                    );
                    setMigrateSaved(false);
                    setMigrateOpen(true);
                  }}
                >
                  <ArrowRightLeft size={14} />
                  {t("Migrate", "迁移")}
                </button>
              </div>
              <div className="ws-path-box ws-mono" dir="ltr">
                {workspacePrefPath || defaultPlatformWorkspace}
              </div>
              <div className="ws-muted-copy">
                {t(
                  "Each website in Sandbox mode receives its own isolated subdirectory automatically.",
                  "沙箱模式下的每个网站会自动分配独立的隔离工作子目录。",
                )}
              </div>
            </section>

            <section className="ws-card">
              <div className="ws-sec-head">
                <span className="ws-sec-title">
                  {t("Site isolation overview", "站点沙箱状态")}
                </span>
                <span className="ws-pill ws-mono">{allSites.length}</span>
              </div>
              <div className="ws-list-stack">
                {status && allSites.length ? (
                  allSites.map((origin) => {
                    const g = status.grants.find((x) => x.origin === origin);
                    const access =
                      status.identities[origin]?.localAccess ??
                      g?.localAccess ??
                      "sandbox";
                    const hasStorage =
                      !!status.identities[origin]?.storageGranted;
                    return (
                      <div className="ws-row-item" key={origin}>
                        <div className="ws-row-main">
                          <Globe size={15} />
                          <span className="ws-row-title" dir="ltr">
                            {siteLabel(origin, status)}
                          </span>
                        </div>
                        <div className="ws-row-inline">
                          {hasStorage && (
                            <span className="ws-pill ok">
                              {t("Workspace allocated", "已分配沙箱目录")}
                            </span>
                          )}
                          <span
                            className={`ws-pill ${access === "global" ? "glob" : access === "none" ? "err" : "ok"}`}
                          >
                            {localAccessLabel(access, t)}
                          </span>
                          <button
                            type="button"
                            className="ws-btn ghost xs"
                            onClick={() => jumpToSite(origin)}
                          >
                            {t("Configure", "配置")}
                          </button>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="ws-empty-box">
                    {t("No sites configured", "暂无站点记录")}
                  </div>
                )}
              </div>
            </section>

            <section className="ws-card">
              <div className="ws-sec-head">
                <span className="ws-sec-title">
                  {t("Mounted host directories", "已挂载外部目录")}
                </span>
                <span className="ws-pill ws-mono">
                  {status?.selections.length ?? 0}
                </span>
              </div>
              <div className="ws-list-stack">
                {status?.selections.length ? (
                  status.selections.map((sel) => (
                    <div className="ws-row-item" key={sel.id}>
                      <div className="ws-row-main">
                        <Folder size={15} />
                        <div className="ws-min0">
                          <div className="ws-row-title ws-mono" dir="ltr">
                            {sel.path}
                          </div>
                          <div className="ws-muted-sm">
                            {siteLabel(sel.origin, status)}
                          </div>
                        </div>
                      </div>
                      <div className="ws-row-inline">
                        <span
                          className={`ws-pill ${sel.access === "readwrite" ? "warn" : "ok"}`}
                        >
                          {sel.access === "readwrite"
                            ? t("Read & write", "读写")
                            : sel.access === "create"
                              ? t("Create", "仅新建")
                              : t("Read only", "只读")}
                        </span>
                        <button
                          type="button"
                          className="ws-btn soft xs"
                          disabled={busy}
                          onClick={() =>
                            change("release", {
                              origin: sel.origin,
                              id: sel.id,
                            })
                          }
                        >
                          {t("Remove", "移出")}
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="ws-empty-box">
                    {t("No external folders mounted", "暂无外部挂载目录")}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* PAGE 4: PROCESSES & MONITOR */}
        {tab === "Processes" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head">
              <h1 className="ws-page-title">
                {t("Processes & monitor", "进程与监控")}
              </h1>
              <span className="ws-mono ws-muted-sm">
                {metrics ? formatTime(metrics.timestamp) : "—"}
              </span>
            </div>

            {offlineCard}

            <section className="ws-card">
              <div className="ws-gauge-grid">
                <ArcGauge
                  id="pr_cpu"
                  value={cpuPct}
                  label="CPU"
                  sub={
                    metrics?.cpu.logicalCores
                      ? `${metrics.cpu.logicalCores} ${t("cores", "核")}`
                      : undefined
                  }
                  styleMode={appearance.style}
                  dark={dark}
                />
                <ArcGauge
                  id="pr_gpu"
                  value={gpuPct}
                  label="GPU"
                  sub={gpu?.name ? gpu.name.slice(0, 18) : undefined}
                  styleMode={appearance.style}
                  dark={dark}
                />
                <ArcGauge
                  id="pr_ram"
                  value={ramPct}
                  label="RAM"
                  sub={
                    metrics
                      ? `${formatBytesGb(metrics.memory.usedBytes)} / ${formatBytesGb(metrics.memory.totalBytes)}`
                      : undefined
                  }
                  styleMode={appearance.style}
                  dark={dark}
                />
              </div>
              {!!metrics?.gpu.length && (
                <div className="ws-row-inline ws-wrap" style={{ marginTop: 4 }}>
                  {metrics.gpu.map((g) => (
                    <span className="ws-pill" key={g.name}>
                      {g.name} · {Math.round(g.engineUtilization ?? 0)}%
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section className="ws-card">
              <div className="ws-sec-head ws-wrap">
                <span className="ws-sec-title">
                  {t("Tasks", "进程列表")}
                </span>
                <div className="ws-search-box" style={{ minWidth: 240 }}>
                  <Search size={14} />
                  <input
                    className="ws-field"
                    placeholder={t(
                      "Filter by site, ID or program",
                      "按网站、ID 或程序筛选",
                    )}
                    value={procQuery}
                    onChange={(e) => setProcQuery(e.target.value)}
                  />
                </div>
              </div>

              <div className="ws-list-stack">
                {status && !status.jobs.length && (
                  <div className="ws-empty-box">
                    {t("No tasks yet", "暂无任务")}
                  </div>
                )}
                {status?.jobs
                  .filter((j) =>
                    JSON.stringify(j)
                      .toLowerCase()
                      .includes(procQuery.toLowerCase()),
                  )
                  .map((j) => (
                    <div className="ws-proc-card" key={j.id}>
                      <div className="ws-proc-main">
                        <span className="ws-site-ico">
                          <Terminal size={15} />
                        </span>
                        <div className="ws-min0" style={{ flex: 1 }}>
                          <div className="ws-row-inline ws-wrap">
                            <span className="ws-row-title ws-mono">
                              {j.executable}
                            </span>
                            <span
                              className={`ws-pill ${running(j) ? "ok" : ""}`}
                            >
                              {j.state === "running"
                                ? t("Running", "运行中")
                                : j.state === "stopping"
                                  ? t("Stopping", "停止中")
                                  : j.state}
                            </span>
                            <span className="ws-pill">
                              {j.lifetime === "persistent"
                                ? t("Background", "后台运行")
                                : t("Ends with page", "随页面结束")}
                            </span>
                          </div>
                          <div className="ws-muted-sm ws-mono">
                            {siteLabel(j.origin, status)} · PID {j.pid} ·{" "}
                            {t("Exit", "退出码")} {j.exitCode ?? "—"} · {j.id}
                          </div>
                        </div>
                      </div>

                      <div className="ws-row-inline ws-wrap">
                        {(j.terminal ? ["pty"] : ["stdout", "stderr"]).map(
                          (channel) => (
                            <button
                              key={channel}
                              type="button"
                              className="ws-btn soft xs"
                              onClick={() =>
                                run(async () => {
                                  const res = await ask("admin.logs", {
                                    params: { id: j.id, channel },
                                  });
                                  setLogs({
                                    jobId: j.id,
                                    channel,
                                    text: res.text || "",
                                  });
                                })
                              }
                            >
                              {channelLabel(channel, lang)}
                            </button>
                          ),
                        )}
                        {running(j) && (
                          <>
                            <button
                              type="button"
                              className="ws-btn soft xs"
                              onClick={() =>
                                run(async () => {
                                  await ask("admin.stop", {
                                    params: { id: j.id, force: false },
                                  });
                                  await refresh();
                                })
                              }
                            >
                              {t("Stop", "停止")}
                            </button>
                            <button
                              type="button"
                              className="ws-btn danger xs"
                              onClick={() =>
                                run(async () => {
                                  if (
                                    confirm(
                                      t(
                                        "Force stop the process tree?",
                                        "强制停止进程树？",
                                      ),
                                    )
                                  ) {
                                    await ask("admin.stop", {
                                      params: { id: j.id, force: true },
                                    });
                                    await refresh();
                                  }
                                })
                              }
                            >
                              {t("Force stop", "强制停止")}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
              </div>

              {logs && (
                <div className="ws-console-box">
                  <div className="ws-sec-head">
                    <span className="ws-mono ws-muted-sm">
                      {channelLabel(logs.channel, lang)} · {logs.jobId}
                    </span>
                    <button
                      type="button"
                      className="ws-icon-btn"
                      onClick={() => setLogs(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <pre className="ws-console-pre">
                    {logs.text || t("(empty output)", "（无输出内容）")}
                  </pre>
                </div>
              )}
            </section>
          </div>
        )}

        {/* PAGE 5: ACTIVITY LOG (Split By Website / By Permission) */}
        {tab === "Audit" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head ws-wrap">
              <h1 className="ws-page-title">{t("Activity log", "操作日志")}</h1>
              <div className="ws-page-actions ws-wrap">
                <div className="ws-seg" role="group">
                  <button
                    type="button"
                    aria-pressed={auditView === "sites"}
                    onClick={() => {
                      setAuditView("sites");
                      setAuditKey("__all__");
                    }}
                  >
                    {t("By website", "按网站")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={auditView === "categories"}
                    onClick={() => {
                      setAuditView("categories");
                      setAuditKey("__all__");
                    }}
                  >
                    {t("By permission", "按权限")}
                  </button>
                </div>
                <button
                  type="button"
                  className="ws-btn soft sm"
                  onClick={() => {
                    const next = !auditPaused;
                    setAuditPaused(next);
                    void chrome.storage.local
                      .set({ auditPaused: next })
                      .catch(() => {});
                  }}
                >
                  {auditPaused ? <Play size={13} /> : <Pause size={13} />}
                  {auditPaused
                    ? t("Resume", "恢复记录")
                    : t("Pause", "暂停记录")}
                </button>
                <button
                  type="button"
                  className="ws-btn soft sm"
                  onClick={() => {
                    const blob = new Blob(
                      [JSON.stringify(filteredAudit, null, 2)],
                      { type: "application/json" },
                    );
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "websharp-activity-log.json";
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  <Download size={13} />
                  {t("Export", "导出")}
                </button>
                <button
                  type="button"
                  className="ws-btn danger sm"
                  onClick={() => {
                    setAuditEntries([]);
                    void chrome.storage.local
                      .set({ auditLog: [] })
                      .catch(() => {});
                  }}
                >
                  <Trash2 size={13} />
                  {t("Clear", "清空")}
                </button>
              </div>
            </div>

            <div className="ws-split-layout">
              <aside className="ws-card ws-sublist-card">
                <div className="ws-site-list">
                  <button
                    type="button"
                    className="ws-site-item"
                    aria-selected={auditKey === "__all__"}
                    onClick={() => setAuditKey("__all__")}
                  >
                    <span className="ws-site-name">
                      {auditView === "sites"
                        ? t("All websites", "全部网站")
                        : t("All permissions", "全部权限")}
                    </span>
                    <span className="ws-pill ws-mono">
                      {auditEntries.length}
                    </span>
                  </button>

                  {auditView === "sites"
                    ? auditSites.map(([siteName, count]) => (
                        <button
                          key={siteName}
                          type="button"
                          className="ws-site-item"
                          aria-selected={auditKey === siteName}
                          onClick={() => setAuditKey(siteName)}
                        >
                          <span className="ws-row-inline ws-min0">
                            <Globe size={14} />
                            <span className="ws-site-name" dir="ltr">
                              {siteName}
                            </span>
                          </span>
                          <span className="ws-pill ws-mono">{count}</span>
                        </button>
                      ))
                    : (["localAccess", ...groups] as PermissionGroup[]).map(
                        (cat) => {
                          const Icon =
                            cat === "localAccess"
                              ? localAccessMeta.Icon
                              : categories[cat].Icon;
                          const count = auditCatCounts.get(cat) ?? 0;
                          return (
                            <button
                              key={cat}
                              type="button"
                              className="ws-site-item"
                              aria-selected={auditKey === cat}
                              onClick={() => setAuditKey(cat)}
                            >
                              <span className="ws-row-inline ws-min0">
                                <Icon size={14} />
                                <span className="ws-site-name">
                                  {categoryName(cat, t)}
                                </span>
                              </span>
                              <span className="ws-pill ws-mono">{count}</span>
                            </button>
                          );
                        },
                      )}
                </div>
              </aside>

              <section className="ws-card">
                <div className="ws-sec-head ws-wrap">
                  <div className="ws-search-box" style={{ flex: 1, minWidth: 180 }}>
                    <Search size={14} />
                    <input
                      className="ws-field"
                      value={auditSearch}
                      placeholder={t("Search logs…", "搜索日志…")}
                      onChange={(e) => setAuditSearch(e.target.value)}
                    />
                  </div>
                  <div className="ws-seg">
                    {(
                      [
                        ["all", t("All", "全部")],
                        ["full", t("Full Access", "始终允许")],
                        ["rule", t("Rule", "规则")],
                        ["deny", t("Blocked", "已拦截")],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={auditOutcome === k}
                        onClick={() => setAuditOutcome(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ws-list-stack">
                  {filteredAudit.length ? (
                    filteredAudit.map((ev) => (
                      <div className="ws-row-item" key={ev.id}>
                        <div className="ws-row-main">
                          <span className="ws-mono ws-muted-sm">
                            {formatTime(ev.time)}
                          </span>
                          <span className="ws-pill pri">
                            {categoryName(ev.category, t)}
                          </span>
                          <div className="ws-min0">
                            <div className="ws-row-title" dir="ltr">
                              {ev.site}
                            </div>
                            <div className="ws-muted-sm ws-mono">
                              {ev.op} · {ev.detail}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`ws-pill ${ev.outcome === "deny" ? "err" : ev.outcome === "full" ? "pri" : "ok"}`}
                        >
                          {ev.outcome === "deny"
                            ? t("Blocked", "已拦截")
                            : ev.outcome === "full"
                              ? t("Full Access", "始终允许")
                              : t("Rule", "规则")}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="ws-empty-box">
                      {t("No matching activity logs", "暂无匹配的操作日志")}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        {/* PAGE 6: APPEARANCE & EXTENSIONS */}
        {tab === "Customize" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head">
              <h1 className="ws-page-title">
                {t("Appearance & extensions", "外观与扩展")}
              </h1>
              {skinNotice && <span className="ws-pill ok">{skinNotice}</span>}
            </div>

            <section className="ws-card">
              <div className="ws-sec-head">
                <span className="ws-sec-title">
                  {t("Visual style", "界面风格")}
                </span>
                <span className="ws-muted-sm">
                  {t("Synced with Popup", "弹窗与详细页面实时同步")}
                </span>
              </div>
              <div className="ws-style-cards">
                {(
                  [
                    ["m3e", "Material 3 Expressive", "M3E"],
                    ["minimal", "Minimal", "极简"],
                    ["glass", "iOS Liquid Glass", "iOS 玻璃"],
                  ] as [UiStyle, string, string][]
                ).map(([st, en, zh]) => (
                  <button
                    key={st}
                    type="button"
                    className={`ws-style-card is-${st}`}
                    aria-pressed={appearance.style === st}
                    onClick={() => updateAppearance({ style: st })}
                  >
                    <div className={`ws-style-thumb thumb-${st}`}>
                      <span className="t-bar" />
                      <span className="t-cards">
                        <i />
                        <i />
                      </span>
                    </div>
                    <div className="ws-style-name">{t(en, zh)}</div>
                  </button>
                ))}
              </div>

              <div className="ws-two-col" style={{ marginTop: 8 }}>
                <div className="ws-opt-box">
                  <span className="ws-opt-label">
                    {t("Color mode", "明暗模式")}
                  </span>
                  <div className="ws-seg full">
                    {(
                      [
                        ["normal", t("System", "跟随系统")],
                        ["light", t("Light", "浅色")],
                        ["dark", t("Dark", "深色")],
                      ] as [ThemeMode, string][]
                    ).map(([m, lbl]) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={appearance.theme === m}
                        onClick={() => updateAppearance({ theme: m })}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ws-opt-box">
                  <span className="ws-opt-label">
                    {t("Accent color", "主题强调色")}
                  </span>
                  <div className="ws-color-row">
                    {SEEDS.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className="ws-color-chip"
                        aria-pressed={
                          !appearance.customAccent && appearance.seed === s.id
                        }
                        style={{ background: s.color }}
                        title={lang === "zh" ? s.zh : s.en}
                        onClick={() =>
                          updateAppearance({
                            seed: s.id as SeedColor,
                            customAccent: "",
                          })
                        }
                      />
                    ))}
                    <label
                      className={`ws-hex-pill ${appearance.customAccent ? "is-active" : ""}`}
                      title={t("Custom color", "自选主题色")}
                    >
                      <input
                        type="color"
                        value={appearance.customAccent || "#5648D8"}
                        onChange={(e) =>
                          updateAppearance({ customAccent: e.target.value })
                        }
                      />
                      <span className="ws-mono" style={{ fontSize: 11 }}>
                        {appearance.customAccent
                          ? appearance.customAccent.toUpperCase()
                          : t("Custom", "自选")}
                      </span>
                    </label>
                  </div>
                </div>
              </div>
            </section>

            {/* Popup Presets & Skin Import/Export */}
            <section className="ws-card">
              <div className="ws-sec-head ws-wrap">
                <span className="ws-sec-title">
                  {t("Popup layout & skin", "弹窗布局与皮肤包")}
                </span>
                <div className="ws-row-inline">
                  <button
                    type="button"
                    className="ws-btn soft sm"
                    onClick={exportSkin}
                  >
                    <Download size={13} />
                    {t("Export JSON", "导出皮肤")}
                  </button>
                  <label className="ws-btn tonal sm" style={{ cursor: "pointer" }}>
                    <Upload size={13} />
                    {t("Import JSON", "导入皮肤")}
                    <input
                      type="file"
                      accept="application/json"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) importSkin(f);
                      }}
                    />
                  </label>
                </div>
              </div>
              <div className="ws-seg">
                {Object.entries(POPUP_PRESETS).map(([k, p]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={popupLayout.activePreset === k}
                    onClick={() => applyPopupPreset(k)}
                  >
                    {lang === "zh" ? p.zh : p.en}
                  </button>
                ))}
              </div>
            </section>

            {/* Custom API Endpoints */}
            <section className="ws-card">
              <div className="ws-sec-head">
                <div className="ws-row-inline">
                  <Sparkles size={16} />
                  <span className="ws-sec-title">
                    {t("Custom API endpoints", "自定义接口")}
                  </span>
                </div>
                <span className="ws-pill ws-mono">{endpoints.length}</span>
              </div>

              <div className="ws-row-inline ws-wrap">
                <input
                  className="ws-field"
                  style={{ width: 160 }}
                  placeholder={t("Name", "名称")}
                  value={newEpName}
                  onChange={(e) => setNewEpName(e.target.value)}
                />
                <input
                  className="ws-field"
                  style={{ flex: 1, minWidth: 200 }}
                  placeholder="http://127.0.0.1:11434/api/tags"
                  value={newEpUrl}
                  onChange={(e) => setNewEpUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="ws-btn primary sm"
                  onClick={() => {
                    const name = newEpName.trim();
                    const url = newEpUrl.trim();
                    if (!name || !/^https?:\/\//i.test(url)) return;
                    saveEndpoints([
                      ...endpoints,
                      {
                        id: `ep_${Date.now()}`,
                        name,
                        url,
                        enabled: true,
                      },
                    ]);
                    setNewEpName("");
                    setNewEpUrl("");
                  }}
                >
                  <Plus size={14} />
                  {t("Add", "添加")}
                </button>
              </div>

              <div className="ws-list-stack">
                {endpoints.length ? (
                  endpoints.map((ep) => (
                    <div className="ws-row-item" key={ep.id}>
                      <div className="ws-row-main">
                        <div className="ws-min0">
                          <div className="ws-row-title">{ep.name}</div>
                          <div className="ws-muted-sm ws-mono" dir="ltr">
                            {ep.url}
                          </div>
                        </div>
                      </div>
                      <div className="ws-row-inline">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={ep.enabled}
                          className="ws-switch is-sm"
                          onClick={() =>
                            saveEndpoints(
                              endpoints.map((x) =>
                                x.id === ep.id
                                  ? { ...x, enabled: !x.enabled }
                                  : x,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="ws-btn danger xs"
                          onClick={() =>
                            saveEndpoints(
                              endpoints.filter((x) => x.id !== ep.id),
                            )
                          }
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="ws-empty-box">
                    {t("No custom endpoints", "暂未添加自定义接口")}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* PAGE 7: SETTINGS & DIAGNOSTICS (NO TRAY OPTION!) */}
        {tab === "Settings" && (
          <div className="ws-page-wrap">
            <div className="ws-page-head">
              <h1 className="ws-page-title">
                {t("Settings & diagnostics", "设置与诊断")}
              </h1>
            </div>

            {/* General Preferences — NO Tray Option */}
            <section className="ws-card">
              <div className="ws-sec-head">
                <span className="ws-sec-title">{t("General", "通用设置")}</span>
              </div>
              <div className="ws-setting-row">
                <span>{t("Language", "界面语言")}</span>
                <div className="ws-seg">
                  <button
                    type="button"
                    aria-pressed={lang === "zh"}
                    onClick={() => updateAppearance({ lang: "zh" })}
                  >
                    中文
                  </button>
                  <button
                    type="button"
                    aria-pressed={lang === "en"}
                    onClick={() => updateAppearance({ lang: "en" })}
                  >
                    English
                  </button>
                </div>
              </div>
              <div className="ws-setting-row">
                <span>{t("Runtime connection", "运行时连接")}</span>
                <div className="ws-row-inline">
                  {status ? (
                    <button
                      type="button"
                      className="ws-btn danger sm"
                      onClick={() =>
                        run(async () => {
                          if (
                            confirm(
                              t(
                                "Disconnect web sessions? Persistent tasks will continue.",
                                "断开网页会话？持久任务会继续运行。",
                              ),
                            )
                          ) {
                            await ask("disconnect");
                            await refresh();
                          }
                        })
                      }
                    >
                      {t("Disconnect", "断开会话")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="ws-btn primary sm"
                      onClick={refresh}
                    >
                      {t("Retry", "重试连接")}
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Version Status Place #2: Extension + Runtime Latest Check */}
            <section className="ws-card">
              <div className="ws-sec-head ws-wrap">
                <span className="ws-sec-title">
                  {t("Versions & updates", "版本与更新")}
                </span>
                <div className="ws-row-inline">
                  <button
                    type="button"
                    className="ws-btn tonal sm"
                    disabled={checkingUpdate}
                    onClick={onCheckUpdate}
                  >
                    <RefreshCw size={13} />
                    {checkingUpdate
                      ? t("Checking…", "检查中…")
                      : t("Check updates", "检查更新")}
                  </button>
                  <a
                    className="ws-btn soft sm"
                    href={updateCheck?.releaseUrl || REPO_RELEASES_URL}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("Releases", "发布页")}
                    <ArrowUpRight size={13} />
                  </a>
                </div>
              </div>

              <div className="ws-list-stack">
                <div className="ws-row-item">
                  <div className="ws-row-main">
                    <span className="ws-row-title">
                      {t("Web# Browser Extension", "Web# 浏览器插件")}
                    </span>
                  </div>
                  <div className="ws-row-inline">
                    <span className="ws-mono ws-ver-num">v{extVersion}</span>
                    <VersionBadge
                      current={extVersion}
                      updateCheck={updateCheck}
                      checking={checkingUpdate}
                      t={t}
                      onCheck={onCheckUpdate}
                    />
                  </div>
                </div>

                <div className="ws-row-item">
                  <div className="ws-row-main">
                    <span className="ws-row-title">
                      {t("Web# Local Runtime", "Web# 本机运行时")}
                    </span>
                  </div>
                  <div className="ws-row-inline">
                    <span className="ws-mono ws-ver-num">
                      {status?.version ? `v${status.version}` : "—"}
                    </span>
                    <VersionBadge
                      current={status?.version}
                      updateCheck={updateCheck}
                      checking={checkingUpdate}
                      t={t}
                      onCheck={onCheckUpdate}
                    />
                  </div>
                </div>
              </div>

              {updateCheck?.checkedAt && (
                <div className="ws-muted-sm">
                  {t("Last checked: ", "上次检查：")}
                  {formatTime(updateCheck.checkedAt)}
                  {updateCheck.latestVersion &&
                    ` · ${t("Latest release", "最新发布")} v${updateCheck.latestVersion}`}
                </div>
              )}
            </section>

            {/* Diagnostics */}
            <section className="ws-card">
              <div className="ws-sec-head ws-wrap">
                <span className="ws-sec-title">
                  {t("Diagnostics", "诊断信息")}
                </span>
                <div className="ws-row-inline">
                  <button
                    type="button"
                    className="ws-btn soft sm"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(JSON.stringify(diagPayload, null, 2))
                        .then(() => {
                          setCopiedDiag(true);
                          setTimeout(() => setCopiedDiag(false), 1800);
                        })
                        .catch(() => {});
                    }}
                  >
                    <Copy size={13} />
                    {copiedDiag ? t("Copied", "已复制") : t("Copy JSON", "复制")}
                  </button>
                  <a
                    className="ws-btn soft sm"
                    download="websharp.json"
                    href={
                      "data:application/json," +
                      encodeURIComponent(JSON.stringify(diagPayload, null, 2))
                    }
                  >
                    <Download size={13} />
                    {t("Export JSON", "导出 JSON")}
                  </a>
                </div>
              </div>
              <pre className="ws-console-pre">
                {JSON.stringify(diagPayload, null, 2)}
              </pre>
            </section>
          </div>
        )}
      </main>

      {/* Sandbox Directory Migration Modal */}
      {migrateOpen && (
        <div
          className="ws-modal-backdrop open"
          onClick={(e) => e.target === e.currentTarget && setMigrateOpen(false)}
        >
          <div className="ws-modal-card">
            <div className="ws-sec-head">
              <h3>{t("Migrate sandbox directory", "迁移沙箱工作目录")}</h3>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={() => setMigrateOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="ws-opt-box">
              <span className="ws-opt-label">
                {t("Target directory", "目标目录路径")}
              </span>
              <input
                className="ws-field ws-mono"
                dir="ltr"
                value={migrateDraft}
                placeholder={defaultPlatformWorkspace}
                onChange={(e) => setMigrateDraft(e.target.value)}
              />
            </div>

            <div className="ws-muted-copy">
              {t(
                "Saves your target sandbox workspace path preference. Move existing site folders to the target directory and point Web# Runtime to it on next launch.",
                "保存目标沙箱工作目录配置。迁移已有数据时，请先停止运行中的进程，将原工作目录移动至新路径后重启本机 Runtime。",
              )}
            </div>

            {migrateSaved && (
              <div className="ws-pill ok">
                <CheckCircle2 size={12} />
                {t("Migration path saved", "迁移路径已保存")}
              </div>
            )}

            <div className="ws-modal-actions">
              <button
                type="button"
                className="ws-btn soft sm"
                onClick={() => setMigrateOpen(false)}
              >
                {t("Close", "关闭")}
              </button>
              <button
                type="button"
                className="ws-btn primary sm"
                onClick={() => {
                  const val = migrateDraft.trim();
                  setWorkspacePrefPath(val);
                  void chrome.storage.local
                    .set({ sandboxWorkspacePath: val })
                    .catch(() => {});
                  setMigrateSaved(true);
                }}
              >
                {t("Save path", "保存迁移路径")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
