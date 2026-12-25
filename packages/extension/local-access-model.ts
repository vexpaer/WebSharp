import type { Translate } from "./categories";
import type { AppIdentity, JobInfo, LocalAccess } from "../web-sdk/types";

export type LiveSessionInfo = {
  sessionId: string;
  doc: string;
  origin: string;
  location: string;
  identity?: AppIdentity;
  localAccess: LocalAccess;
  storageGranted: boolean;
};

export type LocalAccessStatusLike = {
  identities: Record<
    string,
    {
      location: string;
      identity?: AppIdentity;
      localAccess?: LocalAccess;
      storageGranted?: boolean;
      sessionCount?: number;
      sessionGlobalCount?: number;
    }
  >;
  liveSessions?: LiveSessionInfo[];
  grants: {
    origin: string;
    mode: "basic" | "blocked" | "full";
    localAccess?: LocalAccess;
    identity?: AppIdentity;
    rules?: Record<string, { category: string; decision: string }>;
  }[];
  jobs: (JobInfo & { origin: string })[];
};

export const LOCAL_TIERS: LocalAccess[] = ["none", "sandbox", "global"];

export function localAccessLabel(
  level: LocalAccess,
  t: Translate,
  short = false,
): string {
  if (level === "none")
    return short ? t("Off", "禁止") : t("No access", "禁止访问");
  if (level === "global") return t("Global", "全局");
  return short ? t("Sandbox", "沙箱") : t("Sandboxed", "沙箱");
}

export type LocalAccessView = {
  mode: "basic" | "blocked" | "full";
  persisted: LocalAccess;
  tabLive?: LocalAccess;
  effective: LocalAccess;
  sessionGlobal: boolean;
  sessionCount: number;
  sessionGlobalCount: number;
  storageGranted: boolean;
  globalDenied: boolean;
  limited: boolean;
};

/**
 * Pure state resolver shared by Popup and Dashboard.
 * When `activeDoc` is provided (Popup), reads THAT tab's exact session from
 * `liveSessions` so another tab cannot overwrite or mask its live status.
 */
export function resolveLocalAccessView(
  status: LocalAccessStatusLike | undefined,
  origin: string,
  activeDoc?: string,
): LocalAccessView {
  if (!status || !origin) {
    return {
      mode: "basic",
      persisted: "sandbox",
      effective: "sandbox",
      sessionGlobal: false,
      sessionCount: 0,
      sessionGlobalCount: 0,
      storageGranted: false,
      globalDenied: false,
      limited: false,
    };
  }
  const grant = status.grants.find((g) => g.origin === origin);
  const mode = grant?.mode ?? "basic";
  const persisted: LocalAccess = grant?.localAccess ?? "sandbox";
  const siteSessions = (status.liveSessions ?? []).filter(
    (s) => s.origin === origin,
  );
  const matchedTab = activeDoc
    ? siteSessions.find((s) => s.doc === activeDoc)
    : undefined;
  const agg = status.identities[origin];
  const tabLive: LocalAccess | undefined =
    matchedTab?.localAccess ?? (activeDoc ? undefined : agg?.localAccess);
  const sessionCount = siteSessions.length || agg?.sessionCount || (agg ? 1 : 0);
  const sessionGlobalCount = siteSessions.length
    ? siteSessions.filter((s) => s.localAccess === "global").length
    : (agg?.sessionGlobalCount ?? (agg?.localAccess === "global" ? 1 : 0));
  const effective: LocalAccess =
    matchedTab?.localAccess ??
    (activeDoc ? persisted : (agg?.localAccess ?? persisted));
  const sessionGlobal = activeDoc
    ? matchedTab?.localAccess === "global" && persisted !== "global"
    : sessionGlobalCount > 0 && persisted !== "global";
  const storageGranted = matchedTab
    ? matchedTab.storageGranted
    : siteSessions.length
      ? siteSessions.some((s) => s.storageGranted)
      : !!agg?.storageGranted;
  const globalDenied = Object.values(grant?.rules ?? {}).some(
    (r) => r.category === "localAccess" && r.decision === "deny",
  );
  const id = matchedTab?.identity ?? agg?.identity ?? grant?.identity;
  const limited =
    id?.mode === "unverified" ||
    !!(id && "hasExternalScripts" in id && id.hasExternalScripts);

  return {
    mode,
    persisted,
    tabLive,
    effective,
    sessionGlobal,
    sessionCount,
    sessionGlobalCount,
    storageGranted,
    globalDenied,
    limited,
  };
}

export function isLocalAccessTierDisabled(
  tier: LocalAccess,
  opts: { mode: "basic" | "blocked" | "full"; busy: boolean; limited: boolean },
): boolean {
  return (
    opts.busy ||
    opts.mode === "blocked" ||
    (opts.limited && tier === "global")
  );
}

/**
 * Shared transition planner for selecting one of the 3 local access tiers.
 * Never implicitly escalates; returns `null` when the click is a no-op.
 */
export function planLocalAccessTransition(
  view: LocalAccessView,
  next: LocalAccess,
  opts: {
    busy: boolean;
    activeJobsCount: number;
    confirmForceStop?: () => boolean;
    scope?: "tab" | "site";
  },
): { localAccess: LocalAccess; stop?: boolean } | null {
  if (
    isLocalAccessTierDisabled(next, {
      mode: view.mode,
      busy: opts.busy,
      limited: view.limited,
    })
  ) {
    return null;
  }
  // A selected temporary tier must not silently become a permanent site grant.
  if (opts.scope === "tab" && next === "global" && view.sessionGlobal)
    return null;
  const samePersisted =
    next === view.persisted &&
    !(next === "sandbox" && (view.sessionGlobal || view.globalDenied));
  if (samePersisted) return null;
  if (next === "none") {
    const stop = opts.activeJobsCount > 0 && !!opts.confirmForceStop?.();
    return { localAccess: "none", stop };
  }
  return { localAccess: next };
}

/**
 * Decides whether the Popup Local Access tile shows a compact expand button
 * or the full 3-tier selector. Compact sizes NEVER directly escalate to global;
 * clicking expands the 3-tier selector instead.
 */
export function sandboxTileInteractionMode(
  item: { display: "simple" | "detailed" },
  rect: { width: number; height: number },
  isExpanded: boolean,
): "expand-button" | "three-tier" {
  if (isExpanded) return "three-tier";
  if (item.display === "simple") return "expand-button";
  if (rect.width < 180 || rect.height < 68) return "expand-button";
  return "three-tier";
}
