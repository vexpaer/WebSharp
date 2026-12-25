import type { Translate } from "../categories";
import type { LocalAccess } from "../../web-sdk/types";
import {
  LOCAL_TIERS,
  isLocalAccessTierDisabled,
  localAccessLabel,
  planLocalAccessTransition,
  resolveLocalAccessView,
  type LiveSessionInfo,
  type LocalAccessStatusLike,
  type LocalAccessView,
} from "../local-access-model";

export {
  LOCAL_TIERS,
  localAccessLabel,
  resolveLocalAccessView,
  type LiveSessionInfo,
  type LocalAccessStatusLike,
  type LocalAccessView,
};

export function LocalAccessControl({
  origin,
  status,
  activeDoc,
  siteDisplayName,
  t,
  busy,
  change,
  variant = "bar",
  stack = false,
  compact = false,
}: {
  origin: string;
  status: LocalAccessStatusLike;
  activeDoc?: string;
  siteDisplayName: string;
  t: Translate;
  busy: boolean;
  change: (op: string, data: object) => void;
  variant?: "bar" | "inline" | "tile";
  stack?: boolean;
  compact?: boolean;
}) {
  const view = resolveLocalAccessView(status, origin, activeDoc);
  const activeJobsCount = status.jobs.filter(
    (j) =>
      j.origin === origin && ["running", "stopping"].includes(j.state),
  ).length;

  const chooseTier = (next: LocalAccess) => {
    const plan = planLocalAccessTransition(view, next, {
      busy,
      activeJobsCount,
      scope: variant === "tile" ? "tab" : "site",
      confirmForceStop: () =>
        confirm(
          siteDisplayName +
            "\n\n" +
            t(
              "Also force stop this site's running tasks?",
              "同时强制停止此网站正在运行的任务吗？",
            ),
        ),
    });
    if (!plan) return;
    change("localAccess", { origin, ...plan });
  };

  if (variant === "tile") {
    return (
      <div
        className={`ws-pop-mode-pair is-three ${stack ? "is-stack" : ""} ${compact ? "is-inline" : ""}`}
        role="radiogroup"
        aria-label={t("Local access", "本地访问权限")}
      >
        {LOCAL_TIERS.map((tier) => {
          const checked = view.effective === tier;
          const disabled = isLocalAccessTierDisabled(tier, {
            mode: view.mode,
            busy,
            limited: view.limited,
          });
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              className={`ws-pop-mode-btn is-${tier}`}
              onClick={() => chooseTier(tier)}
            >
              <span className="ws-pop-mode-lbl">
                {checked && view.sessionGlobal
                  ? t("Global (tab)", "本页全局")
                  : localAccessLabel(tier, t, compact)}
              </span>
              {!compact && <span className="ws-pop-radio" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    );
  }

  const sessionPillText =
    view.sessionGlobal && view.sessionCount > 1
      ? t(
          `${view.sessionGlobalCount}/${view.sessionCount} tabs session global`,
          `${view.sessionGlobalCount}/${view.sessionCount} 个标签页本次会话全局`,
        )
      : t("Session global", "本次会话全局");

  return (
    <div className={`ws-mode-bar ${variant === "inline" ? "is-inline" : ""}`}>
      {variant !== "inline" && (
        <div className="ws-row-inline ws-wrap">
          <span className="ws-bar-title">
            {t("Local access", "运行环境")}
          </span>
          {view.sessionGlobal && (
            <span className="ws-pill glob">{sessionPillText}</span>
          )}
        </div>
      )}
      <div
        className="ws-mode-pair"
        role="radiogroup"
        aria-label={t("Local access", "本地访问权限")}
      >
        {LOCAL_TIERS.map((tier) => {
          const checked = view.persisted === tier;
          const disabled = isLocalAccessTierDisabled(tier, {
            mode: view.mode,
            busy,
            limited: view.limited,
          });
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
