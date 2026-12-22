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
  Copy,
  RotateCcw,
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
} from "lucide-react";
import {
  type DiffInfo,
  type PermissionMode,
  type TimelineStep,
  type Tool,
  type WorkEntry,
  PERMISSION_INFO,
  baseName,
  describeStep,
  formatDuration,
  formatWorkedDuration,
  safeParseArgs,
  summarizeWorkEntries,
} from "./agentTypes";
import { renderMarkdown } from "./agentMarkdown";
import { Icon } from "./common";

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

export function MarkdownView({
  content,
  onCopy,
}: {
  content: string;
  onCopy?: (msg: string) => void;
}) {
  const html = useMemo(() => renderMarkdown(content), [content]);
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
          btn.textContent = "已复制";
          btn.dataset.copied = "1";
          onCopy?.("已复制代码");
          setTimeout(() => {
            btn.textContent = "复制";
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
        <span className="compactTitle">上下文摘要</span>
        <span className="compactHint">
          {sourceCount
            ? `已自动压缩 ${sourceCount} 条历史消息`
            : "已压缩历史上下文"}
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
  views,
}: {
  views: { role: string; content: string }[];
}) {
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
          多视角并行分析 · {views.map((v) => v.role).join(" / ")}
        </span>
        {open ? (
          <ChevronDown className="chev" />
        ) : (
          <ChevronRight className="chev" />
        )}
      </button>
      {open && (
        <div className="activityRail">
          {views.map((v) => (
            <details key={v.role} className="swarmItem">
              <summary>{v.role}</summary>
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
}: {
  step: TimelineStep;
  defaultOpen: boolean;
  onOpenDiff?: (path: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const wasRunning = useRef(step.status === "running");

  useEffect(() => {
    if (step.status === "running") {
      setOpen(true);
    } else if (wasRunning.current && step.status === "done" && !step.direct) {
      setOpen(false);
    } else if (step.status === "error") {
      setOpen(true);
    }
    wasRunning.current = step.status === "running";
  }, [step.status, step.direct]);

  const desc = describeStep(step);
  const fullPath = String(step.args.path || step.diff?.path || "");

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
          <div className="cuShotWrap">
            <img
              className="cuShotImg"
              src={step.imageDataUrl}
              alt="桌面截屏预览"
            />
          </div>
        )}
        {step.diff ? (
          <>
            <DiffView patch={step.diff.patch} />
            <pre className="srPre">{step.output}</pre>
          </>
        ) : (
          <pre>
            {step.output ||
              (step.status === "running" ? "正在执行，等待输出…" : "(无输出)")}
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
  const [open, setOpen] = useState(Boolean(active));
  const wasActive = useRef(Boolean(active));

  useEffect(() => {
    if (wasActive.current && !active) setOpen(false);
    wasActive.current = Boolean(active);
  }, [active]);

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
          <span className="stepVerb">
            {active
              ? "正在思考…"
              : durationMs
                ? `已思考 ${formatDuration(durationMs)}`
                : "思考过程"}
          </span>
        </span>
      </summary>
      <div className="thinkInlineBody">{text}</div>
    </details>
  );
}

function ExploreSubGroup({
  steps,
  onOpenDiff,
}: {
  steps: TimelineStep[];
  onOpenDiff?: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const targets = steps
    .map((s) => {
      if (s.toolName === "search") return `"${String(s.args.pattern || "")}"`;
      return baseName(String(s.args.path || "")) || "工作区";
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
          <span className="stepVerb">查阅了 {steps.length} 项</span>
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
}: {
  entries: WorkEntry[];
  live: boolean;
  direct: boolean;
  completedReport: boolean;
  turnDurationMs?: number;
  startedAt?: number;
  autoFoldTurn: boolean;
  onOpenDiff?: (path: string) => void;
}) {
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

  // When a turn completes its final report and autoFoldTurn is on, collapse everything cleanly
  // into a single "Worked for Xs" bar. While running, keep expanded to show live progress.
  const initialExpanded = live
    ? true
    : direct
      ? true
      : completedReport && autoFoldTurn
        ? false
        : summary.failedCount > 0;

  const [expanded, setExpanded] = useState(initialExpanded);
  const userToggled = useRef(false);
  const wasLive = useRef(live);
  const wasCompleted = useRef(completedReport);

  useEffect(() => {
    if (live) {
      if (!userToggled.current) setExpanded(true);
    } else if (
      (wasLive.current && !live) ||
      (!wasCompleted.current && completedReport)
    ) {
      if (!userToggled.current) {
        if (direct) setExpanded(true);
        else if (completedReport && autoFoldTurn) setExpanded(false);
        else setExpanded(summary.failedCount > 0);
      }
    }
    wasLive.current = live;
    wasCompleted.current = completedReport;
  }, [live, direct, completedReport, autoFoldTurn, summary.failedCount]);

  // Direct single `/run` command with no assistant report renders streamlined & open
  if (direct && entries.length === 1 && entries[0].kind === "tool") {
    return (
      <div className="activityGroup singleDirect">
        <StepRow
          step={entries[0].step}
          defaultOpen={true}
          onOpenDiff={onOpenDiff}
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
        <span className="workedHeadline">
          {summary.running && elapsedMs >= 1000
            ? `Working · ${formatWorkedDuration(elapsedMs)} · ${summary.headline}`
            : summary.headline}
        </span>
        {summary.detail && <span className="workedMeta">{summary.detail}</span>}
        {(summary.totalAdded > 0 || summary.totalRemoved > 0) && (
          <span className="diffStats">
            <span className="statAdd">+{summary.totalAdded}</span>
            <span className="statDel">-{summary.totalRemoved}</span>
          </span>
        )}
        {summary.failedCount > 0 && (
          <span className="exitBadge err">{summary.failedCount} 项异常</span>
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
              />
            );
          }
          return (
            <StepRow
              key={entry.step.id}
              step={entry.step}
              defaultOpen={
                entry.step.status === "running" || entry.step.status === "error"
              }
              onOpenDiff={onOpenDiff}
            />
          );
        })}
      </div>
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
    shell: "确认执行 PowerShell 命令",
    edit: "确认修改本地文件",
    write: "确认写入本地文件",
    read: "确认读取本地文件",
    list: "确认浏览本地目录",
    search: "确认搜索工作区",
  };

  return (
    <div
      className="request approvalCard"
      role="alertdialog"
      aria-label="确认本机操作"
    >
      <div className="approvalHead">
        <ToolIcon name={name} status="pending_approval" />
        <b>{titleMap[name] || `确认本机操作 · ${name}`}</b>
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
            {args.overwrite ? " (覆盖)" : " (新建)"}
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
              ? `搜索: ${args.pattern}`
              : call.function.arguments}
        </pre>
      )}

      <p className="approvalNote">
        <Clock className="inlineIcon" />
        工作目录：{cwd || "默认"} · 工具输出将随本对话上下文发送给当前模型
      </p>

      <div className="approvalActions">
        <button type="button" onClick={() => onDecision("deny")}>
          拒绝
        </button>
        <button
          type="button"
          className="ghostBtn"
          onClick={() => onDecision("session")}
        >
          本会话允许 {name}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => onDecision("once")}
        >
          允许本次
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
  nativeMode,
}: {
  value: PermissionMode;
  onChange: (m: PermissionMode) => void;
  disabled?: boolean;
  connected?: boolean;
  nativeMode?: string;
}) {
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

  return (
    <div className="permWrap" ref={ref}>
      <button
        type="button"
        className={"permBtn perm-" + value}
        aria-expanded={open}
        aria-label={"权限模式：" + PERMISSION_INFO[value].label}
        title={PERMISSION_INFO[value].desc}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <ModeIcon />
        <span>{PERMISSION_INFO[value].short}</span>
        <ChevronDown className="chev" />
      </button>
      {open && (
        <div className="permPopover" role="menu">
          <div className="permPopHead">权限模式</div>
          {(["ask", "auto", "full"] as PermissionMode[]).map((mode) => {
            const info = PERMISSION_INFO[mode];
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
                    <b>{info.label}</b>
                    {value === mode && <Check className="checkMark" />}
                  </div>
                  <span>{info.desc}</span>
                </div>
              </button>
            );
          })}
          {!connected && (
            <div className="permFootNote">
              未连接 Web# 本机服务，工具将在连接后启用。
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DiffDrawer({
  diffs,
  selectedPath,
  onSelectPath,
  onClose,
  onCopy,
  onRevert,
  canRevert,
}: {
  diffs: DiffInfo[];
  selectedPath: string;
  onSelectPath: (p: string) => void;
  onClose: () => void;
  onCopy: (text: string) => void;
  onRevert?: (diff: DiffInfo) => Promise<void>;
  canRevert: boolean;
}) {
  const [reverting, setReverting] = useState(false);
  const current =
    diffs.find((d) => d.path === selectedPath) || diffs[0] || null;
  const totalAdded = diffs.reduce((s, d) => s + d.added, 0);
  const totalRemoved = diffs.reduce((s, d) => s + d.removed, 0);

  return (
    <aside className="diffDrawer" aria-label="文件变更详情">
      <div className="diffDrawerHead">
        <div className="line">
          <FileDiff className="actIcon" />
          <b>变更文件 ({diffs.length})</b>
          <span className="diffStats">
            <span className="statAdd">+{totalAdded}</span>
            <span className="statDel">-{totalRemoved}</span>
          </span>
        </div>
        <Icon label="关闭变更面板" onClick={onClose}>
          <X />
        </Icon>
      </div>
      <div className="diffFileTabs">
        {diffs.map((d) => (
          <button
            key={d.path}
            type="button"
            className={current?.path === d.path ? "active" : ""}
            title={d.path}
            onClick={() => onSelectPath(d.path)}
          >
            <span className="diffTabName">{baseName(d.path)}</span>
            <span className="diffStats">
              <span className="statAdd">+{d.added}</span>
              <span className="statDel">-{d.removed}</span>
            </span>
          </button>
        ))}
      </div>
      {current && (
        <div className="diffDrawerBody scroll fill">
          <div className="diffMetaBar">
            <span className="mono diffFullPath" title={current.path}>
              {current.path}
            </span>
            <div className="line">
              <Icon label="复制 Diff" onClick={() => onCopy(current.patch)}>
                <Copy />
              </Icon>
              {canRevert && onRevert && (
                <button
                  type="button"
                  className="revertBtn"
                  disabled={reverting}
                  onClick={async () => {
                    setReverting(true);
                    try {
                      await onRevert(current);
                    } finally {
                      setReverting(false);
                    }
                  }}
                >
                  <RotateCcw />
                  {reverting ? "还原中…" : "还原此文件"}
                </button>
              )}
            </div>
          </div>
          <DiffView patch={current.patch} />
        </div>
      )}
    </aside>
  );
}
