import { useState, useEffect, useRef } from "react";
import type { Session } from "@websharp/sdk";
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
  FileCode2,
  FileImage,
  FileVideo,
  FileAudio,
  FileArchive,
  FileSpreadsheet,
  Folder,
  RefreshCw,
  Plus,
  Monitor,
  Camera,
  OctagonX,
  Target,
  ChevronLeft,
  ChevronRight,
  Settings2,
  ExternalLink,
  Download,
  Maximize2,
  Search,
  Power,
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
import {
  CuScreenshotPreview,
  DiffView,
  MarkdownView,
  StreamingText,
} from "./agentComponents";
import { type CuSnapshotMeta } from "./agentComputerUse";
import {
  type FilePreviewData,
  classifyFileIcon,
  formatFileSize,
  loadWorkspaceFilePreview,
  revokePreviewUrl,
} from "./agentFilePreview";
import { Icon } from "./common";
import { useLang } from "./i18n";

type DirEntry = {
  name: string;
  kind: "file" | "directory" | "other";
  size?: number;
};

function FileKindIcon({ name }: { name: string }) {
  const kind = classifyFileIcon(name);
  switch (kind) {
    case "pdf":
      return <FileText className="actIcon fileIconPdf" />;
    case "image":
      return <FileImage className="actIcon fileIconMedia" />;
    case "video":
      return <FileVideo className="actIcon fileIconMedia" />;
    case "audio":
      return <FileAudio className="actIcon fileIconMedia" />;
    case "office":
      return <FileSpreadsheet className="actIcon fileIconOffice" />;
    case "archive":
      return <FileArchive className="actIcon fileIconArchive" />;
    case "code":
      return <FileCode2 className="actIcon fileIconCode" />;
    default:
      return <FileText className="actIcon" />;
  }
}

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
  cuMode,
  cuRunning,
  cuSnapshot,
  cuChecking,
  sandboxMode,
  onToggleCuMode,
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
  cuMode: boolean;
  cuRunning: boolean;
  cuSnapshot: CuSnapshotMeta | null;
  cuChecking?: boolean;
  sandboxMode: string;
  onToggleCuMode: () => void;
  onTestScreenshot: () => void;
  onStopComputerUse: () => void;
}) {
  const { t } = useLang();
  const [reverting, setReverting] = useState(false);
  const [previewFile, setPreviewFile] = useState<FilePreviewData | null>(null);
  const [previewView, setPreviewView] = useState<"rendered" | "source">(
    "rendered",
  );
  const [previewSheet, setPreviewSheet] = useState(0);
  const [previewWrap, setPreviewWrap] = useState(false);
  const [imgMeta, setImgMeta] = useState<{ w: number; h: number } | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [subPath, setSubPath] = useState<string[]>([]);
  const [dirItems, setDirItems] = useState<DirEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [fileFilter, setFileFilter] = useState("");
  const previewRef = useRef<FilePreviewData | null>(null);
  previewRef.current = previewFile;

  const setSafePreview = (next: FilePreviewData | null) => {
    setPreviewFile((prev) => {
      if (prev && prev !== next) revokePreviewUrl(prev);
      return next;
    });
    setPreviewView("rendered");
    setPreviewSheet(0);
    setImgMeta(null);
  };

  useEffect(() => {
    setSafePreview(null);
    setSubPath([]);
    setFileFilter("");
  }, [cwd]);

  useEffect(() => {
    return () => revokePreviewUrl(previewRef.current);
  }, []);

  const sep = cwd.includes("\\") ? "\\" : "/";
  const currentDirPath = cwd
    ? subPath.length
      ? cwd.replace(/[\\/]+$/, "") + sep + subPath.join(sep)
      : cwd
    : "";

  const loadDirectory = async (pathToLoad: string) => {
    if (!rt || !pathToLoad) return;
    setLoadingDir(true);
    try {
      const res = await rt.fs.list({ path: pathToLoad }, { limit: 400 });
      const sorted = [...res.items].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      setDirItems(
        sorted.map((x) => ({
          name: x.name,
          kind: x.kind,
          size: x.size !== undefined ? Number(x.size) : undefined,
        })),
      );
    } catch {
      setDirItems([]);
    } finally {
      setLoadingDir(false);
    }
  };

  useEffect(() => {
    if (!rt || !currentDirPath) {
      setDirItems([]);
      return;
    }
    if (subPath.length === 0 && wsFiles.length > 0) {
      setDirItems(wsFiles);
    }
    void loadDirectory(currentDirPath);
  }, [rt, currentDirPath]);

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
      onResize(Math.max(320, Math.min(860, startW + delta)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function openPreview(fileName: string) {
    if (!rt || !currentDirPath) return;
    setLoadingFile(true);
    try {
      const full = currentDirPath.replace(/[\\/]+$/, "") + sep + fileName;
      const relPath = subPath.length
        ? [...subPath, fileName].join("/")
        : fileName;
      const data = await loadWorkspaceFilePreview(rt, full, fileName, relPath);
      setSafePreview(data);
    } finally {
      setLoadingFile(false);
    }
  }

  const shownFiles = fileFilter.trim()
    ? dirItems.filter((f) =>
        f.name.toLowerCase().includes(fileFilter.trim().toLowerCase()),
      )
    : dirItems;

  // 100-dot visual context allocation grid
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
              {/* Multi-Agent Swarm Roster & Board */}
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

      {/* TAB 3: CONTEXT WINDOW INSPECTOR */}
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

            {/* 10x10 visual context dot matrix */}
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

      {/* TAB 4: WORKSPACE FILES & COMPUTER USE MONITOR */}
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
                <span className="cardTitle">Computer Use (/cu)</span>
              </span>
              <span
                className={
                  "sandboxBadge" +
                  (sandboxMode === "unsandboxed"
                    ? cuMode || cuRunning
                      ? " ok"
                      : ""
                    : " warn")
                }
              >
                {sandboxMode === "unsandboxed"
                  ? cuRunning
                    ? t("运行中", "Active")
                    : cuMode
                      ? t("已开启", "Enabled")
                      : t("已就绪", "Ready")
                  : t("沙箱受限", "Sandboxed")}
              </span>
            </div>
            <div className="line wrapRow">
              <button
                type="button"
                className={cuMode ? "ghostBtn cuToggleOn" : "ghostBtn"}
                disabled={!rt || sandboxMode !== "unsandboxed"}
                onClick={onToggleCuMode}
              >
                <Power />
                {cuMode
                  ? t("关闭 /cu 模式", "Disable /cu")
                  : t("开启 /cu 模式", "Enable /cu")}
              </button>
              <button
                type="button"
                className="ghostBtn"
                disabled={!rt || sandboxMode !== "unsandboxed" || cuChecking}
                onClick={onTestScreenshot}
              >
                <Camera />
                {cuChecking
                  ? t("捕获中…", "Capturing…")
                  : t("刷新画面", "Snapshot")}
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
            {cuSnapshot && (
              <div className="cuMonitorBox">
                <CuScreenshotPreview
                  src={cuSnapshot.dataUrl}
                  marker={cuSnapshot.marker}
                  compact
                />
                <div className="cuMonitorMeta muted">
                  <span>
                    {cuSnapshot.width}×{cuSnapshot.height}
                    {cuSnapshot.monitors && cuSnapshot.monitors.length > 1
                      ? ` · ${cuSnapshot.monitors.length} ${t("屏", "displays")}`
                      : ""}
                    {cuSnapshot.timing && cuSnapshot.timing.totalMs > 0
                      ? ` · ${cuSnapshot.timing.totalMs}ms`
                      : ""}
                  </span>
                  {cuSnapshot.activeWindow && (
                    <span className="cuMonitorWin" title={cuSnapshot.activeWindow}>
                      {cuSnapshot.activeWindow}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="inspectorCard fill">
            <div className="inspectorCardHead">
              <span className="cardTitle">
                {cwd ? baseName(cwd) : t("工作区文件", "Workspace Files")}
              </span>
              <span className="line" style={{ gap: 6 }}>
                <span className="muted">{shownFiles.length}</span>
                {cwd && rt && (
                  <button
                    type="button"
                    className="miniBtn"
                    title={t("刷新目录", "Refresh folder")}
                    onClick={() => void loadDirectory(currentDirPath)}
                  >
                    <RefreshCw className={loadingDir ? "spin" : ""} />
                  </button>
                )}
              </span>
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
                <div className="filePreviewBar">
                  <button
                    type="button"
                    className="backBtn"
                    onClick={() => setSafePreview(null)}
                  >
                    <ChevronLeft />
                    <span className="filePreviewName" title={previewFile.relPath}>
                      {previewFile.name}
                    </span>
                  </button>
                  <span className="fill" />
                  {"size" in previewFile && previewFile.size !== undefined && (
                    <span className="fileMetaTag">
                      {formatFileSize(previewFile.size)}
                    </span>
                  )}
                  {(previewFile.kind === "pdf" ||
                    previewFile.kind === "office" ||
                    previewFile.kind === "csv") && (
                    <button
                      type="button"
                      className="miniBtn"
                      title={
                        width < 640
                          ? t("加宽侧边栏阅读", "Widen sidebar")
                          : t("恢复侧边栏宽度", "Restore width")
                      }
                      onClick={() => onResize(width < 640 ? 680 : 410)}
                    >
                      <Maximize2 />
                    </button>
                  )}
                  {"blobUrl" in previewFile && previewFile.blobUrl && (
                    <>
                      <a
                        className="miniBtn"
                        href={previewFile.blobUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={t("在新标签页打开", "Open in new tab")}
                      >
                        <ExternalLink />
                      </a>
                      <a
                        className="miniBtn"
                        href={previewFile.blobUrl}
                        download={previewFile.name}
                        title={t("下载副本", "Download copy")}
                      >
                        <Download />
                      </a>
                    </>
                  )}
                  <button
                    type="button"
                    className="miniBtn"
                    title={t("插入 @引用", "Insert @mention")}
                    onClick={() => onInsertMention(previewFile.relPath)}
                  >
                    <Plus /> @
                  </button>
                </div>

                {/* Format-specific view toggles */}
                {(previewFile.kind === "markdown" ||
                  previewFile.kind === "html" ||
                  previewFile.kind === "csv" ||
                  previewFile.kind === "json" ||
                  (previewFile.kind === "image" && previewFile.svgText)) && (
                  <div className="filePreviewTabs">
                    <button
                      type="button"
                      className={previewView === "rendered" ? "active" : ""}
                      onClick={() => setPreviewView("rendered")}
                    >
                      {previewFile.kind === "csv"
                        ? t("表格视图", "Table")
                        : previewFile.kind === "json"
                          ? t("格式化", "Formatted")
                          : t("预览", "Preview")}
                    </button>
                    <button
                      type="button"
                      className={previewView === "source" ? "active" : ""}
                      onClick={() => setPreviewView("source")}
                    >
                      {t("源码", "Source")}
                    </button>
                    <span className="fill" />
                    {"text" in previewFile && (
                      <button
                        type="button"
                        className="miniBtn"
                        onClick={() =>
                          void navigator.clipboard.writeText(previewFile.text)
                        }
                      >
                        <Copy /> {t("复制", "Copy")}
                      </button>
                    )}
                  </div>
                )}

                {previewFile.kind === "code" && (
                  <div className="filePreviewTabs">
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {previewFile.lang.toUpperCase()} · {previewFile.lineCount}{" "}
                      {t("行", "lines")}
                      {previewFile.truncated
                        ? ` · ${t("仅显示前 512 KB", "first 512 KB")}`
                        : ""}
                    </span>
                    <span className="fill" />
                    <button
                      type="button"
                      className={previewWrap ? "active" : ""}
                      onClick={() => setPreviewWrap((w) => !w)}
                    >
                      {t("换行", "Wrap")}
                    </button>
                    <button
                      type="button"
                      className="miniBtn"
                      onClick={() =>
                        void navigator.clipboard.writeText(previewFile.text)
                      }
                    >
                      <Copy />
                    </button>
                  </div>
                )}

                {/* PDF Preview */}
                {previewFile.kind === "pdf" && (
                  <div className="filePreviewPdfWrap">
                    <iframe
                      className="filePreviewPdf"
                      src={previewFile.blobUrl}
                      title={previewFile.name}
                    />
                    <div className="filePreviewHint muted">
                      {t(
                        "若浏览器禁用了内嵌 PDF，请点击上方 ↗ 在新标签页打开。",
                        "If your browser blocks inline PDF frames, click ↗ above to open in a new tab.",
                      )}
                    </div>
                  </div>
                )}

                {/* Image / SVG Preview */}
                {previewFile.kind === "image" &&
                  (previewView === "source" && previewFile.svgText ? (
                    <pre className="filePreviewCode">{previewFile.svgText}</pre>
                  ) : (
                    <div className="filePreviewMediaWrap">
                      <div className="filePreviewChecker">
                        <img
                          className="filePreviewImg"
                          src={previewFile.blobUrl}
                          alt={previewFile.name}
                          onLoad={(e) =>
                            setImgMeta({
                              w: e.currentTarget.naturalWidth,
                              h: e.currentTarget.naturalHeight,
                            })
                          }
                        />
                      </div>
                      {imgMeta && (
                        <small className="muted">
                          {imgMeta.w} × {imgMeta.h} px · {previewFile.mime}
                        </small>
                      )}
                    </div>
                  ))}

                {/* Video Preview */}
                {previewFile.kind === "video" && (
                  <div className="filePreviewMediaWrap">
                    <video
                      className="filePreviewVideo"
                      src={previewFile.blobUrl}
                      controls
                      playsInline
                    />
                  </div>
                )}

                {/* Audio Preview */}
                {previewFile.kind === "audio" && (
                  <div className="filePreviewMediaWrap">
                    <audio
                      className="filePreviewAudio"
                      src={previewFile.blobUrl}
                      controls
                    />
                  </div>
                )}

                {/* Markdown Preview */}
                {previewFile.kind === "markdown" &&
                  (previewView === "rendered" ? (
                    <div className="filePreviewDoc">
                      <MarkdownView content={previewFile.text} />
                    </div>
                  ) : (
                    <pre className="filePreviewCode">{previewFile.text}</pre>
                  ))}

                {/* HTML Sandboxed Preview */}
                {previewFile.kind === "html" &&
                  (previewView === "rendered" ? (
                    <iframe
                      className="filePreviewHtml"
                      sandbox=""
                      srcDoc={previewFile.text}
                      title={previewFile.name}
                    />
                  ) : (
                    <pre className="filePreviewCode">{previewFile.text}</pre>
                  ))}

                {/* CSV / TSV Table Preview */}
                {previewFile.kind === "csv" &&
                  (previewView === "rendered" ? (
                    <div className="filePreviewTableWrap">
                      <table className="filePreviewTable">
                        {previewFile.headers.length > 0 && (
                          <thead>
                            <tr>
                              {previewFile.headers.map((h, idx) => (
                                <th key={idx}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                        )}
                        <tbody>
                          {previewFile.rows.map((r, rIdx) => (
                            <tr key={rIdx}>
                              {r.map((cell, cIdx) => (
                                <td key={cIdx}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <pre className="filePreviewCode">{previewFile.text}</pre>
                  ))}

                {/* JSON Preview */}
                {previewFile.kind === "json" && (
                  <pre className="filePreviewCode">
                    {previewView === "rendered"
                      ? previewFile.pretty
                      : previewFile.text}
                  </pre>
                )}

                {/* Office (.docx / .pptx / .xlsx) Preview */}
                {previewFile.kind === "office" && (
                  <div className="filePreviewOffice">
                    {previewFile.sections.length > 1 && (
                      <div className="filePreviewTabs">
                        {previewFile.sections.map((sec, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className={previewSheet === idx ? "active" : ""}
                            onClick={() => setPreviewSheet(idx)}
                          >
                            {sec.title}
                          </button>
                        ))}
                      </div>
                    )}
                    {(() => {
                      const sec =
                        previewFile.sections[previewSheet] ||
                        previewFile.sections[0];
                      if (!sec) return null;
                      if (sec.table && sec.table.length > 0) {
                        const [head, ...body] = sec.table;
                        return (
                          <div className="filePreviewTableWrap">
                            <table className="filePreviewTable">
                              <thead>
                                <tr>
                                  {head.map((c, i) => (
                                    <th key={i}>{c}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {body.map((r, ri) => (
                                  <tr key={ri}>
                                    {r.map((c, ci) => (
                                      <td key={ci}>{c}</td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      }
                      return (
                        <div className="filePreviewDoc">
                          <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                            {sec.title}
                          </div>
                          <pre className="filePreviewTextBody">{sec.body}</pre>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Archive (.zip / .xpi / .jar / .epub) Preview */}
                {previewFile.kind === "archive" && (
                  <div className="filePreviewArchive">
                    <small className="muted">
                      {t(
                        `共 ${previewFile.totalCount} 项（显示前 ${previewFile.entries.length} 项）`,
                        `${previewFile.totalCount} entries (showing ${previewFile.entries.length})`,
                      )}
                    </small>
                    <div className="archiveList">
                      {previewFile.entries.map((en) => (
                        <div key={en.name} className="archiveRow">
                          {en.dir ? (
                            <Folder className="actIcon" />
                          ) : (
                            <FileKindIcon name={en.name} />
                          )}
                          <span className="fill archiveName" title={en.name}>
                            {en.name}
                          </span>
                          {!en.dir && (
                            <span className="muted">{formatFileSize(en.size)}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Code / Plain Text Preview */}
                {previewFile.kind === "code" && (
                  <pre
                    className={
                      "filePreviewCode" + (previewWrap ? " wrap" : "")
                    }
                  >
                    {previewFile.text}
                  </pre>
                )}

                {/* Binary Inspector */}
                {previewFile.kind === "binary" && (
                  <div className="filePreviewBinary">
                    <div className="binaryMetaRow">
                      <span className="fileMetaTag">{previewFile.signature}</span>
                      <span className="muted">
                        {formatFileSize(previewFile.size)}
                      </span>
                    </div>
                    <small className="muted">
                      {t(
                        "二进制文件无法作为纯文本显示，以下为头部 Hex / ASCII 摘要：",
                        "Binary file cannot render as plain text. Header Hex / ASCII preview:",
                      )}
                    </small>
                    <pre className="filePreviewCode hexDump">
                      {previewFile.hexDump}
                    </pre>
                  </div>
                )}

                {/* Too Large Guard */}
                {previewFile.kind === "too_large" && (
                  <div className="filePreviewNotice">
                    <AlertCircle className="actIcon warn" />
                    <div>
                      <div>{previewFile.reason}</div>
                      <small className="muted">
                        {t("当前大小：", "File size: ")}{" "}
                        {formatFileSize(previewFile.size)}
                      </small>
                    </div>
                  </div>
                )}

                {/* Error */}
                {previewFile.kind === "error" && (
                  <div className="filePreviewNotice">
                    <AlertCircle className="actIcon err" />
                    <div>{previewFile.message}</div>
                  </div>
                )}
              </div>
            ) : loadingFile ? (
              <div className="line muted">
                <RefreshCw className="actIcon spin" />
                <span>{t("读取文件中…", "Loading file…")}</span>
              </div>
            ) : (
              <>
                {/* Breadcrumb Navigation + Filter */}
                {subPath.length > 0 && (
                  <div className="wsBreadcrumbs">
                    <button
                      type="button"
                      className="crumbBtn"
                      onClick={() => setSubPath([])}
                    >
                      {baseName(cwd)}
                    </button>
                    {subPath.map((seg, idx) => (
                      <span key={idx} className="crumbSeg">
                        <ChevronRight className="crumbSep" />
                        <button
                          type="button"
                          className="crumbBtn"
                          onClick={() => setSubPath(subPath.slice(0, idx + 1))}
                        >
                          {seg}
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="wsFilterRow">
                  <Search className="wsFilterIcon" />
                  <input
                    className="wsFilterInput"
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    placeholder={t("筛选文件（支持 PDF / 图片 / 代码 / Office）…", "Filter files (PDF, images, code, Office)…")}
                  />
                  {fileFilter && (
                    <button
                      type="button"
                      className="miniBtn"
                      onClick={() => setFileFilter("")}
                    >
                      <X />
                    </button>
                  )}
                </div>
                <div className="wsFileList">
                  {subPath.length > 0 && !fileFilter && (
                    <div className="wsFileRow">
                      <button
                        type="button"
                        className="wsFileName fill"
                        onClick={() => setSubPath((p) => p.slice(0, -1))}
                      >
                        <ChevronLeft className="actIcon" />
                        <span>..</span>
                      </button>
                    </div>
                  )}
                  {shownFiles.map((f) => {
                    const relPath = subPath.length
                      ? [...subPath, f.name].join("/")
                      : f.name;
                    return (
                      <div key={f.name} className="wsFileRow">
                        <button
                          type="button"
                          className="wsFileName fill"
                          onClick={() =>
                            f.kind === "directory"
                              ? (setFileFilter(""),
                                setSubPath((p) => [...p, f.name]))
                              : void openPreview(f.name)
                          }
                        >
                          {f.kind === "directory" ? (
                            <Folder className="actIcon" />
                          ) : (
                            <FileKindIcon name={f.name} />
                          )}
                          <span className="wsFileLabel">{f.name}</span>
                          {f.kind === "file" && f.size !== undefined && (
                            <span className="wsFileSize">
                              {formatFileSize(f.size)}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="miniBtn"
                          title={t("插入 @引用", "Insert @mention")}
                          onClick={() => onInsertMention(relPath)}
                        >
                          @
                        </button>
                      </div>
                    );
                  })}
                  {shownFiles.length === 0 && !loadingDir && (
                    <small className="muted" style={{ padding: "8px 4px" }}>
                      {fileFilter
                        ? t("没有匹配的文件", "No matching files")
                        : t("空目录", "Empty directory")}
                    </small>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
