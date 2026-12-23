import { useState, useEffect, useRef, useMemo } from "react";
import {
  Terminal,
  Pencil,
  FilePlus2,
  FileText,
  FolderTree,
  Search,
  ChevronRight,
  ChevronDown,
  AlertCircle,
  Loader2,
  Shield,
  ShieldAlert,
  Sparkles,
  Zap,
  Minimize2,
  Check,
  X,
  FileDiff,
  Ban,
  GitFork,
  Clock,
  Wrench,
  MessageSquareText,
  Monitor,
  Camera,
  MousePointerClick,
  Keyboard,
  Bot,
  Network,
  ExternalLink,
  RotateCcw,
} from "lucide-react";
import {
  type DiffInfo,
  type PermissionMode,
  type TimelineStep,
  type Tool,
  type WorkEntry,
  baseName,
  describeStep,
  formatDuration,
  formatWorkedDuration,
  getPermissionInfo,
  safeParseArgs,
  summarizeWorkEntries,
} from "./agentTypes";
import { renderMarkdown } from "./agentMarkdown";
import { type CuClickMarker } from "./agentComputerUse";
import { useLang } from "./i18n";

export function CuScreenshotPreview({
  src,
  marker,
  compact,
}: {
  src: string;
  marker?: CuClickMarker;
  compact?: boolean;
}) {
  const { t } = useLang();
  const [zoomed, setZoomed] = useState(false);

  const markerStyle =
    marker && marker.width > 0 && marker.height > 0
      ? {
          left: `${Math.max(0, Math.min(100, (marker.x / marker.width) * 100))}%`,
          top: `${Math.max(0, Math.min(100, (marker.y / marker.height) * 100))}%`,
        }
      : null;

  return (
    <>
      <div
        className={"cuShotWrap" + (compact ? " compact" : "")}
        onClick={() => setZoomed(true)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setZoomed(true);
          }
        }}
        title={t("点击放大查看桌面画面", "Click to inspect full screenshot")}
      >
        <div className="cuShotFrame">
          <img
            className="cuShotImg"
            src={src}
            alt={t("桌面截屏预览", "Desktop screenshot preview")}
          />
          {markerStyle && (
            <span
              className="cuClickReticle"
              style={markerStyle}
              aria-hidden="true"
              title={`${marker?.label || "click"} (${Math.round(marker!.x)}, ${Math.round(marker!.y)})`}
            />
          )}
        </div>
      </div>
      {zoomed && (
        <div
          className="cuLightbox"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomed(false)}
        >
          <div className="cuLightboxInner" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cuLightboxClose"
              onClick={() => setZoomed(false)}
              aria-label={t("关闭预览", "Close preview")}
            >
              <X />
            </button>
            <div className="cuShotFrame">
              <img
                className="cuLightboxImg"
                src={src}
                alt={t("桌面截屏大图", "Full desktop screenshot")}
              />
              {markerStyle && (
                <span
                  className="cuClickReticle"
                  style={markerStyle}
                  aria-hidden="true"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function ToolIcon({
  name,
  status,
  created,
}: {
  name: string;
  status?: TimelineStep["status"];
  created?: boolean;
}) {
  if (status === "running") {
    return <Loader2 className="actIcon spin" />;
  }
  if (status === "pending_approval") {
    return <Shield className="actIcon warn" />;
  }
  if (status === "denied") {
    return <Ban className="actIcon err" />;
  }
  const errCls = status === "error" ? " err" : "";
  switch (name) {
    case "subagent":
      return <Bot className={"actIcon" + errCls} />;
    case "swarm":
      return <Network className={"actIcon" + errCls} />;
    case "shell":
      return <Terminal className={"actIcon" + errCls} />;
    case "edit":
      return <Pencil className={"actIcon" + errCls} />;
    case "write":
      return created === false ? (
        <Pencil className={"actIcon" + errCls} />
      ) : (
        <FilePlus2 className={"actIcon" + errCls} />
      );
    case "read":
      return <FileText className={"actIcon" + errCls} />;
    case "list":
      return <FolderTree className={"actIcon" + errCls} />;
    case "search":
      return <Search className={"actIcon" + errCls} />;
    case "computer_screenshot":
      return <Camera className={"actIcon" + errCls} />;
    case "computer_mouse":
      return <MousePointerClick className={"actIcon" + errCls} />;
    case "computer_keyboard":
      return <Keyboard className={"actIcon" + errCls} />;
    case "computer":
    case "computer_windows":
    case "computer_ui_tree":
      return <Monitor className={"actIcon" + errCls} />;
    default:
      return status === "error" ? (
        <AlertCircle className="actIcon err" />
      ) : (
        <Wrench className="actIcon" />
      );
  }
}

/**
 * Smooth 90ms fade-in streaming text renderer.
 * Coalesces rapid deltas so words/phrases glide in smoothly instead of popping char-by-char.
 */
export function StreamingText({ text }: { text: string }) {
  const chunksRef = useRef<{ id: number; text: string }[]>([]);
  const consumedRef = useRef(0);
  const seqRef = useRef(1);
  const lastFlushRef = useRef(0);
  const [, setTick] = useState(0);

  useEffect(() => {
    // Reset if text shrank or switched to a brand-new stream
    if (text.length < consumedRef.current) {
      chunksRef.current = text ? [{ id: seqRef.current++, text }] : [];
      consumedRef.current = text.length;
      lastFlushRef.current = performance.now();
      setTick((n) => n + 1);
      return;
    }
    if (text.length === consumedRef.current) return;

    const flush = () => {
      const delta = text.slice(consumedRef.current);
      if (!delta) return;
      consumedRef.current = text.length;
      lastFlushRef.current = performance.now();
      chunksRef.current = [
        ...chunksRef.current,
        { id: seqRef.current++, text: delta },
      ];
      setTick((n) => n + 1);
    };

    const elapsed = performance.now() - lastFlushRef.current;
    if (elapsed >= 36) {
      flush();
      return;
    }
    const timer = window.setTimeout(flush, 36 - elapsed);
    return () => clearTimeout(timer);
  }, [text]);

  // Synchronously flush on initial mount if text already exists
  if (consumedRef.current === 0 && text.length > 0 && chunksRef.current.length === 0) {
    chunksRef.current = [{ id: seqRef.current++, text }];
    consumedRef.current = text.length;
  }

  return (
    <span className="streamingText">
      {chunksRef.current.map((c) => (
        <span key={c.id} className="streamChunk">
          {c.text}
        </span>
      ))}
    </span>
  );
}

/** Splits streaming markdown into stable committed blocks + actively streaming tail with 90ms fade-in. */
export function StreamingMarkdownView({
  content,
  onCopy,
}: {
  content: string;
  onCopy?: (msg: string) => void;
}) {
  const { stable, tail } = useMemo(() => {
    if (!content) return { stable: "", tail: "" };
    // Never split inside an unclosed fenced code block
    const fenceMatches = content.match(/```/g);
    const inCodeFence = Boolean(fenceMatches && fenceMatches.length % 2 === 1);
    if (inCodeFence) {
      const lastFence = content.lastIndexOf("```");
      const breakBefore = content.lastIndexOf("\n\n", Math.max(0, lastFence - 1));
      if (breakBefore > 0) {
        return {
          stable: content.slice(0, breakBefore),
          tail: content.slice(breakBefore + 2),
        };
      }
      return { stable: "", tail: content };
    }
    const idx = content.lastIndexOf("\n\n");
    if (idx <= 0) return { stable: "", tail: content };
    return {
      stable: content.slice(0, idx),
      tail: content.slice(idx + 2),
    };
  }, [content]);

  return (
    <div className="streamingMdWrap">
      {stable && <MarkdownView content={stable} onCopy={onCopy} />}
      {tail && (
        <div className="md streamingTail">
          <StreamingText text={tail} />
        </div>
      )}
    </div>
  );
}

export function MarkdownView({
  content,
  onCopy,
}: {
  content: string;
  onCopy?: (msg: string) => void;
}) {
  const { lang, t } = useLang();
  const html = useMemo(() => renderMarkdown(content), [content, lang]);
  return (
    <div
      className="md"
      onClick={(e) => {
        const btn = (e.target as HTMLElement).closest(
          "button.codeCopy",
        ) as HTMLButtonElement | null;
        if (!btn) return;
        const code = btn
          .closest(".codeBlock")
          ?.querySelector("pre code")?.textContent;
        if (code == null) return;
        void navigator.clipboard.writeText(code).then(() => {
          btn.textContent = t("已复制", "Copied");
          btn.dataset.copied = "1";
          onCopy?.(t("已复制代码", "Code copied"));
          setTimeout(() => {
            btn.textContent = t("复制", "Copy");
            delete btn.dataset.copied;
          }, 1600);
        });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function DiffView({ patch }: { patch: string }) {
  const lines = patch.split("\n");
  return (
    <div className="diffCode">
      {lines.map((line, idx) => {
        const cls = line.startsWith("@@")
          ? "hunk"
          : line.startsWith("+")
            ? "add"
            : line.startsWith("-")
              ? "del"
              : "ctx";
        return (
          <div key={idx} className={"diffLine " + cls}>
            <span>{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

export function CompactEventView({
  content,
  sourceCount,
}: {
  content: string;
  sourceCount?: number;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  return (
    <div className="compactNode">
      <button
        type="button"
        className="compactTrigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Minimize2 className="actIcon" />
        <span className="compactTitle">{t("上下文摘要", "Context Summary")}</span>
        <span className="compactHint">
          {sourceCount
            ? t(
                `已自动压缩 ${sourceCount} 条历史消息`,
                `Compacted ${sourceCount} earlier messages`,
              )
            : t("已压缩历史上下文", "Earlier context compacted")}
        </span>
        {open ? (
          <ChevronDown className="chev" />
        ) : (
          <ChevronRight className="chev" />
        )}
      </button>
      {open && (
        <div className="compactBody">
          <MarkdownView content={content} />
        </div>
      )}
    </div>
  );
}

export function SwarmViewsBlock({
  title,
  views,
}: {
  title?: string;
  views: { role: string; name?: string; status?: string; content: string }[];
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  return (
    <div className="swarmBlock">
      <button
        type="button"
        className="activityHead"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <GitFork className="actIcon" />
        <span className="actLabel">
          {title || t("蜂群协作汇总", "Swarm Results")} ·{" "}
          {views.map((v) => (v.name ? `@${v.name}` : v.role)).join(" / ")}
        </span>
        {open ? (
          <ChevronDown className="chev" />
        ) : (
          <ChevronRight className="chev" />
        )}
      </button>
      {open && (
        <div className="activityRail">
          {views.map((v, idx) => (
            <details key={(v.name || v.role) + idx} className="swarmItem">
              <summary>
                {v.name ? `@${v.name} · ${v.role}` : v.role}
              </summary>
              <div className="swarmText">
                <MarkdownView content={v.content} />
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function StepRow({
  step,
  defaultOpen,
  onOpenDiff,
  onInspectAgent,
}: {
  step: TimelineStep;
  defaultOpen: boolean;
  onOpenDiff?: (path: string) => void;
  onInspectAgent?: (id: string) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(defaultOpen);
  const wasRunning = useRef(step.status === "running");

  useEffect(() => {
    if (wasRunning.current && step.status === "done" && !step.direct) {
      setOpen(false);
    } else if (step.status === "error") {
      setOpen(true);
    }
    wasRunning.current = step.status === "running";
  }, [step.status, step.direct]);

  const desc = describeStep(step);
  const fullPath = String(step.args.path || step.diff?.path || "");
  const agentInspectId = step.subagentId || step.workerName;

  return (
    <details
      className={
        "tool stepItem" +
        (step.status === "error" || step.status === "denied"
          ? " isError"
          : "") +
        (step.status === "running" ? " isRunning" : "")
      }
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="stepSummary">
        <ToolIcon
          name={step.toolName}
          status={step.status}
          created={step.diff?.created}
        />
        <span className="stepText">
          <span className="stepVerb">{desc.verb}</span>
          {desc.target && (
            <>
              {" "}
              {desc.isFile && step.diff && onOpenDiff ? (
                <button
                  type="button"
                  className="fileLink"
                  title={fullPath}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenDiff(step.diff!.path);
                  }}
                >
                  {desc.target}
                </button>
              ) : (
                <span className="stepTarget" title={fullPath || desc.target}>
                  {desc.target}
                </span>
              )}
            </>
          )}
        </span>
        {agentInspectId && onInspectAgent && (
          <button
            type="button"
            className="inspectChip"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onInspectAgent(agentInspectId);
            }}
          >
            <ExternalLink />
            <span>{t("侧栏查看", "Inspect")}</span>
          </button>
        )}
        {step.diff && (
          <span className="diffStats">
            <span className="statAdd">+{step.diff.added}</span>
            <span className="statDel">-{step.diff.removed}</span>
          </span>
        )}
        {step.exitCode !== undefined && step.exitCode !== 0 && (
          <span className="exitBadge err">exit {String(step.exitCode)}</span>
        )}
        {step.durationMs !== undefined && step.durationMs > 80 && (
          <span className="stepDur">{formatDuration(step.durationMs)}</span>
        )}
      </summary>
      <div className="stepDetail">
        {step.toolName === "shell" && typeof step.args.command === "string" && (
          <div className="stepCmd">
            <code>$ {step.args.command}</code>
          </div>
        )}
        {step.imageDataUrl && (
          <CuScreenshotPreview
            src={step.imageDataUrl}
            marker={step.clickMarker}
          />
        )}
        {step.diff ? (
          <>
            <DiffView patch={step.diff.patch} />
            <pre className="srPre">{step.output}</pre>
          </>
        ) : (
          <pre>
            {step.output ||
              (step.status === "running"
                ? t("正在执行，等待输出…", "Running, waiting for output…")
                : t("(无输出)", "(No output)"))}
          </pre>
        )}
      </div>
    </details>
  );
}

function ThinkingRow({
  text,
  durationMs,
  active,
}: {
  text: string;
  durationMs?: number;
  active?: boolean;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);

  return (
    <details
      className={"stepItem thinkStep" + (active ? " isRunning" : "")}
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="stepSummary">
        {active ? (
          <Loader2 className="actIcon spin" />
        ) : (
          <Sparkles className="actIcon" />
        )}
        <span className="stepText">
          <span className={"stepVerb" + (active ? " shimmerText" : "")}>
            {active
              ? t("正在思考…", "Thinking…")
              : durationMs
                ? t(
                    `已思考 ${formatDuration(durationMs)}`,
                    `Thought for ${formatDuration(durationMs)}`,
                  )
                : t("思考过程", "Thought process")}
          </span>
        </span>
      </summary>
      <div className="thinkInlineBody">
        {active ? <StreamingText text={text} /> : text}
      </div>
    </details>
  );
}

function ExploreSubGroup({
  steps,
  onOpenDiff,
  onInspectAgent,
}: {
  steps: TimelineStep[];
  onOpenDiff?: (path: string) => void;
  onInspectAgent?: (id: string) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const targets = steps
    .map((s) => {
      if (s.toolName === "search") return `"${String(s.args.pattern || "")}"`;
      return baseName(String(s.args.path || "")) || t("工作区", "workspace");
    })
    .filter(Boolean);
  const preview =
    targets.slice(0, 3).join(", ") + (targets.length > 3 ? " …" : "");

  return (
    <details
      className="stepItem exploreSubGroup"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="stepSummary">
        <FolderTree className="actIcon" />
        <span className="stepText">
          <span className="stepVerb">
            {t(`查阅了 ${steps.length} 项`, `Explored ${steps.length} items`)}
          </span>
          {preview && (
            <>
              {" "}
              <span className="stepTarget">{preview}</span>
            </>
          )}
        </span>
      </summary>
      <div className="subRail">
        {steps.map((s) => (
          <StepRow
            key={s.id}
            step={s}
            defaultOpen={false}
            onOpenDiff={onOpenDiff}
            onInspectAgent={onInspectAgent}
          />
        ))}
      </div>
    </details>
  );
}

function NoteRow({ content }: { content: string }) {
  return (
    <div className="noteStep">
      <MessageSquareText className="actIcon" />
      <div className="noteBody">
        <MarkdownView content={content} />
      </div>
    </div>
  );
}

export function TurnWorkTray({
  entries,
  live,
  direct,
  completedReport,
  turnDurationMs,
  startedAt,
  autoFoldTurn,
  onOpenDiff,
  onInspectAgent,
}: {
  entries: WorkEntry[];
  live: boolean;
  direct: boolean;
  completedReport: boolean;
  turnDurationMs?: number;
  startedAt?: number;
  autoFoldTurn: boolean;
  onOpenDiff?: (path: string) => void;
  onInspectAgent?: (id: string) => void;
}) {
  const { t } = useLang();
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!live || !startedAt) {
      setElapsedMs(0);
      return;
    }
    const tick = () => setElapsedMs(Math.max(0, performance.now() - startedAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [live, startedAt]);

  const summary = useMemo(
    () =>
      summarizeWorkEntries(entries, {
        completedReport,
        turnDurationMs,
        live,
      }),
    [entries, completedReport, turnDurationMs, live],
  );

  // Default collapsed during work AND auto-collapsed upon completion (only direct /run stays open)
  const initialExpanded = direct ? true : false;

  const [expanded, setExpanded] = useState(initialExpanded);
  const userToggled = useRef(false);
  const wasLive = useRef(live);
  const wasCompleted = useRef(completedReport);

  useEffect(() => {
    if (
      (wasLive.current && !live) ||
      (!wasCompleted.current && completedReport)
    ) {
      if (completedReport && autoFoldTurn && !direct) {
        userToggled.current = false;
        setExpanded(false);
      }
    }
    wasLive.current = live;
    wasCompleted.current = completedReport;
  }, [live, direct, completedReport, autoFoldTurn]);

  if (direct && entries.length === 1 && entries[0].kind === "tool") {
    return (
      <div className="activityGroup singleDirect">
        <StepRow
          step={entries[0].step}
          defaultOpen={true}
          onOpenDiff={onOpenDiff}
          onInspectAgent={onInspectAgent}
        />
      </div>
    );
  }

  const HeadIcon = summary.running
    ? Loader2
    : completedReport
      ? Clock
      : summary.failedCount > 0
        ? AlertCircle
        : summary.kind === "edit"
          ? Pencil
          : summary.kind === "shell"
            ? Terminal
            : summary.kind === "think"
              ? Sparkles
              : FolderTree;

  return (
    <div
      className={
        "activityGroup turnWorkTray" +
        (expanded ? " open" : "") +
        (summary.running ? " running" : "") +
        (completedReport ? " workedBar" : "") +
        (summary.failedCount > 0 ? " hasError" : "")
      }
    >
      <button
        type="button"
        className="activityHead turnWorkHead"
        aria-expanded={expanded}
        onClick={() => {
          userToggled.current = true;
          setExpanded((v) => !v);
        }}
      >
        <HeadIcon
          className={
            "actIcon" +
            (summary.running ? " spin" : "") +
            (!completedReport && summary.failedCount > 0 ? " err" : "")
          }
        />
        {summary.running ? (
          <span className="workedHeadline shimmerText">
            Working...
            {elapsedMs >= 1000 ? ` · ${formatWorkedDuration(elapsedMs)}` : ""}
          </span>
        ) : (
          <span className="workedHeadline">{summary.headline}</span>
        )}
        {summary.running && summary.headline ? (
          <span className="workedMeta">{summary.headline}</span>
        ) : summary.detail ? (
          <span className="workedMeta">{summary.detail}</span>
        ) : null}
        {(summary.totalAdded > 0 || summary.totalRemoved > 0) && (
          <span className="diffStats">
            <span className="statAdd">+{summary.totalAdded}</span>
            <span className="statDel">-{summary.totalRemoved}</span>
          </span>
        )}
        {summary.failedCount > 0 && (
          <span className="exitBadge err">
            {t(`${summary.failedCount} 项异常`, `${summary.failedCount} issues`)}
          </span>
        )}
        {expanded ? (
          <ChevronDown className="chev" />
        ) : (
          <ChevronRight className="chev" />
        )}
        {completedReport && <span className="workedRule" aria-hidden="true" />}
      </button>

      <div className={"activityRail" + (expanded ? "" : " hiddenRail")}>
        {entries.map((entry) => {
          if (entry.kind === "thinking") {
            return (
              <ThinkingRow
                key={entry.id}
                text={entry.text}
                durationMs={entry.durationMs}
                active={entry.active}
              />
            );
          }
          if (entry.kind === "note") {
            return <NoteRow key={entry.id} content={entry.content} />;
          }
          if (entry.kind === "explore_group") {
            return (
              <ExploreSubGroup
                key={entry.id}
                steps={entry.steps}
                onOpenDiff={onOpenDiff}
                onInspectAgent={onInspectAgent}
              />
            );
          }
          return (
            <StepRow
              key={entry.step.id}
              step={entry.step}
              defaultOpen={entry.step.status === "error"}
              onOpenDiff={onOpenDiff}
              onInspectAgent={onInspectAgent}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Antigravity-style "N files changed +A -B" bar docked above the composer with expandable review list. */
export function ChangesReviewBar({
  diffs,
  onReviewFile,
  onRevertFile,
  canRevert,
}: {
  diffs: DiffInfo[];
  onReviewFile: (path: string) => void;
  onRevertFile?: (diff: DiffInfo) => Promise<void>;
  canRevert: boolean;
}) {
  const { t } = useLang();
  const [expanded, setExpanded] = useState(false);

  if (!diffs.length) return null;
  const totalAdded = diffs.reduce((s, d) => s + d.added, 0);
  const totalRemoved = diffs.reduce((s, d) => s + d.removed, 0);

  return (
    <div className={"changesBar" + (expanded ? " expanded" : "")}>
      <div className="changesBarHead">
        <button
          type="button"
          className="changesBarToggle fill"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <ChevronDown className="chev" />
          ) : (
            <ChevronRight className="chev" />
          )}
          <FileDiff className="actIcon" />
          <span className="changesCount">
            {t(
              `${diffs.length} 个文件已变更`,
              `${diffs.length} file${diffs.length > 1 ? "s" : ""} changed`,
            )}
          </span>
          <span className="diffStats">
            <span className="statAdd">+{totalAdded}</span>
            <span className="statDel">-{totalRemoved}</span>
          </span>
        </button>
        <button
          type="button"
          className="changesReviewBtn"
          onClick={() => onReviewFile(diffs[0].path)}
        >
          {t("审查 Diff", "Review")}
        </button>
      </div>
      {expanded && (
        <div className="changesFileList">
          {diffs.map((d) => (
            <div key={d.path} className="changesFileRow">
              <button
                type="button"
                className="changesFileBtn fill"
                title={d.path}
                onClick={() => onReviewFile(d.path)}
              >
                <span className="changesFileTag">
                  {d.created ? "A" : "M"}
                </span>
                <span className="changesFileName">{baseName(d.path)}</span>
                <span className="changesFileDir">{d.path}</span>
                <span className="diffStats">
                  <span className="statAdd">+{d.added}</span>
                  <span className="statDel">-{d.removed}</span>
                </span>
              </button>
              {canRevert && onRevertFile && (
                <button
                  type="button"
                  className="changesMiniRevert"
                  title={t("还原此文件", "Revert file")}
                  onClick={() => void onRevertFile(d)}
                >
                  <RotateCcw />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ApprovalCard({
  call,
  cwd,
  onDecision,
}: {
  call: Tool;
  cwd: string;
  onDecision: (choice: "once" | "session" | "deny") => void;
}) {
  const { t } = useLang();
  const args = safeParseArgs(call.function.arguments);
  const name = call.function.name;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input,textarea,select")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onDecision("deny");
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onDecision("once");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDecision]);

  const titleMap: Record<string, string> = {
    shell: t("确认执行 Shell 命令", "Confirm Shell Command"),
    edit: t("确认修改本地文件", "Confirm File Edit"),
    write: t("确认写入本地文件", "Confirm File Write"),
    read: t("确认读取本地文件", "Confirm File Read"),
    list: t("确认浏览本地目录", "Confirm Directory Listing"),
    search: t("确认搜索工作区", "Confirm Workspace Search"),
  };

  return (
    <div
      className="request approvalCard"
      role="alertdialog"
      aria-label={t("确认本机操作", "Confirm local action")}
    >
      <div className="approvalHead">
        <ToolIcon name={name} status="pending_approval" />
        <span>
          {titleMap[name] || t(`确认本机操作 · ${name}`, `Confirm ${name}`)}
        </span>
        <span className="approvalBadge">{name}</span>
      </div>

      {name === "shell" && typeof args.command === "string" ? (
        <pre className="approvalPreview">
          <code>$ {args.command}</code>
        </pre>
      ) : name === "edit" ? (
        <div className="approvalEdit">
          <div className="approvalPath">{String(args.path || "")}</div>
          <div className="diffCode">
            {String(args.old_text || "")
              .split("\n")
              .slice(0, 12)
              .map((l, i) => (
                <div key={"o" + i} className="diffLine del">
                  <span>-{l}</span>
                </div>
              ))}
            {String(args.new_text || "")
              .split("\n")
              .slice(0, 12)
              .map((l, i) => (
                <div key={"n" + i} className="diffLine add">
                  <span>+{l}</span>
                </div>
              ))}
          </div>
        </div>
      ) : name === "write" ? (
        <div className="approvalEdit">
          <div className="approvalPath">
            {String(args.path || "")}
            {args.overwrite
              ? t(" (覆盖)", " (overwrite)")
              : t(" (新建)", " (create)")}
          </div>
          <pre className="approvalPreview">
            {String(args.text || "").slice(0, 800)}
            {String(args.text || "").length > 800 ? "\n…" : ""}
          </pre>
        </div>
      ) : (
        <pre className="approvalPreview">
          {typeof args.path === "string"
            ? args.path
            : typeof args.pattern === "string"
              ? `${t("搜索", "Search")}: ${args.pattern}`
              : call.function.arguments}
        </pre>
      )}

      <p className="approvalNote">
        <Clock className="inlineIcon" />
        {t(
          `工作目录：${cwd || "默认"} · 工具输出将随本对话上下文发送给当前模型`,
          `Working directory: ${cwd || "default"} · Tool output will be sent to the active model`,
        )}
      </p>

      <div className="approvalActions">
        <button type="button" onClick={() => onDecision("deny")}>
          {t("拒绝", "Deny")}
        </button>
        <button
          type="button"
          className="ghostBtn"
          onClick={() => onDecision("session")}
        >
          {t(`本会话允许 ${name}`, `Allow ${name} this session`)}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => onDecision("once")}
        >
          {t("允许本次", "Allow Once")}
        </button>
      </div>
    </div>
  );
}

export function PermissionControl({
  value,
  onChange,
  disabled,
  connected,
}: {
  value: PermissionMode;
  onChange: (m: PermissionMode) => void;
  disabled?: boolean;
  connected?: boolean;
  nativeMode?: string;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOut = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onOut);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onOut);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const ModeIcon =
    value === "full" ? ShieldAlert : value === "auto" ? Zap : Shield;
  const curInfo = getPermissionInfo(value);

  return (
    <div className="permWrap" ref={ref}>
      <button
        type="button"
        className={"permBtn perm-" + value}
        aria-expanded={open}
        aria-label={t("权限模式：", "Permission mode: ") + curInfo.label}
        title={curInfo.desc}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <ModeIcon />
        <span>{curInfo.short}</span>
        <ChevronDown className="chev" />
      </button>
      {open && (
        <div className="permPopover" role="menu">
          <div className="permPopHead">{t("权限模式", "Permission Mode")}</div>
          {(["ask", "auto", "full"] as PermissionMode[]).map((mode) => {
            const info = getPermissionInfo(mode);
            const ItemIcon =
              mode === "full" ? ShieldAlert : mode === "auto" ? Zap : Shield;
            return (
              <button
                key={mode}
                type="button"
                role="menuitemradio"
                aria-checked={value === mode}
                className={
                  "permOption perm-" + mode + (value === mode ? " active" : "")
                }
                onClick={() => {
                  onChange(mode);
                  setOpen(false);
                }}
              >
                <ItemIcon className="permOptIcon" />
                <div className="permOptText">
                  <div className="permOptTitle">
                    <span>{info.label}</span>
                    {value === mode && <Check className="checkMark" />}
                  </div>
                  <span>{info.desc}</span>
                </div>
              </button>
            );
          })}
          {!connected && (
            <div className="permFootNote">
              {t(
                "未连接 Web# 本机服务，工具将在连接后启用。",
                "Not connected to Web# runtime; local tools activate after connecting.",
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
