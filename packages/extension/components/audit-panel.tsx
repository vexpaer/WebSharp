import { useMemo, useState } from "react";
import { Download, Globe, Pause, Play, Search, Trash2 } from "lucide-react";
import {
  normalizeAuditSource,
  type AuditEntry,
  type AuditSource,
} from "../audit";
import {
  categories,
  categoryName,
  groups,
  localAccessMeta,
  type PermissionGroup,
  type Translate,
} from "../categories";

export function auditSourceMeta(
  raw: unknown,
  t: Translate,
): { label: string; tone: "ok" | "pri" | "err" | "warn" } {
  const src = normalizeAuditSource(raw);
  switch (src) {
    case "once":
      return { label: t("Once", "本次允许"), tone: "ok" };
    case "remembered":
      return { label: t("Remembered", "已记规则"), tone: "ok" };
    case "policy":
      return { label: t("Policy", "分类策略"), tone: "pri" };
    case "implicit":
      return { label: t("Implicit", "隐式授权"), tone: "ok" };
    case "full":
      return { label: t("Full Access", "始终允许"), tone: "pri" };
    case "denied":
      return { label: t("Denied", "已拦截"), tone: "err" };
  }
}

function formatAuditTime(ts: number): string {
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

export function AuditPanel({
  entries,
  paused,
  t,
  busy,
  error,
  onTogglePause,
  onClear,
}: {
  entries: AuditEntry[];
  paused: boolean;
  t: Translate;
  busy: boolean;
  error: string;
  onTogglePause: () => void;
  onClear: () => void;
}) {
  const [auditView, setAuditView] = useState<"sites" | "categories">("sites");
  const [auditKey, setAuditKey] = useState("__all__");
  const [auditOutcome, setAuditOutcome] = useState<"all" | AuditSource>("all");
  const [auditSearch, setAuditSearch] = useState("");

  const normalizedEntries = useMemo(
    () =>
      entries.map((e) => ({
        ...e,
        outcome: normalizeAuditSource(e.outcome),
      })),
    [entries],
  );

  const auditSites = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of normalizedEntries) {
      map.set(e.site, (map.get(e.site) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [normalizedEntries]);

  const auditCatCounts = useMemo(() => {
    const map = new Map<PermissionGroup, number>();
    for (const e of normalizedEntries) {
      map.set(e.category, (map.get(e.category) ?? 0) + 1);
    }
    return map;
  }, [normalizedEntries]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return normalizedEntries.filter((e) => {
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
  }, [normalizedEntries, auditKey, auditView, auditOutcome, auditSearch]);

  return (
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
            disabled={busy} onClick={onTogglePause}
          >
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? t("Resume", "恢复记录") : t("Pause", "暂停记录")}
          </button>
          <button
            type="button"
            className="ws-btn soft sm"
            onClick={() => {
              const blob = new Blob([JSON.stringify(filteredAudit, null, 2)], {
                type: "application/json",
              });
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
          <button type="button" className="ws-btn danger sm" disabled={busy} onClick={onClear}>
            <Trash2 size={13} />
            {t("Clear", "清空")}
          </button>
        </div>
      </div>

      {error && <div role="alert">{error}</div>}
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
                {normalizedEntries.length}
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
              : (["localAccess", ...groups] as PermissionGroup[]).map((cat) => {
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
                })}
          </div>
        </aside>

        <section className="ws-card">
          <div className="ws-sec-head ws-wrap">
            <div className="ws-search-box" style={{ flex: 1, minWidth: 160 }}>
              <Search size={14} />
              <input
                className="ws-field"
                value={auditSearch}
                placeholder={t("Search logs…", "搜索日志…")}
                onChange={(e) => setAuditSearch(e.target.value)}
              />
            </div>
            <div className="ws-seg ws-wrap">
              {(
                [
                  ["all", t("All", "全部")],
                  ["once", t("Once", "本次")],
                  ["remembered", t("Remembered", "规则")],
                  ["implicit", t("Implicit", "隐式")],
                  ["policy", t("Policy", "策略")],
                  ["full", t("Full", "始终")],
                  ["denied", t("Denied", "拦截")],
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
              filteredAudit.map((ev) => {
                const badge = auditSourceMeta(ev.outcome, t);
                return (
                  <div className="ws-row-item" key={ev.id}>
                    <div className="ws-row-main">
                      <span className="ws-mono ws-muted-sm">
                        {formatAuditTime(ev.time)}
                      </span>
                      <span className="ws-pill pri">
                        {categoryName(ev.category, t)}
                      </span>
                      <div className="ws-min0">
                        <div className="ws-row-title" dir="ltr">
                          {ev.site}
                        </div>
                        <div className="ws-muted-sm ws-mono">
                          {ev.detail && ev.detail !== ev.op
                            ? `${ev.op} · ${ev.detail}`
                            : ev.op}
                        </div>
                      </div>
                    </div>
                    <span className={`ws-pill ${badge.tone}`}>
                      {badge.label}
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="ws-empty-box">
                {t("No matching activity logs", "暂无匹配的操作日志")}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
