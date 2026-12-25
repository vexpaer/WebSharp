import { useEffect, useState } from "react";
import {
  ChevronRight,
  Globe,
  ShieldCheck,
  Search,
  Folder,
  Plus,
  LockKeyhole,
  ArrowUpRight,
  HardDrive,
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

type Policy = "ask" | "deny" | "selected" | "metrics" | "list";
type Grant = {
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
type Controls = {
  status: Status;
  t: Translate;
  busy: boolean;
  change: (op: string, data: object) => void;
  viewJobs: () => void;
};
export const running = (j: JobInfo) =>
  ["running", "stopping"].includes(j.state);
const LOCAL_SCOPED_CATEGORIES: Category[] = [
  "files",
  "monitor",
  "terminal",
  "programs",
];
const LOCAL_TIERS: LocalAccess[] = ["none", "sandbox", "global"];

// Index each snapshot once. Two open tabs can refer to different versions
// of the same file. Identical copies have just one grant key.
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
function siteLabel(origin: string, status: Status) {
  return (
    status.labels.get(origin) ?? displaySite(origin).replace(/^https:\/\//, "")
  );
}
function identityFor(status: Status, origin: string) {
  return (
    status.identities[origin]?.identity ??
    status.grants.find((g) => g.origin === origin)?.identity
  );
}
function limitedAccess(status: Status, origin: string) {
  const id = identityFor(status, origin);
  return (
    id?.mode === "unverified" ||
    !!(id && "hasExternalScripts" in id && id.hasExternalScripts)
  );
}

function siteMode(mode: Grant["mode"], t: Translate) {
  if (mode === "full") return t("Full access", "完全访问");
  if (mode === "blocked") return t("Blocked", "已阻止");
  return t("By permission", "按权限管理");
}
function localAccessLabel(level: LocalAccess, t: Translate, short = false) {
  const tier = localAccessMeta.tiers[level];
  const [en, zh] = short ? tier.short : tier.label;
  return t(en, zh);
}
const hint = (t: Translate) =>
  t(
    "On lets a site ask. Off blocks access and clears choices.",
    "开启可按需申请，关闭将阻止访问并清除该类授权。",
  );

function LocalAccessControl({
  origin,
  status,
  t,
  busy,
  change,
  compact,
  inline,
}: Controls & { origin: string; compact?: boolean; inline?: boolean }) {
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
    if (next === "global") {
      if (
        !confirm(
          siteLabel(origin, status) +
            "\n\n" +
            t(
              "Enable Global access (disable sandbox)? This site will be able to access arbitrary files on your device, and approved programs or terminals will run with your full system privileges. Open pages will reconnect.",
              "确定切换为「全局访问」并关闭沙箱隔离吗？此网站将可访问电脑上的任意文件，且已批准运行的程序和终端将使用你的完整系统权限。已打开的页面将断开重连。",
            ),
        )
      )
        return;
      change("localAccess", { origin, localAccess: "global" });
      return;
    }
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
    change("localAccess", { origin, localAccess: next });
  };

  return (
    <div
      className={
        "local-access-card" +
        (compact ? " compact" : "") +
        (inline ? " inline" : "") +
        (persisted === "global" || sessionGlobal ? " is-global" : "") +
        (persisted === "none" ? " is-none" : "")
      }
    >
      {!inline && (
        <div className="local-access-head">
          <span className="permission-icon local-access-icon">
            <localAccessMeta.Icon size={compact ? 16 : 19} strokeWidth={1.8} />
          </span>
          <div className="grow">
            <b>{t(localAccessMeta.title[0], localAccessMeta.title[1])}</b>
            {!compact && (
              <small>
                {t(localAccessMeta.help[0], localAccessMeta.help[1])}
              </small>
            )}
          </div>
          {sessionGlobal && (
            <span className="tier-pill warn">
              {t("Session global", "本次会话全局")}
            </span>
          )}
        </div>
      )}
      <div
        className="local-access-options"
        role="radiogroup"
        aria-label={t("Local access", "本地访问权限")}
      >
        {LOCAL_TIERS.map((tier) => {
          const checked = persisted === tier;
          const disabled =
            busy || mode === "blocked" || (limited && tier === "global");
          const meta = localAccessMeta.tiers[tier];
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              className={
                "local-access-option tier-" +
                tier +
                (checked ? " active" : "")
              }
              onClick={() => chooseTier(tier)}
            >
              <span className="radio-dot" aria-hidden="true" />
              <span className="tier-copy">
                <strong>
                  {localAccessLabel(tier, t, compact || inline)}
                </strong>
                {!compact && !inline && (
                  <small>{t(meta.help[0], meta.help[1])}</small>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

type RowProps = Controls & {
  origin: string;
  group: Category;
  compact?: boolean;
  byCategory?: boolean;
  visit?: () => void;
};
function PermissionRow({
  origin,
  group,
  compact,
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
  const setPolicy = (policy: Policy) =>
    change("policy", { origin, category: group, policy });
  const summary: string[] = [];
  if (!managed) summary.push(siteMode(mode, t));
  else if (localBlocked)
    summary.push(t("Blocked by Local access", "已由「禁止访问」拦截"));
  else if (!enabled) summary.push(t("Blocked", "已阻止"));
  else if (monitorBlocked)
    summary.push(t("Restricted by file settings", "受文件访问设置限制"));
  else {
    if (policy !== "ask" && "option" in meta)
      summary.push(t(meta.option[1], meta.option[2]));
    if (group === "files" && localAccess === "global" && policy === "ask")
      summary.push(t("Global scope", "全局访问范围"));
    else if (group === "files" && sessionStorage && !allowed)
      summary.push(t("Workspace active", "已分配工作目录"));
    if (allowed)
      summary.push(t(allowed + " allowed", "已允许 " + allowed + " 项"));
    if (denied) summary.push(t(denied + " denied", "已拒绝 " + denied + " 项"));
    if (files.length)
      summary.push(
        t(files.length + " selected", "已选 " + files.length + " 项"),
      );
    if (!summary.length)
      summary.push(
        group === "programs"
          ? t("Ask each time", "每次询问")
          : group === "background"
            ? t("Ask at launch", "启动时询问")
            : t("Ask when needed", "按需询问"),
      );
  }
  if (jobs.length)
    summary.push(t(jobs.length + " running", jobs.length + " 个运行中"));
  const reset = enabled && !!rules.length;
  const resetButton = reset && (
    <button
      className="text-button"
      disabled={busy}
      aria-label={t("Reset ", "重置") + title}
      onClick={() => setPolicy(policy === "selected" ? "selected" : "ask")}
    >
      {t("Reset", "重置")}
    </button>
  );
  const name =
    t("Allow requests for ", "允许申请") +
    categoryName(group, t) +
    " · " +
    siteLabel(origin, status);
  return (
    <div className={"permission " + group}>
      <div className="permission-line">
        <details>
          <summary>
            <span className="permission-icon">
              <Icon size={19} strokeWidth={1.8} />
            </span>
            <span className="grow">
              <b dir="auto">{title}</b>
              <small
                className={
                  !localBlocked && (jobs.length || files.length || sessionStorage)
                    ? "accent"
                    : ""
                }
              >
                {summary.join(" · ")}
              </small>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </summary>
          <div className="scope">
            <p>{t(meta.help[0], meta.help[1])}</p>
            {localBlocked && (
              <p>
                {t(
                  "Local access is set to No access. Switch to Sandboxed or Global access above (or pick a folder on the site) to use this capability.",
                  "当前「本地访问权限」为禁止访问。切换为沙箱访问或全局访问（或在页面主动选择目录）后方可使用。",
                )}
              </p>
            )}
            {!managed ? (
              <p>
                {mode === "full"
                  ? t(
                      "Full access overrides category controls. Choose By permission to manage them.",
                      "完全访问会跳过分类权限。切换为「按权限管理」后可单独调整。",
                    )
                  : t(
                      "Switch the site to By permission to manage this category.",
                      "将网站切换为「按权限管理」后可单独调整。",
                    )}
              </p>
            ) : !enabled ? (
              <p>
                {t(
                  "Turn on to ask again. Past approvals stay cleared.",
                  "重新开启后按需询问，不会恢复之前的许可。",
                )}
              </p>
            ) : (
              <>
                {"option" in meta && (
                  <label>
                    <span>{t("Access", "访问方式")}</span>
                    <select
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
                {"option" in meta && policy === meta.option[0] && (
                  <p>{t(meta.effect[0], meta.effect[1])}</p>
                )}
                {rules.map(
                  ({ op, decision, destination, method }, i) =>
                    (op === "fs.storage.request" || destination) && (
                      <div className="scope-item" key={i}>
                        {op === "fs.storage.request" && <HardDrive size={16} />}
                        <span className="grow" dir="ltr">
                          {op === "fs.storage.request"
                            ? t(
                                "Default sandbox workspace directory",
                                "默认沙箱工作目录",
                              )
                            : method === "POST"
                              ? t("Send to ", "发送至 ") + destination
                              : method === "GET" || !method
                                ? t("Read from ", "读取自 ") + destination
                                : `${method} ${destination}`}
                        </span>
                        <b>
                          {decision === "always"
                            ? t("Always", "始终允许")
                            : t("Denied", "已拒绝")}
                        </b>
                      </div>
                    ),
                )}
                {reset && (
                  <small>
                    {group === "files"
                      ? t(
                          "Resetting or changing access clears saved choices and ends access to all selected items for this site.",
                          "重置或更改访问方式会清除已记住的决定，并结束此网站对所有已选项目的访问。",
                        )
                      : t(
                          "Reset forgets saved decisions in this category. Changing access also clears them.",
                          "重置或更改访问方式会清除这一类已记住的决定。",
                        )}
                  </small>
                )}
              </>
            )}
            {compact && resetButton}
            {files.map((x) => (
              <div className="scope-item" key={x.id}>
                <Folder size={16} />
                <div className="grow">
                  <b dir="ltr">{x.path}</b>
                  <small>
                    {x.access === "readwrite"
                      ? t("Read and edit", "读取与编辑")
                      : x.access === "create"
                        ? t("Create only", "仅新建")
                        : t("Read only", "只读")}{" "}
                    ·{" "}
                    {localAccess === "global"
                      ? t("Workspace path", "指定路径")
                      : t("Sandboxed · This page", "沙箱保护 · 仅本页")}
                  </small>
                </div>
                <button
                  disabled={busy}
                  onClick={() => change("release", { origin, id: x.id })}
                >
                  {t("Remove", "移除")}
                </button>
              </div>
            ))}
            {!!files.length && (
              <small>
                {t(
                  "Removing an item ends this selection. Other granted scopes may overlap.",
                  "移除会结束这次选择，其他已授权的范围可能包含相同文件。",
                )}
              </small>
            )}
            {files.length > 0 && files.every((x) => x.doc === files[0].doc) && (
              <button
                className="text-button"
                disabled={busy}
                onClick={() => change("endPage", { doc: files[0].doc })}
              >
                {t("End page access", "结束此页访问")}
              </button>
            )}
            {!!jobs.length && (
              <div className="scope-item">
                <span className="grow">
                  {group === "background"
                    ? t(
                        "These tasks can continue after you close the page.",
                        "这些任务可在关页后继续运行。",
                      )
                    : t(
                        "Blocking access doesn't stop running programs.",
                        "关闭权限后程序可能仍在运行。",
                      )}
                </span>
                <button onClick={viewJobs}>
                  {t("Manage tasks", "管理进程")}
                </button>
              </div>
            )}
            {visit && (
              <button className="text-button" onClick={visit}>
                {t("All site permissions", "该网站的全部权限")}
                <ArrowUpRight />
              </button>
            )}
          </div>
        </details>
        <div className="switches">
          {!compact && resetButton}
          {managed ? (
            <button
              className="toggle"
              role="switch"
              type="button"
              aria-checked={enabled}
              aria-label={name}
              disabled={busy}
              onClick={() => setPolicy(enabled ? "deny" : "ask")}
            >
              <span />
            </button>
          ) : (
            <LockKeyhole size={16} aria-label={siteMode(mode, t)} />
          )}
        </div>
      </div>
    </div>
  );
}

function SitePermissions(
  props: Controls & { origin: string; compact?: boolean },
) {
  const { status, t, origin, busy, change, compact } = props;
  const grant = status.grants.find((g) => g.origin === origin);
  const mode = grant?.mode ?? "basic";
  const setMode = (next: string) => {
    if (
      next === "full" &&
      !confirm(
        siteLabel(origin, status) +
          "\n\n" +
          t(
            "Allow full access for all pages on this site? They can use Web# without further prompts, even after restart. Local access boundary stays unchanged.",
            "允许整个网站完全访问吗？所有同源页面都能免确认使用 Web#，重启后仍有效。本地访问权限边界保持不变。",
          ),
      )
    )
      return;
    if (
      next === "blocked" &&
      !confirm(
        t(
          "Block this site and clear all its permissions? Persistent tasks may keep running.",
          "阻止此网站并清除所有权限？持久任务可能继续运行。",
        ),
      )
    )
      return;
    change("mode", { origin, mode: next });
  };
  const persistedAccess: LocalAccess = grant?.localAccess ?? "sandbox";
  const effectiveAccess: LocalAccess =
    status.identities[origin]?.localAccess ?? persistedAccess;
  const identity = identityFor(status, origin);
  const limited = limitedAccess(status, origin);
  const identityLabel =
    identity?.mode === "signed"
      ? t("Signed local app", "已签名本地应用")
      : identity?.mode === "unsigned"
        ? identity.sha256
          ? t(
              "Unsigned · " + identity.sha256.slice(0, 8),
              "未签名 · " + identity.sha256.slice(0, 8),
            )
          : t("Unsigned local file", "未签名本地文件")
        : "";
  return (
    <section className="site-permissions">
      <div className="site-heading">
        <span className="grow">
          <h2 dir="ltr">{siteLabel(origin, status)}</h2>
          <small>
            {status.origins.includes(origin)
              ? t("Connected", "已连接")
              : t("Website", "网站")}
            {identityLabel ? " · " + identityLabel : ""}
            {mode !== "blocked"
              ? " · " + localAccessLabel(effectiveAccess, t, true)
              : ""}
            {mode !== "basic" ? " · " + siteMode(mode, t) : ""}
          </small>
        </span>
        {!compact && (
          <select
            aria-label={t("Access level", "权限模式")}
            value={mode}
            disabled={busy}
            onChange={(e) => setMode(e.target.value)}
          >
            {(["basic", "blocked", "full"] as const).map((m) => (
              <option key={m} value={m} disabled={limited && m === "full"}>
                {siteMode(m, t)}
              </option>
            ))}
          </select>
        )}
      </div>
      {mode !== "blocked" && <LocalAccessControl {...props} />}
      {limited && (
        <p className="notice">
          {t(
            "This file cannot be fully verified. Only one-time approvals are available.",
            "无法完整核实此文件及其脚本，仅支持单次授权。",
          )}
        </p>
      )}
      {identity?.mode === "unsigned" && identity.contentChanged && (
        <div className="notice identity-warn">
          <p>
            {t(
              "The contents of this file changed. Review its new permission requests.",
              "此文件的内容已变更，请重新确认权限。",
            )}
          </p>
        </div>
      )}
      {mode !== "basic" ? (
        <div className="notice">
          <p>
            {mode === "full"
              ? t(
                  "This site has full access within its Local access boundary, including running programs without confirmation.",
                  "此网站在当前「本地访问权限」边界内拥有完全访问权限，可直接运行程序。",
                )
              : t(
                  "This site cannot connect to your device.",
                  "已阻止这个网站连接本机。",
                )}
          </p>
          <button disabled={busy} onClick={() => setMode("basic")}>
            {t("Manage by permission", "按权限管理")}
          </button>
        </div>
      ) : (
        <>
          <small className="policy-hint">{hint(t)}</small>
          <div className="permission-list">
            {groups.map((group) => (
              <PermissionRow key={group} group={group} {...props} />
            ))}
          </div>
        </>
      )}
      {!compact && grant && (
        <details className="more">
          <summary>{t("Reset website permissions", "重置网站权限")}</summary>
          <p>
            {t(
              "Clears all saved choices and disconnects open pages. You can also stop this site's managed tasks.",
              "清除本站的所有权限决定并断开已连接页面。也可以同时停止本站的受管任务。",
            )}
          </p>
          <div className="actions">
            {[false, true].map((stop) => (
              <button
                key={String(stop)}
                disabled={busy}
                className={stop ? "danger" : ""}
                onClick={() => {
                  if (
                    confirm(
                      siteLabel(origin, status) +
                        "\n" +
                        (stop
                          ? t(
                              "Reset and force stop managed tasks?",
                              "重置权限并强制停止受管任务？",
                            )
                          : t(
                              "Reset all site permissions?",
                              "重置此网站的所有权限？",
                            )),
                    )
                  )
                    change("revoke", { origin, stop });
                }}
              >
                {stop
                  ? t("Reset and stop tasks", "重置并停止任务")
                  : t("Reset site", "重置此网站")}
              </button>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
export { SitePermissions };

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
  // A newly connected website must not take the place of the one being edited.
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
  const selectedSites = sites.filter((origin) =>
    status.origins.includes(origin),
  ).length;
  const activeMeta =
    group === "localAccess" ? localAccessMeta : categories[group];
  return (
    <div className="permissions">
      <aside>
        <div className="segments">
          <button aria-pressed={!byCategory} onClick={() => setView("sites")}>
            {t("By website", "按网站")}
          </button>
          <button
            aria-pressed={byCategory}
            onClick={() => setView("categories")}
          >
            {t("By permission", "按权限")}
          </button>
        </div>
        {byCategory ? (
          sidebarGroups.map((key) => {
            const Icon =
              key === "localAccess"
                ? localAccessMeta.Icon
                : categories[key].Icon;
            return (
              <button
                key={key}
                className={"nav-item " + key}
                aria-pressed={group === key}
                onClick={() => pick(key)}
              >
                <span className="permission-icon">
                  <Icon size={17} />
                </span>
                <span className="grow">{categoryName(key, t)}</span>
                <ChevronRight />
              </button>
            );
          })
        ) : (
          <>
            <form
              className="site-search"
              onSubmit={(e) => {
                e.preventDefault();
                if (address) selectSite(address);
              }}
            >
              <Search size={16} />
              <input
                aria-label={t("Search or add a website", "搜索或添加网站")}
                value={search}
                placeholder={t("Search or paste a URL", "搜索或粘贴网址")}
                onChange={(e) => find(e.target.value)}
              />
              {address && (
                <button
                  type="submit"
                  className="icon"
                  aria-label={t("Manage address", "管理这个网址")}
                >
                  <Plus />
                </button>
              )}
            </form>
            {address && (
              <button
                className="nav-item add-site"
                onClick={() => selectSite(address)}
              >
                <Plus />
                <span className="grow" dir="ltr">
                  {siteLabel(address, status)}
                </span>
              </button>
            )}
            {!matches.length && !address && (
              <small>
                {t(
                  "Paste an HTTPS or local HTML URL to manage a website in advance.",
                  "粘贴 HTTPS 或本地 HTML 网址，可提前管理网站权限。",
                )}
              </small>
            )}
            {matches.map((origin) => (
              <button
                className="nav-item"
                key={origin}
                aria-pressed={current === origin}
                onClick={() => selectSite(origin)}
              >
                <Globe />
                <span className="grow" dir="ltr">
                  {siteLabel(origin, status)}
                </span>
                {status.origins.includes(origin) && (
                  <span className="online" title={t("Connected", "已连接")} />
                )}
              </button>
            ))}
            {selectedSites > 0 && (
              <small className="site-summary">
                {t(
                  selectedSites + " connected",
                  selectedSites + " 个网站已连接",
                )}
              </small>
            )}
          </>
        )}
      </aside>
      {byCategory ? (
        <section className="category-view">
          <div className={"site-heading " + group}>
            <span className="permission-icon">
              <activeMeta.Icon size={22} />
            </span>
            <h2>{categoryName(group, t)}</h2>
          </div>
          <p>{t(activeMeta.help[0], activeMeta.help[1])}</p>
          {sites.length > 0 && group === "localAccess" && (
            <div className="permission-list">
              {sites.map((origin) => (
                <div className="permission localAccess-row" key={origin}>
                  <div className="local-access-site-head">
                    <span className="permission-icon">
                      <Globe size={18} />
                    </span>
                    <b className="grow" dir="ltr">
                      {siteLabel(origin, status)}
                    </b>
                    <button
                      className="text-button"
                      onClick={() => selectSite(origin)}
                    >
                      {t("All site permissions", "该网站的全部权限")}
                      <ArrowUpRight size={14} />
                    </button>
                  </div>
                  <LocalAccessControl origin={origin} inline {...props} />
                </div>
              ))}
            </div>
          )}
          {sites.length > 0 && group !== "localAccess" && (
            <>
              <small className="policy-hint">{hint(t)}</small>
              <div className="permission-list">
                {sites.map((origin) => (
                  <PermissionRow
                    key={group + origin}
                    group={group}
                    origin={origin}
                    byCategory
                    visit={() => selectSite(origin)}
                    {...props}
                  />
                ))}
              </div>
            </>
          )}
          {!sites.length && (
            <div className="nothing">
              <ShieldCheck />
              <b>{t("No websites yet", "暂无网站")}</b>
              <p>
                {t(
                  "Connected sites and saved permissions will appear here.",
                  "已连接的网站和已记住的权限会显示在这里。",
                )}
              </p>
              <button onClick={() => setView("sites")}>
                <Plus />
                {t("Add a website", "添加网站")}
              </button>
            </div>
          )}
        </section>
      ) : current ? (
        <SitePermissions {...props} origin={current} key={current} />
      ) : (
        <div className="nothing">
          <Globe />
          <b>{t("Choose a website", "选择要管理的网站")}</b>
          <p>
            {t(
              "Connect from a website or enter its address on the left. Adding a site grants no access.",
              "从网页连接，或在搜索框粘贴网址。添加网站不会授予任何权限。",
            )}
          </p>
        </div>
      )}
    </div>
  );
}
