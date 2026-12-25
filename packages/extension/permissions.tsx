import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Globe,
  FileText,
  Search,
  Folder,
  Plus,
  LockKeyhole,
  ArrowUpRight,
  HardDrive,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { displaySite, grantKey } from "./site";
import {
  categories,
  groups,
  localAccessMeta,
  categoryName,
  type Category,
  type PermissionGroup,
  type Translate,
} from "./categories";
import type {
  AppIdentity,
  JobInfo,
  LocalAccess,
  SystemSnapshot,
} from "../web-sdk/types";

export type Policy = "ask" | "deny" | "selected" | "metrics" | "list";

export type Grant = {
  origin: string;
  mode: "basic" | "blocked" | "full";
  localAccess?: LocalAccess;
  identity?: AppIdentity;
  lastOrigin?: string;
  rules?: Record<
    string,
    {
      op?: string;
      category: PermissionGroup;
      decision: string;
      background?: boolean;
      destination?: string;
      method?: string;
    }
  >;
  policies?: Partial<Record<Category, Policy>>;
};

export type Status = {
  snapshot: SystemSnapshot;
  version: string;
  origins: string[];
  identities: Record<
    string,
    {
      location: string;
      identity?: AppIdentity;
      localAccess?: LocalAccess;
      storageGranted?: boolean;
    }
  >;
  labels: Map<string, string>;
  grants: Grant[];
  selections: {
    id: string;
    origin: string;
    path: string;
    access: string;
    doc: string;
  }[];
  jobs: (JobInfo & { origin: string; executable: string; terminal: boolean })[];
  sessions: number;
};

export type Controls = {
  status: Status;
  t: Translate;
  busy: boolean;
  change: (op: string, data: object) => void;
  viewJobs: () => void;
};

export const running = (j: JobInfo) =>
  ["running", "stopping"].includes(j.state);

export const LOCAL_SCOPED_CATEGORIES: Category[] = [
  "files",
  "monitor",
  "terminal",
  "programs",
];

const LOCAL_TIERS: LocalAccess[] = ["none", "sandbox", "global"];

export function siteLabels({
  grants,
  identities,
}: Pick<Status, "grants" | "identities">) {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const grant of grants) {
    if (grant.origin.startsWith("sha256:") && grant.lastOrigin)
      labels.set(grant.origin, displaySite(grant.lastOrigin));
  }
  for (const [key, live] of Object.entries(identities)) {
    if (key.startsWith("sha256:")) labels.set(key, displaySite(live.location));
  }
  for (const path of labels.values())
    counts.set(path, (counts.get(path) ?? 0) + 1);
  for (const [key, path] of labels) {
    if (counts.get(path)! > 1) labels.set(key, key.slice(7, 15) + " · " + path);
  }
  return labels;
}

export function siteLabel(origin: string, status: Status) {
  return (
    status.labels.get(origin) ?? displaySite(origin).replace(/^https:\/\//, "")
  );
}

export function identityFor(status: Status, origin: string) {
  return (
    status.identities[origin]?.identity ??
    status.grants.find((g) => g.origin === origin)?.identity
  );
}

export function limitedAccess(status: Status, origin: string) {
  const id = identityFor(status, origin);
  return (
    id?.mode === "unverified" ||
    !!(id && "hasExternalScripts" in id && id.hasExternalScripts)
  );
}

export function siteModeLabel(mode: Grant["mode"], t: Translate) {
  if (mode === "full") return t("Full Access", "始终允许");
  if (mode === "blocked") return t("Blocked", "已禁用");
  return t("By rule", "规则模式");
}

export function localAccessLabel(level: LocalAccess, t: Translate) {
  if (level === "none") return t("No access", "禁止访问");
  if (level === "global") return t("Global", "全局");
  return t("Sandboxed", "沙箱");
}

export function LocalAccessBar({
  origin,
  status,
  t,
  busy,
  change,
  inline,
}: Controls & { origin: string; inline?: boolean }) {
  const grant = status.grants.find((g) => g.origin === origin);
  const mode = grant?.mode ?? "basic";
  const persisted: LocalAccess = grant?.localAccess ?? "sandbox";
  const live = status.identities[origin]?.localAccess;
  const sessionGlobal = live === "global" && persisted !== "global";
  const globalDenied = Object.values(grant?.rules ?? {}).some(
    (r) => r.category === "localAccess" && r.decision === "deny",
  );
  const limited = limitedAccess(status, origin);
  const activeJobs = status.jobs.filter((j) => j.origin === origin && running(j));

  const chooseTier = (next: LocalAccess) => {
    if (
      (next === persisted &&
        !(next === "sandbox" && (sessionGlobal || globalDenied))) ||
      busy ||
      mode === "blocked"
    )
      return;
    if (next === "none") {
      const stop =
        activeJobs.length > 0 &&
        confirm(
          siteLabel(origin, status) +
            "\n\n" +
            t(
              "Also force stop this site's running tasks?",
              "同时强制停止此网站正在运行的任务吗？",
            ),
        );
      change("localAccess", { origin, localAccess: "none", stop });
      return;
    }
    // Instant toggle for sandbox and global (no extra modal per user preference)
    change("localAccess", { origin, localAccess: next });
  };

  return (
    <div className={`ws-mode-bar ${inline ? "is-inline" : ""}`}>
      {!inline && (
        <div className="ws-row-inline">
          <span className="ws-bar-title">
            {t("Local access", "运行环境")}
          </span>
          {sessionGlobal && (
            <span className="ws-pill glob">
              {t("Session global", "本次会话全局")}
            </span>
          )}
        </div>
      )}
      <div
        className="ws-mode-pair"
        role="radiogroup"
        aria-label={t("Local access", "本地访问权限")}
      >
        {LOCAL_TIERS.map((tier) => {
          const checked = persisted === tier;
          const disabled =
            busy || mode === "blocked" || (limited && tier === "global");
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              className={`ws-mode-opt is-${tier}`}
              onClick={() => chooseTier(tier)}
            >
              <span className="ws-m-radio" aria-hidden="true" />
              <span>{localAccessLabel(tier, t)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Diagonal-slashed 3-part oval pill: Block all / By rule / Full Access */
export function SlashModePill({
  mode,
  limited,
  busy,
  t,
  onChange,
}: {
  mode: Grant["mode"];
  limited: boolean;
  busy: boolean;
  t: Translate;
  onChange: (next: Grant["mode"]) => void;
}) {
  return (
    <div
      className="ws-slash-pill"
      role="group"
      aria-label={t("Site access mode", "站点权限总控")}
    >
      <button
        type="button"
        className="sp-left"
        aria-pressed={mode === "blocked"}
        disabled={busy}
        onClick={() => onChange("blocked")}
      >
        {t("Block all", "全部禁用")}
      </button>
      <button
        type="button"
        className="sp-mid"
        aria-pressed={mode === "basic"}
        disabled={busy}
        onClick={() => onChange("basic")}
      >
        {t("By rule", "全部规则")}
      </button>
      <button
        type="button"
        className="sp-right"
        aria-pressed={mode === "full"}
        disabled={busy || limited}
        onClick={() => onChange("full")}
      >
        {t("Full Access", "全部始终允许")}
      </button>
    </div>
  );
}

type RowProps = Controls & {
  origin: string;
  group: Category;
  byCategory?: boolean;
  visit?: () => void;
};

function PermissionRow({
  origin,
  group,
  byCategory,
  visit,
  status,
  t,
  busy,
  change,
  viewJobs,
}: RowProps) {
  const grant = status.grants.find((g) => g.origin === origin);
  const mode = grant?.mode ?? "basic";
  const managed = mode === "basic";
  const localAccess: LocalAccess =
    status.identities[origin]?.localAccess ?? grant?.localAccess ?? "sandbox";
  const localBlocked =
    localAccess === "none" && LOCAL_SCOPED_CATEGORIES.includes(group);
  const policy = grant?.policies?.[group] ?? "ask";
  const enabled = managed && policy !== "deny";
  const meta = categories[group];
  const Icon = byCategory ? Globe : meta.Icon;
  const title = byCategory ? siteLabel(origin, status) : categoryName(group, t);
  const rules = Object.values(grant?.rules ?? {}).filter(
    (r) => r.category === group || (group === "background" && r.background),
  );
  const allowed = rules.filter((r) => r.decision === "always").length;
  const denied = rules.length - allowed;
  const sessionStorage =
    group === "files" && !!status.identities[origin]?.storageGranted;
  const files =
    group === "files"
      ? status.selections.filter((x) => x.origin === origin)
      : [];
  const jobs = status.jobs.filter(
    (j) =>
      j.origin === origin &&
      running(j) &&
      (group === "background"
        ? j.lifetime === "persistent"
        : group === "terminal"
          ? j.terminal || j.shell
          : group === "programs" && !j.terminal && !j.shell),
  );
  const monitorBlocked =
    group === "monitor" &&
    ["deny", "selected"].includes(grant?.policies?.files ?? "ask");

  const setPolicy = (next: Policy) =>
    change("policy", { origin, category: group, policy: next });

  const summary: string[] = [];
  if (!managed) summary.push(siteModeLabel(mode, t));
  else if (localBlocked) summary.push(t("No local access", "禁止本地访问"));
  else if (!enabled) summary.push(t("Blocked", "无权限"));
  else if (monitorBlocked) summary.push(t("Restricted", "受文件限制"));
  else {
    if (policy !== "ask" && "option" in meta)
      summary.push(t(meta.option[1], meta.option[2]));
    if (group === "files" && sessionStorage && !allowed)
      summary.push(t("Workspace active", "已分配目录"));
    if (allowed) summary.push(t(`${allowed} allowed`, `${allowed} 条允许`));
    if (denied) summary.push(t(`${denied} denied`, `${denied} 条拒绝`));
    if (files.length)
      summary.push(t(`${files.length} selected`, `${files.length} 项目录`));
    if (!summary.length) summary.push(t("Rule", "规则"));
  }
  if (jobs.length)
    summary.push(t(`${jobs.length} running`, `${jobs.length} 运行中`));

  const canReset = enabled && !!rules.length;
  const switchName =
    t("Allow requests for ", "允许申请") +
    categoryName(group, t) +
    " · " +
    siteLabel(origin, status);

  return (
    <div className={`ws-perm-card permission ${group}`}>
      <div className="ws-perm-line">
        <details className="ws-perm-details">
          <summary className="ws-perm-summary">
            <span className="ws-perm-ico">
              <Icon size={16} strokeWidth={1.8} />
            </span>
            <span className="ws-perm-text">
              <b dir="auto">{title}</b>
              <small
                className={
                  !localBlocked && (jobs.length || files.length || sessionStorage)
                    ? "ws-accent"
                    : ""
                }
              >
                {summary.join(" · ")}
              </small>
            </span>
            <ChevronRight
              size={14}
              className="ws-perm-chev"
              aria-hidden="true"
            />
          </summary>

          <div className="ws-perm-scope">
            {managed && enabled && "option" in meta && (
              <label className="ws-scope-select-row">
                <span>{t("Access", "访问方式")}</span>
                <select
                  className="ws-field ws-field-sm"
                  aria-label={title + t(" access", "访问方式")}
                  disabled={busy}
                  value={policy}
                  onChange={(e) => setPolicy(e.target.value as Policy)}
                >
                  <option value="ask">
                    {t("Ask when needed", "按需询问")}
                  </option>
                  <option
                    value={meta.option[0]}
                    disabled={
                      group !== "files" && limitedAccess(status, origin)
                    }
                  >
                    {t(meta.option[1], meta.option[2])}
                  </option>
                </select>
              </label>
            )}
            {!!jobs.length && (
              <div className="ws-scope-row">
                <span>
                  {t(
                    `${jobs.length} active task(s)`,
                    `${jobs.length} 个运行中任务`,
                  )}
                </span>
                <button
                  type="button"
                  className="ws-btn soft xs"
                  onClick={viewJobs}
                >
                  {t("Manage tasks", "管理进程")}
                </button>
              </div>
            )}
            {visit && (
              <button
                type="button"
                className="ws-btn ghost xs"
                onClick={visit}
              >
                {t("All site permissions", "该网站的全部权限")}
                <ArrowUpRight size={13} />
              </button>
            )}
          </div>
        </details>

        <div className="ws-perm-controls">
          {canReset && (
            <button
              type="button"
              className="ws-btn ghost xs"
              disabled={busy}
              aria-label={t("Reset ", "重置") + title}
              onClick={() =>
                setPolicy(policy === "selected" ? "selected" : "ask")
              }
            >
              <RotateCcw size={12} />
              {t("Reset", "重置")}
            </button>
          )}
          {managed ? (
            <button
              className="ws-switch"
              role="switch"
              type="button"
              aria-checked={enabled}
              aria-label={switchName}
              disabled={busy}
              onClick={() => setPolicy(enabled ? "deny" : "ask")}
            />
          ) : (
            <span
              className={`ws-pill ${mode === "full" ? "pri" : "err"}`}
              aria-label={siteModeLabel(mode, t)}
            >
              <LockKeyhole size={11} />
              {siteModeLabel(mode, t)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function SitePermissions(props: Controls & { origin: string }) {
  const { status, t, origin, busy, change } = props;
  const [collapsed, setCollapsed] = useState({
    perms: false,
    rules: false,
    mounts: false,
  });

  const grant = status.grants.find((g) => g.origin === origin);
  const mode = grant?.mode ?? "basic";
  const persistedAccess: LocalAccess = grant?.localAccess ?? "sandbox";
  const effectiveAccess: LocalAccess =
    status.identities[origin]?.localAccess ?? persistedAccess;
  const identity = identityFor(status, origin);
  const limited = limitedAccess(status, origin);
  const isFile =
    origin.startsWith("sha256:") ||
    origin.startsWith("file:") ||
    siteLabel(origin, status).endsWith(".html");

  const setMode = (next: Grant["mode"]) => {
    if (next === mode || busy) return;
    change("mode", { origin, mode: next });
  };

  const savedRules = Object.entries(grant?.rules ?? {}).map(([k, r]) => ({
    key: k,
    ...r,
  }));
  const siteFiles = status.selections.filter((x) => x.origin === origin);
  const storageGranted = !!status.identities[origin]?.storageGranted;

  const identityBadge =
    identity?.mode === "signed"
      ? t("Signed app", "已签名应用")
      : identity?.mode === "unsigned"
        ? identity.sha256
          ? t(
              `Unsigned · ${identity.sha256.slice(0, 8)}`,
              `未签名 · ${identity.sha256.slice(0, 8)}`,
            )
          : t("Unsigned file", "未签名文件")
        : "";

  const toggleSec = (k: "perms" | "rules" | "mounts") =>
    setCollapsed((c) => ({ ...c, [k]: !c[k] }));

  return (
    <div className="ws-site-detail-col">
      {/* Main Site Card: Header + Local Access + Collapsible 8 Permissions */}
      <section className="ws-card site-permissions">
        <div className="ws-sec-head ws-wrap">
          <div className="ws-row-inline ws-min0">
            <span className="ws-site-ico is-lg">
              {isFile ? <FileText size={18} /> : <Globe size={18} />}
            </span>
            <div className="ws-min0">
              <h2 className="ws-site-h2" dir="ltr">
                {siteLabel(origin, status)}
              </h2>
              <div className="ws-site-sub">
                <span
                  className={`ws-live-dot ${status.origins.includes(origin) ? (effectiveAccess === "global" ? "glob" : "") : "idle"}`}
                />
                <span>
                  {status.origins.includes(origin)
                    ? t("Connected", "已连接")
                    : t("Saved site", "已保存")}
                </span>
                {identityBadge && <span>· {identityBadge}</span>}
              </div>
            </div>
          </div>

          {grant && (
            <div className="ws-row-inline">
              <button
                type="button"
                className="ws-btn soft sm"
                disabled={busy}
                onClick={() => change("revoke", { origin, stop: false })}
              >
                <RotateCcw size={13} />
                {t("Reset", "重置")}
              </button>
              <button
                type="button"
                className="ws-btn danger sm"
                disabled={busy}
                onClick={() => change("revoke", { origin, stop: true })}
              >
                <Trash2 size={13} />
                {t("Revoke", "撤权")}
              </button>
            </div>
          )}
        </div>

        {mode !== "blocked" && <LocalAccessBar {...props} />}

        {identity?.mode === "unsigned" && identity.contentChanged && (
          <div className="ws-banner warn">
            {t(
              "File contents changed. Review permissions before allowing.",
              "文件内容已变更，请重新核对权限。",
            )}
          </div>
        )}

        {/* Section 1: 8 Permissions with Diagonal-Slashed Oval Pill + Right Collapse Button */}
        <div className="ws-sec-head ws-wrap" style={{ marginTop: 2 }}>
          <span className="ws-sec-title">
            {t("Permissions", "8 项权限")}
          </span>
          <div className="ws-row-inline ws-wrap">
            <SlashModePill
              mode={mode}
              limited={limited}
              busy={busy}
              t={t}
              onChange={setMode}
            />
            <button
              type="button"
              className="ws-collapse-chev"
              aria-expanded={!collapsed.perms}
              aria-label={t("Collapse permissions", "收起权限")}
              onClick={() => toggleSec("perms")}
            >
              <ChevronDown size={15} />
            </button>
          </div>
        </div>

        {!collapsed.perms && (
          <div className="ws-perm-grid permission-list">
            {groups.map((group) => (
              <PermissionRow key={group} group={group} {...props} />
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Saved Rules — Stacked Vertically Below (NOT Side-by-Side!) + Right Collapse Button */}
      <section className="ws-card">
        <div className="ws-sec-head">
          <div className="ws-row-inline">
            <span className="ws-sec-title">
              {t("Saved rules", "已记规则")}
            </span>
            <span className="ws-pill ws-mono">{savedRules.length}</span>
          </div>
          <button
            type="button"
            className="ws-collapse-chev"
            aria-expanded={!collapsed.rules}
            aria-label={t("Collapse rules", "收起规则")}
            onClick={() => toggleSec("rules")}
          >
            <ChevronDown size={15} />
          </button>
        </div>

        {!collapsed.rules && (
          <div className="ws-list-stack">
            {savedRules.length ? (
              savedRules.map((r) => (
                <div className="ws-row-item" key={r.key}>
                  <div className="ws-row-main">
                    <span className="ws-pill pri">
                      {categoryName(r.category, t)}
                    </span>
                    <span className="ws-row-title ws-mono" dir="ltr">
                      {r.op === "fs.storage.request"
                        ? t("Default sandbox workspace", "默认沙箱工作目录")
                        : r.destination
                          ? `${r.method ? r.method + " " : ""}${r.destination}`
                          : r.op ?? r.key}
                    </span>
                  </div>
                  <div className="ws-row-inline">
                    <span
                      className={`ws-pill ${r.decision === "always" ? "ok" : "err"}`}
                    >
                      {r.decision === "always"
                        ? t("Full Access", "始终允许")
                        : t("Denied", "已拒绝")}
                    </span>
                    {r.category !== "localAccess" && (
                      <button
                        type="button"
                        className="ws-btn soft xs"
                        disabled={busy}
                        onClick={() =>
                          change("policy", {
                            origin,
                            category: r.category,
                            policy: "ask",
                          })
                        }
                      >
                        {t("Clear", "清除")}
                      </button>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="ws-empty-box">
                {t("No saved rules", "无已记规则")}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Mounted Directories — Stacked Vertically Below Rules + Right Collapse Button */}
      <section className="ws-card">
        <div className="ws-sec-head">
          <div className="ws-row-inline">
            <span className="ws-sec-title">
              {t("Directories", "挂载目录")}
            </span>
            <span className="ws-pill ws-mono">
              {siteFiles.length + (storageGranted ? 1 : 0)}
            </span>
          </div>
          <div className="ws-row-inline">
            {siteFiles.length > 0 &&
              siteFiles.every((x) => x.doc === siteFiles[0].doc) && (
                <button
                  type="button"
                  className="ws-btn soft xs"
                  disabled={busy}
                  onClick={() => change("endPage", { doc: siteFiles[0].doc })}
                >
                  {t("End page access", "结束此页访问")}
                </button>
              )}
            <button
              type="button"
              className="ws-collapse-chev"
              aria-expanded={!collapsed.mounts}
              aria-label={t("Collapse directories", "收起目录")}
              onClick={() => toggleSec("mounts")}
            >
              <ChevronDown size={15} />
            </button>
          </div>
        </div>

        {!collapsed.mounts && (
          <div className="ws-list-stack">
            {storageGranted && (
              <div className="ws-row-item">
                <div className="ws-row-main">
                  <HardDrive size={15} />
                  <span className="ws-row-title">
                    {t("Isolated sandbox workspace", "默认沙箱隔离工作目录")}
                  </span>
                </div>
                <span className="ws-pill ok">{t("Active", "已分配")}</span>
              </div>
            )}
            {siteFiles.map((x) => (
              <div className="ws-row-item" key={x.id}>
                <div className="ws-row-main">
                  <Folder size={15} />
                  <span className="ws-row-title ws-mono" dir="ltr">
                    {x.path}
                  </span>
                </div>
                <div className="ws-row-inline">
                  <span
                    className={`ws-pill ${x.access === "readwrite" ? "warn" : "ok"}`}
                  >
                    {x.access === "readwrite"
                      ? t("Read & write", "读写")
                      : x.access === "create"
                        ? t("Create", "仅新建")
                        : t("Read only", "只读")}
                  </span>
                  <button
                    type="button"
                    className="ws-btn soft xs"
                    disabled={busy}
                    onClick={() => change("release", { origin, id: x.id })}
                  >
                    {t("Remove", "移出")}
                  </button>
                </div>
              </div>
            ))}
            {!storageGranted && !siteFiles.length && (
              <div className="ws-empty-box">
                {t("No active directories", "暂无已挂载目录")}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function Permissions(props: Controls & { initial: string }) {
  const { t, status, initial } = props;
  const [site, choose] = useState(initial);
  const [group, pick] = useState<PermissionGroup>("localAccess");
  const [view, setView] = useState<"sites" | "categories">();
  const [search, find] = useState("");

  const sites = Array.from(
    new Set(
      [
        site,
        ...status.origins,
        ...status.grants.map((g) => g.origin),
        ...status.jobs.filter(running).map((j) => j.origin),
      ].filter(Boolean),
    ),
  ).sort();

  const current = site || sites[0];

  useEffect(() => {
    if (!site && current) choose(current);
  }, [site, current]);

  const byCategory = view ? view === "categories" : !current;
  const matches = sites.filter((origin) =>
    siteLabel(origin, status)
      .toLowerCase()
      .includes(search.toLowerCase().trim()),
  );
  const address = grantKey(search.trim());
  const selectSite = (origin: string) => {
    choose(origin);
    setView("sites");
    find("");
  };
  const sidebarGroups: PermissionGroup[] = ["localAccess", ...groups];

  return (
    <div className="ws-page-wrap">
      <div className="ws-page-head">
        <h1 className="ws-page-title">
          {t("Sites & permissions", "网站与权限")}
        </h1>
        <div className="ws-page-actions">
          <div className="ws-seg" role="group">
            <button
              type="button"
              aria-pressed={!byCategory}
              onClick={() => setView("sites")}
            >
              {t("By website", "按网站")}
            </button>
            <button
              type="button"
              aria-pressed={byCategory}
              onClick={() => setView("categories")}
            >
              {t("By permission", "按权限")}
            </button>
          </div>
        </div>
      </div>

      <div className="ws-split-layout permissions">
        <aside className="ws-card ws-sublist-card">
          {!byCategory && (
            <div className="ws-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                className="ws-field"
                value={search}
                aria-label={t("Search or add a website", "搜索或添加网站")}
                placeholder={t("Search or add a website", "搜索或添加网站")}
                onChange={(e) => find(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && address) selectSite(address);
                }}
              />
            </div>
          )}

          <div className="ws-site-list">
            {byCategory ? (
              sidebarGroups.map((key) => {
                const Icon =
                  key === "localAccess"
                    ? localAccessMeta.Icon
                    : categories[key].Icon;
                const count =
                  key === "localAccess"
                    ? sites.filter((o) => {
                        const g = status.grants.find((x) => x.origin === o);
                        return (
                          (status.identities[o]?.localAccess ??
                            g?.localAccess ??
                            "sandbox") === "global"
                        );
                      }).length
                    : sites.filter((o) => {
                        const g = status.grants.find((x) => x.origin === o);
                        return g?.mode === "full";
                      }).length;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`ws-site-item nav-item ${key}`}
                    aria-pressed={group === key}
                    aria-selected={group === key}
                    onClick={() => pick(key)}
                  >
                    <span className="ws-row-inline ws-min0">
                      <span className="ws-site-ico">
                        <Icon size={15} strokeWidth={1.8} />
                      </span>
                      <span className="ws-site-name">
                        {categoryName(key, t)}
                      </span>
                    </span>
                    {count > 0 && (
                      <span className="ws-pill ws-mono">
                        {key === "localAccess"
                          ? `${count} ${t("Global", "全局")}`
                          : `${count} ${t("Full Access", "始终允许")}`}
                      </span>
                    )}
                  </button>
                );
              })
            ) : (
              <>
                {address && !sites.includes(address) && (
                  <button
                    type="button"
                    className="ws-site-item nav-item add-site"
                    onClick={() => selectSite(address)}
                  >
                    <span className="ws-row-inline ws-min0">
                      <span className="ws-site-ico">
                        <Plus size={15} />
                      </span>
                      <span className="ws-site-name">
                        {t("Add ", "添加 ")}
                        {displaySite(address)}
                      </span>
                    </span>
                  </button>
                )}
                {matches.map((origin) => {
                  const g = status.grants.find((x) => x.origin === origin);
                  const access =
                    status.identities[origin]?.localAccess ??
                    g?.localAccess ??
                    "sandbox";
                  const active = status.origins.includes(origin);
                  const isFile =
                    origin.startsWith("sha256:") || origin.startsWith("file:");
                  return (
                    <button
                      key={origin}
                      type="button"
                      className="ws-site-item nav-item"
                      aria-pressed={current === origin}
                      aria-selected={current === origin}
                      onClick={() => choose(origin)}
                    >
                      <span className="ws-row-inline ws-min0" style={{ flex: 1 }}>
                        <span className="ws-site-ico">
                          {isFile ? <FileText size={15} /> : <Globe size={15} />}
                        </span>
                        <span className="ws-min0" style={{ flex: 1 }}>
                          <span className="ws-site-name" dir="ltr">
                            {siteLabel(origin, status)}
                          </span>
                          <span className="ws-site-meta">
                            <span
                              className={`ws-live-dot ${active ? (access === "global" ? "glob" : "") : "idle"}`}
                              style={{ width: 6, height: 6, boxShadow: "none" }}
                            />
                            <span>
                              {g?.mode === "full"
                                ? t("Full Access", "始终允许")
                                : g?.mode === "blocked"
                                  ? t("Blocked", "已禁用")
                                  : t("By rule", "规则")}
                            </span>
                          </span>
                        </span>
                      </span>
                      <span
                        className={`ws-pill ${access === "global" ? "glob" : access === "none" ? "err" : "ok"}`}
                        style={{ fontSize: 10.5, padding: "2px 7px" }}
                      >
                        {localAccessLabel(access, t)}
                      </span>
                    </button>
                  );
                })}
                {!matches.length && !address && (
                  <div className="ws-empty-box">
                    {t("No matching websites", "未找到匹配的网站")}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>

        {byCategory ? (
          <section className="ws-card category-view">
            <div className="ws-sec-head">
              <span className="ws-sec-title">{categoryName(group, t)}</span>
              <span className="ws-pill ws-mono">
                {sites.length} {t("sites", "站点")}
              </span>
            </div>
            {sites.length ? (
              group === "localAccess" ? (
                <div className="ws-list-stack">
                  {sites.map((origin) => (
                    <div className="ws-cat-site-box" key={origin}>
                      <div className="ws-sec-head">
                        <span className="ws-row-title" dir="ltr">
                          {siteLabel(origin, status)}
                        </span>
                        <button
                          type="button"
                          className="ws-btn ghost xs"
                          onClick={() => selectSite(origin)}
                        >
                          {t("All site permissions", "该网站的全部权限")}
                          <ArrowUpRight size={13} />
                        </button>
                      </div>
                      <LocalAccessBar origin={origin} inline {...props} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="ws-list-stack permission-list">
                  {sites.map((origin) => (
                    <PermissionRow
                      key={origin}
                      origin={origin}
                      group={group}
                      byCategory
                      visit={() => selectSite(origin)}
                      {...props}
                    />
                  ))}
                </div>
              )
            ) : (
              <div className="ws-empty-box">
                {t("No websites yet", "暂无已授权网站")}
              </div>
            )}
          </section>
        ) : current ? (
          <SitePermissions origin={current} {...props} />
        ) : (
          <section className="ws-card">
            <div className="ws-empty-box">
              {t("Select or add a website", "选择或添加一个网站")}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
