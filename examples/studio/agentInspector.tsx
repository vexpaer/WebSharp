import { useState, useEffect } from "react";
import type { Session } from "@positron/sdk";
import {
  FileDiff,
  Bot,
  Gauge,
  FolderOpen,
  X,
  Copy,
  RotateCcw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Ban,
  MessageSquare,
  Minimize2,
  FileText,
  Folder,
  RefreshCw,
  Plus,
  Monitor,
  Camera,
  OctagonX,
  Target,
  ChevronLeft,
  Settings2,
} from "lucide-react";
import {
  type ContextBreakdown,
  type DiffInfo,
  type InspectorTab,
  type SubagentRun,
  type SwarmSessionState,
  type SwarmWorker,
  baseName,
  formatDuration,
} from "./agentTypes";
import { DiffView, MarkdownView, StreamingText } from "./agentComponents";
import { Icon } from "./common";
import { useLang } from "./i18n";

export function RightInspectorSidebar({
  open,
  width,
  onResize,
  tab,
  onTab,
  onClose,
  diffs,
  selectedDiffPath,
  onSelectDiffPath,
  onCopyDiff,
  onRevertDiff,
  canRevert,
  subagents,
  swarm,
  selectedAgentId,
  onSelectAgentId,
  onEndSwarm,
  context,
  onCompact,
  onOpenContextSettings,
  cwd,
  rt,
  wsFiles,
  onInsertMention,
  goal,
  cuRunning,
  sandboxMode,
  onTestScreenshot,
  onStopComputerUse,
}: {
  open: boolean;
  width: number;
  onResize: (w: number) => void;
  tab: InspectorTab;
  onTab: (t: InspectorTab) => void;
  onClose: () => void;
  diffs: DiffInfo[];
  selectedDiffPath: string;
  onSelectDiffPath: (p: string) => void;
  onCopyDiff: (patch: string) => void;
  onRevertDiff?: (diff: DiffInfo) => Promise<void>;
  canRevert: boolean;
  subagents: SubagentRun[];
  swarm: SwarmSessionState;
  selectedAgentId: string;
  onSelectAgentId: (id: string) => void;
  onEndSwarm: () => void;
  context: ContextBreakdown;
  onCompact: () => void;
  onOpenContextSettings: () => void;
  cwd: string;
  rt?: Session;
  wsFiles: { name: string; kind: "file" | "directory" | "other" }[];
  onInsertMention: (fileName: string) => void;
  goal?: string;
  cuRunning: boolean;
  sandboxMode: string;
  onTestScreenshot: () => void;
  onStopComputerUse: () => void;
}) {
  const { t } = useLang();
  const [reverting, setReverting] = useState(false);
  const [previewFile, setPreviewFile] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);

  useEffect(() => {
    setPreviewFile(null);
  }, [cwd]);

  if (!open) return null;

  const currentDiff =
    diffs.find((d) => d.path === selectedDiffPath) || diffs[0] || null;
  const totalAdded = diffs.reduce((s, d) => s + d.added, 0);
  const totalRemoved = diffs.reduce((s, d) => s + d.removed, 0);

  const runningSubagents = subagents.filter((s) => s.status === "running").length;
  const workingWorkers = swarm.workers.filter((w) => w.state === "working").length;
  const activeAgentCount = runningSubagents + workingWorkers;
  const totalAgentCount = subagents.length + swarm.workers.length;

  const inspectedSub = subagents.find((s) => s.id === selectedAgentId);
  const inspectedWorker: SwarmWorker | undefined = swarm.workers.find(
    (w) => w.id === selectedAgentId || w.name === selectedAgentId,
  );

  function startDragResize(e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      onResize(Math.max(320, Math.min(680, startW + delta)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function openPreview(fileName: string) {
    if (!rt || !cwd) return;
    setLoadingFile(true);
    try {
      const sep = cwd.includes("\\") ? "\\" : "/";
      const full = cwd.replace(/[\\/]+$/, "") + sep + fileName;
      const text = await new Response(
        await rt.fs.read({ path: full }, { length: "65536" }),
      ).text();
      setPreviewFile({ name: fileName, content: text });
    } catch (err) {
      setPreviewFile({
        name: fileName,
        content: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoadingFile(false);
    }
  }

  // Claude Code style 100-dot grid allocation
  const DOT_COUNT = 100;
  const dotCategories: {
    key: string;
    label: string;
    tokens: number;
    color: string;
  }[] = [
    {
      key: "system",
      label: t("系统提示词与指令", "System & instructions"),
      tokens: context.systemTokens,
      color: "#8b7cf6",
    },
    {
      key: "tools",
      label: t("工具定义 Schema", "Tool definitions"),
      tokens: context.toolsTokens,
      color: "#3b82f6",
    },
    {
      key: "user",
      label: t("用户消息", "User messages"),
      tokens: context.userTokens,
      color: "#14b8a6",
    },
    {
      key: "assistant",
      label: t("助手回复与调用", "Assistant replies"),
      tokens: context.assistantTokens,
      color: "#6366f1",
    },
    {
      key: "tool",
      label: t("工具输出与截屏", "Tool results & vision"),
      tokens: context.toolResultTokens,
      color: "#f59e0b",
    },
    {
      key: "draft",
      label: t("当前输入框草稿", "Current draft & files"),
      tokens: context.draftTokens,
      color: "#ec4899",
    },
  ];

  const dots: { color: string; title: string }[] = [];
  for (const cat of dotCategories) {
    if (cat.tokens <= 0) continue;
    const ratio = cat.tokens / Math.max(1, context.limit);
    const cells = Math.max(
      cat.tokens > 0 && ratio > 0.002 ? 1 : 0,
      Math.round(ratio * DOT_COUNT),
    );
    for (let i = 0; i < cells && dots.length < DOT_COUNT; i++) {
      dots.push({ color: cat.color, title: `${cat.label}: ${cat.tokens.toLocaleString()} tok` });
    }
  }
  while (dots.length < DOT_COUNT) {
    dots.push({
      color: "var(--surface-2)",
      title: t(
        `剩余空间: ${context.freeTokens.toLocaleString()} tokens`,
        `Free space: ${context.freeTokens.toLocaleString()} tokens`,
      ),
    });
  }

  return (
    <aside
      className="rightSidebar"
      style={{ width: `${width}px` }}
      aria-label={t("右侧功能边栏", "Inspector Sidebar")}
    >
      <div
        className="sidebarResizer"
        onPointerDown={startDragResize}
        title={t("拖动调整宽度", "Drag to resize")}
      />

      <div className="rightSidebarHead">
        <div className="inspectorTabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "diff"}
            className={tab === "diff" ? "active" : ""}
            onClick={() => onTab("diff")}
          >
            <FileDiff />
            <span>{t("变更", "Diff")}</span>
            {diffs.length > 0 && <em className="tabCount">{diffs.length}</em>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "agents"}
            className={tab === "agents" ? "active" : ""}
            onClick={() => onTab("agents")}
          >
            <Bot />
            <span>{t("代理", "Agents")}</span>
            {activeAgentCount > 0 ? (
              <em className="tabCount live">{activeAgentCount}</em>
            ) : totalAgentCount > 0 ? (
              <em className="tabCount">{totalAgentCount}</em>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "context"}
            className={tab === "context" ? "active" : ""}
            onClick={() => onTab("context")}
          >
            <Gauge />
            <span>{t("上下文", "Context")}</span>
            <em className="tabCount">{Math.round(context.pct)}%</em>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            className={tab === "files" ? "active" : ""}
            onClick={() => onTab("files")}
          >
            <FolderOpen />
            <span>{t("工作区", "Files")}</span>
          </button>
        </div>
        <Icon label={t("关闭右侧边栏", "Close sidebar")} onClick={onClose}>
          <X />
        </Icon>
      </div>

      {/* TAB 1: DIFF REVIEW */}
      {tab === "diff" && (
        <div className="inspectorBody scroll fill">
          {diffs.length === 0 ? (
            <div className="inspectorEmpty">
              <FileDiff />
              <p>{t("本次对话暂无代码修改", "No file changes in this thread yet")}</p>
              <small>
                {t(
                  "当 Agent 使用 edit 或 write 修改文件时，这里会自动聚合 Diff 供你逐文件审查或一键还原。",
                  "Edits and newly written files will appear here automatically for review or one-click revert.",
                )}
              </small>
            </div>
          ) : (
            <>
              <div className="inspectorSummaryRow">
                <span>
                  {t(
                    `${diffs.length} 个文件已变更`,
                    `${diffs.length} file${diffs.length > 1 ? "s" : ""} changed`,
                  )}
                </span>
                <span className="diffStats">
                  <span className="statAdd">+{totalAdded}</span>
                  <span className="statDel">-{totalRemoved}</span>
                </span>
              </div>
              <div className="diffFileTabs">
                {diffs.map((d) => (
                  <button
                    key={d.path}
                    type="button"
                    className={currentDiff?.path === d.path ? "active" : ""}
                    title={d.path}
                    onClick={() => onSelectDiffPath(d.path)}
                  >
                    <span className="diffTabName">{baseName(d.path)}</span>
                    <span className="diffStats">
                      <span className="statAdd">+{d.added}</span>
                      <span className="statDel">-{d.removed}</span>
                    </span>
                  </button>
                ))}
              </div>
              {currentDiff && (
                <div className="diffDrawerBody fill">
                  <div className="diffMetaBar">
                    <span className="mono diffFullPath" title={currentDiff.path}>
                      {currentDiff.path}
                    </span>
                    <div className="line">
                      <Icon
                        label={t("复制 Diff", "Copy Diff")}
                        onClick={() => onCopyDiff(currentDiff.patch)}
                      >
                        <Copy />
                      </Icon>
                      {canRevert && onRevertDiff && (
                        <button
                          type="button"
                          className="revertBtn"
                          disabled={reverting}
                          onClick={async () => {
                            setReverting(true);
                            try {
                              await onRevertDiff(currentDiff);
                            } finally {
                              setReverting(false);
                            }
                          }}
                        >
                          <RotateCcw />
                          {reverting
                            ? t("还原中…", "Reverting…")
                            : t("还原", "Revert")}
                        </button>
                      )}
                    </div>
                  </div>
                  <DiffView patch={currentDiff.patch} />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: SWARM & SUBAGENTS */}
      {tab === "agents" && (
        <div className="inspectorBody scroll fill">
          {inspectedSub || inspectedWorker ? (
            <div className="agentDetailView">
              <button
                type="button"
                className="backBtn"
                onClick={() => onSelectAgentId("")}
              >
                <ChevronLeft />
                <span>{t("返回代理列表", "Back to Agents")}</span>
              </button>
              {inspectedWorker ? (
                <>
                  <div className="agentDetailHead">
                    <span className={"agentDot " + inspectedWorker.state} />
                    <span className="agentName">@{inspectedWorker.name}</span>
                    <span className="agentRole">{inspectedWorker.role}</span>
                    <span className="agentBadge">{inspectedWorker.state}</span>
                  </div>
                  <div className="agentMetaLine">
                    <span>{inspectedWorker.model}</span>
                    <span>
                      {inspectedWorker.readOnly
                        ? t("只读", "Read-only")
                        : t("可读写", "Read/Write")}
                    </span>
                    {inspectedWorker.endedAt && (
                      <span>
                        {formatDuration(
                          inspectedWorker.endedAt - inspectedWorker.startedAt,
                        )}
                      </span>
                    )}
                  </div>
                  <div className="agentBriefBox">
                    <small>{t("任务简报", "Brief")}</small>
                    <p>{inspectedWorker.brief}</p>
                  </div>
                  {inspectedWorker.steps.length > 0 && (
                    <div className="agentStepsList">
                      <small>
                        {t(
                          `工具步骤 (${inspectedWorker.steps.length})`,
                          `Tool Steps (${inspectedWorker.steps.length})`,
                        )}
                      </small>
                      {inspectedWorker.steps.map((st) => (
                        <details key={st.id} className="miniStep">
                          <summary>
                            <span>{st.toolName}</span>
                            <span className="muted">
                              {String(
                                st.args.path ||
                                  st.args.pattern ||
                                  st.args.command ||
                                  "",
                              ).slice(0, 40)}
                            </span>
                          </summary>
                          <pre>{st.output || "(empty)"}</pre>
                        </details>
                      ))}
                    </div>
                  )}
                  {inspectedWorker.streamReasoning && (
                    <div className="agentStreamBox">
                      <small>{t("思考中…", "Thinking…")}</small>
                      <StreamingText text={inspectedWorker.streamReasoning} />
                    </div>
                  )}
                  <div className="agentOutputBox">
                    <small>{t("输出汇报", "Output")}</small>
                    {inspectedWorker.streamText ? (
                      <StreamingText text={inspectedWorker.streamText} />
                    ) : inspectedWorker.result ? (
                      <MarkdownView content={inspectedWorker.result} />
                    ) : inspectedWorker.error ? (
                      <div className="errorText">{inspectedWorker.error}</div>
                    ) : (
                      <span className="shimmerText">Working...</span>
                    )}
                  </div>
                </>
              ) : inspectedSub ? (
                <>
                  <div className="agentDetailHead">
                    <span className={"agentDot " + inspectedSub.status} />
                    <span className="agentName">{inspectedSub.role}</span>
                    <span className="agentBadge">{inspectedSub.status}</span>
                  </div>
                  <div className="agentMetaLine">
                    <span>{inspectedSub.model}</span>
                    <span>
                      {inspectedSub.readOnly
                        ? t("只读", "Read-only")
                        : t("可读写", "Read/Write")}
                    </span>
                    {inspectedSub.endedAt && (
                      <span>
                        {formatDuration(
                          inspectedSub.endedAt - inspectedSub.startedAt,
                        )}
                      </span>
                    )}
                  </div>
                  <div className="agentBriefBox">
                    <small>{t("委托任务", "Task Prompt")}</small>
                    <p>{inspectedSub.prompt}</p>
                  </div>
                  {inspectedSub.steps.length > 0 && (
                    <div className="agentStepsList">
                      <small>
                        {t(
                          `工具步骤 (${inspectedSub.steps.length})`,
                          `Tool Steps (${inspectedSub.steps.length})`,
                        )}
                      </small>
                      {inspectedSub.steps.map((st) => (
                        <details key={st.id} className="miniStep">
                          <summary>
                            <span>{st.toolName}</span>
                            <span className="muted">
                              {String(
                                st.args.path ||
                                  st.args.pattern ||
                                  st.args.command ||
                                  "",
                              ).slice(0, 40)}
                            </span>
                          </summary>
                          <pre>{st.output || "(empty)"}</pre>
                        </details>
                      ))}
                    </div>
                  )}
                  <div className="agentOutputBox">
                    <small>{t("返回结果", "Result")}</small>
                    {inspectedSub.streamText ? (
                      <StreamingText text={inspectedSub.streamText} />
                    ) : inspectedSub.result ? (
                      <MarkdownView content={inspectedSub.result} />
                    ) : inspectedSub.error ? (
                      <div className="errorText">{inspectedSub.error}</div>
                    ) : (
                      <span className="shimmerText">Working...</span>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <div className="agentsOverview">
              {/* AGY Swarm Roster & Board */}
              {(swarm.active || swarm.workers.length > 0 || swarm.board.length > 0) && (
                <div className="inspectorCard">
                  <div className="inspectorCardHead">
                    <span className="cardTitle">
                      {swarm.title || t("蜂群模式 (Swarm)", "Swarm Mode")}
                    </span>
                    {swarm.active && (
                      <button
                        type="button"
                        className="miniBtn"
                        onClick={onEndSwarm}
                      >
                        {t("退出蜂群", "Exit Swarm")}
                      </button>
                    )}
                  </div>
                  {swarm.workers.length === 0 ? (
                    <small className="muted">
                      {t(
                        "蜂群已就绪。发送复杂任务后，协调器将按需拉起多个并行 Worker 在共享看板协作。",
                        "Swarm active. Send a task and the coordinator will spawn parallel workers on the shared board.",
                      )}
                    </small>
                  ) : (
                    <div className="agentCardList">
                      {swarm.workers.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          className="agentCard"
                          onClick={() => onSelectAgentId(w.id)}
                        >
                          <div className="agentCardTop">
                            {w.state === "working" ? (
                              <Loader2 className="actIcon spin" />
                            ) : w.state === "errored" ? (
                              <AlertCircle className="actIcon err" />
                            ) : w.state === "killed" ? (
                              <Ban className="actIcon" />
                            ) : (
                              <CheckCircle2 className="actIcon ok" />
                            )}
                            <span className="agentName">@{w.name}</span>
                            <span className="agentRole fill">{w.role}</span>
                            <span className="agentBadge">{w.state}</span>
                          </div>
                          <div className="agentCardSub">
                            {w.state === "working" ? (
                              <span className="shimmerText">
                                {w.streamText
                                  ? w.streamText.slice(-60)
                                  : "Working..."}
                              </span>
                            ) : (
                              <span>
                                {(w.result || w.error || w.brief).slice(0, 90)}
                              </span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {swarm.board.length > 0 && (
                    <div className="swarmBoardSection">
                      <div className="boardHead">
                        <MessageSquare className="actIcon" />
                        <span>
                          {t(
                            `共享消息板 (${swarm.board.length})`,
                            `Shared Board (${swarm.board.length})`,
                          )}
                        </span>
                      </div>
                      <div className="boardList">
                        {swarm.board.slice(-12).map((p) => (
                          <div key={p.id} className={"boardPost " + p.kind}>
                            <div className="boardPostMeta">
                              <span>
                                @{p.from}
                                {p.to ? ` → @${p.to}` : ""}
                              </span>
                              <span>
                                {new Date(p.timestamp).toLocaleTimeString()}
                              </span>
                            </div>
                            <div className="boardPostBody">
                              {p.content.slice(0, 260)}
                              {p.content.length > 260 ? "…" : ""}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Subagent Runs */}
              <div className="inspectorCard">
                <div className="inspectorCardHead">
                  <span className="cardTitle">
                    {t("子代理任务 (Subagents)", "Subagent Runs")}
                  </span>
                  <span className="muted">{subagents.length}</span>
                </div>
                {subagents.length === 0 ? (
                  <small className="muted">
                    {t(
                      "暂无子代理记录。你可以直接要求 Agent 开启子代理，或输入 /swarm 启用蜂群协作。",
                      "No subagents yet. Ask the agent to spawn subagents or run /swarm for Swarm Mode.",
                    )}
                  </small>
                ) : (
                  <div className="agentCardList">
                    {subagents.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className="agentCard"
                        onClick={() => onSelectAgentId(s.id)}
                      >
                        <div className="agentCardTop">
                          {s.status === "running" ? (
                            <Loader2 className="actIcon spin" />
                          ) : s.status === "error" || s.status === "aborted" ? (
                            <AlertCircle className="actIcon err" />
                          ) : (
                            <CheckCircle2 className="actIcon ok" />
                          )}
                          <span className="agentName fill">{s.role}</span>
                          <span className="agentBadge">
                            {s.steps.length > 0
                              ? `${s.steps.length} ${t("步", "steps")}`
                              : s.status}
                          </span>
                        </div>
                        <div className="agentCardSub">
                          {s.status === "running" ? (
                            <span className="shimmerText">
                              {s.streamText
                                ? s.streamText.slice(-60)
                                : "Working..."}
                            </span>
                          ) : (
                            <span>
                              {(s.result || s.error || s.prompt).slice(0, 90)}
                            </span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CLAUDE CODE STYLE CONTEXT INSPECTOR */}
      {tab === "context" && (
        <div className="inspectorBody scroll fill">
          <div className="inspectorCard">
            <div className="ctxHeadRow">
              <div>
                <div className="ctxPctBig">{context.pct.toFixed(1)}%</div>
                <small className="muted">
                  {context.totalTokens.toLocaleString()} /{" "}
                  {context.limit.toLocaleString()} tokens
                </small>
              </div>
              <span className="tagPill">
                {context.isExact
                  ? t("API 实测", "API usage")
                  : t("实时估算", "Estimated")}
              </span>
            </div>

            {/* Claude Code style 10x10 visual dot matrix */}
            <div
              className="ctxDotGrid"
              aria-label={t("上下文占用矩阵", "Context usage grid")}
            >
              {dots.map((d, idx) => (
                <span
                  key={idx}
                  className="ctxDot"
                  style={{ background: d.color }}
                  title={d.title}
                />
              ))}
            </div>

            {/* Segmented linear bar */}
            <div className="ctxStackBar">
              {dotCategories.map((cat) => {
                const w = (cat.tokens / Math.max(1, context.limit)) * 100;
                if (w <= 0) return null;
                return (
                  <span
                    key={cat.key}
                    style={{
                      width: `${Math.min(100, w)}%`,
                      background: cat.color,
                    }}
                    title={`${cat.label}: ${cat.tokens.toLocaleString()} tokens`}
                  />
                );
              })}
            </div>

            <div className="ctxTable">
              {dotCategories.map((cat) => {
                const p = ((cat.tokens / Math.max(1, context.limit)) * 100).toFixed(
                  1,
                );
                return (
                  <div key={cat.key} className="ctxRow">
                    <span
                      className="ctxSwatch"
                      style={{ background: cat.color }}
                    />
                    <span className="ctxLabel fill">{cat.label}</span>
                    <span className="ctxNum mono">
                      {cat.tokens.toLocaleString()}
                    </span>
                    <span className="ctxPct mono">{p}%</span>
                  </div>
                );
              })}
              <div className="ctxRow free">
                <span
                  className="ctxSwatch"
                  style={{ background: "var(--surface-2)" }}
                />
                <span className="ctxLabel fill">
                  {t("剩余可用空间", "Free space")}
                </span>
                <span className="ctxNum mono">
                  {context.freeTokens.toLocaleString()}
                </span>
                <span className="ctxPct mono">
                  {Math.max(0, 100 - context.pct).toFixed(1)}%
                </span>
              </div>
            </div>

            {(context.inputTokens !== undefined ||
              context.cachedTokens !== undefined ||
              context.imageCount > 0) && (
              <div className="ctxExtraStats">
                {context.inputTokens !== undefined && (
                  <span>
                    {t("上次输入", "Last input")}:{" "}
                    {context.inputTokens.toLocaleString()}
                  </span>
                )}
                {context.outputTokens !== undefined && (
                  <span>
                    {t("上次输出", "Last output")}:{" "}
                    {context.outputTokens.toLocaleString()}
                  </span>
                )}
                {context.cachedTokens !== undefined && context.cachedTokens > 0 && (
                  <span>
                    {t("缓存命中", "Cached")}:{" "}
                    {context.cachedTokens.toLocaleString()}
                  </span>
                )}
                {context.imageCount > 0 && (
                  <span>
                    {t("视觉截图", "Screenshots")}: {context.imageCount}
                  </span>
                )}
              </div>
            )}

            <div className="line wrapRow" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="ghostBtn"
                onClick={onCompact}
                disabled={context.messageCount === 0}
              >
                <Minimize2 />
                {t("压缩上下文 (/compact)", "Compact (/compact)")}
              </button>
              <button
                type="button"
                className="ghostBtn"
                onClick={onOpenContextSettings}
              >
                <Settings2 />
                {t("调整窗口上限", "Edit Window")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: WORKSPACE FILES & SESSION TOOLS */}
      {tab === "files" && (
        <div className="inspectorBody scroll fill">
          {goal && (
            <div className="inspectorCard">
              <div className="inspectorCardHead">
                <span className="line">
                  <Target className="actIcon" />
                  <span className="cardTitle">{t("当前目标", "Pinned Goal")}</span>
                </span>
              </div>
              <p className="muted" style={{ fontSize: 12.5 }}>
                {goal}
              </p>
            </div>
          )}

          <div className="inspectorCard">
            <div className="inspectorCardHead">
              <span className="line">
                <Monitor className="actIcon" />
                <span className="cardTitle">Computer Use</span>
              </span>
              <span
                className={
                  "sandboxBadge" +
                  (sandboxMode === "unsandboxed" ? " ok" : " warn")
                }
              >
                {sandboxMode === "unsandboxed"
                  ? cuRunning
                    ? t("运行中", "Running")
                    : t("已就绪", "Ready")
                  : t("沙箱受限", "Sandboxed")}
              </span>
            </div>
            <div className="line wrapRow">
              <button
                type="button"
                className="ghostBtn"
                disabled={!rt || sandboxMode !== "unsandboxed"}
                onClick={onTestScreenshot}
              >
                <Camera />
                {t("截屏自测", "Test Screenshot")}
              </button>
              {cuRunning && (
                <button
                  type="button"
                  className="cuStopBtn"
                  onClick={onStopComputerUse}
                >
                  <OctagonX />
                  {t("急停", "Stop")}
                </button>
              )}
            </div>
          </div>

          <div className="inspectorCard fill">
            <div className="inspectorCardHead">
              <span className="cardTitle">
                {cwd ? baseName(cwd) : t("工作区文件", "Workspace Files")}
              </span>
              <span className="muted">{wsFiles.length}</span>
            </div>
            {!cwd ? (
              <small className="muted">
                {t(
                  "尚未选择工作区。点击左下角目录按钮选择本地项目文件夹。",
                  "No workspace selected. Click the workspace button at bottom-left to choose a local folder.",
                )}
              </small>
            ) : previewFile ? (
              <div className="filePreviewBox">
                <div className="line">
                  <button
                    type="button"
                    className="backBtn"
                    onClick={() => setPreviewFile(null)}
                  >
                    <ChevronLeft />
                    <span>{previewFile.name}</span>
                  </button>
                  <span className="fill" />
                  <button
                    type="button"
                    className="miniBtn"
                    onClick={() => onInsertMention(previewFile.name)}
                  >
                    <Plus /> @{previewFile.name}
                  </button>
                </div>
                <pre className="filePreviewCode">{previewFile.content}</pre>
              </div>
            ) : loadingFile ? (
              <div className="line muted">
                <RefreshCw className="actIcon spin" />
                <span>{t("读取中…", "Loading…")}</span>
              </div>
            ) : (
              <div className="wsFileList">
                {wsFiles.map((f) => (
                  <div key={f.name} className="wsFileRow">
                    <button
                      type="button"
                      className="wsFileName fill"
                      onClick={() =>
                        f.kind === "file"
                          ? void openPreview(f.name)
                          : onInsertMention(f.name)
                      }
                    >
                      {f.kind === "directory" ? (
                        <Folder className="actIcon" />
                      ) : (
                        <FileText className="actIcon" />
                      )}
                      <span>{f.name}</span>
                    </button>
                    <button
                      type="button"
                      className="miniBtn"
                      title={t("插入 @引用", "Insert @mention")}
                      onClick={() => onInsertMention(f.name)}
                    >
                      @
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
