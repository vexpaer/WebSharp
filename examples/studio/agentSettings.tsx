import type { ReactNode } from "react";
import {
  Cpu,
  Shield,
  Palette,
  FileCode2,
  HardDrive,
  Terminal,
  RefreshCw,
  FolderOpen,
  Upload,
  Download,
  FolderSync,
  Trash2,
  RotateCcw,
  Unlink,
  LogIn,
  LogOut,
  ExternalLink,
  Monitor,
  Camera,
  OctagonX,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { Dialog } from "./common";
import {
  type AgentPrefs,
  type AuthMode,
  type FontSizeMode,
  type Model,
  type PermissionMode,
  type ReasoningEffort,
  type SendKeyMode,
  type TempPreset,
  type ThemeMode,
  type Thread,
  type WidthMode,
  PERMISSION_INFO,
} from "./agentTypes";
import { estimateStorageBytes, formatBytes } from "./agentStorage";
import { GPT_DEFAULT_MODELS, type GptAuthSession } from "./agentGptAuth";

export type SettingsTab = "模型" | "权限" | "外观" | "指令" | "存储" | "命令";

const NAV_ITEMS: { key: SettingsTab; label: string; Icon: typeof Cpu }[] = [
  { key: "模型", label: "模型与连接", Icon: Cpu },
  { key: "权限", label: "权限与安全", Icon: Shield },
  { key: "外观", label: "外观与折叠", Icon: Palette },
  { key: "指令", label: "指令与上下文", Icon: FileCode2 },
  { key: "存储", label: "存储与迁移", Icon: HardDrive },
  { key: "命令", label: "命令与快捷键", Icon: Terminal },
];

export function AgentSettingsDialog({
  tab,
  onTab,
  onClose,
  onDone,
  url,
  onUrl,
  token,
  onToken,
  model,
  onModel,
  models,
  loading,
  status,
  onDiscover,
  limit,
  onLimit,
  native,
  onNative,
  allow,
  onAllow,
  instructions,
  onInstructions,
  prefs,
  onPrefs,
  sessionAllowed,
  onClearSessionAllowed,
  threads,
  connected,
  sandboxMode,
  syncStatus,
  onMigrateToFolder,
  onLoadFromFolder,
  onSyncNow,
  onDisconnectFolder,
  onExportJson,
  onImportJson,
  onPruneEmpty,
  commands,
  cmdIcon,
  gptAuth,
  gptLoginPending,
  gptLoginUrl,
  gptCallbackInput,
  onGptCallbackInput,
  onGptStartLogin,
  onGptCompleteManual,
  onGptCancelLogin,
  onGptLogout,
  cuRunning,
  onStopComputerUse,
  onTestScreenshot,
}: {
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  onClose: () => void;
  onDone: () => void;
  url: string;
  onUrl: (v: string) => void;
  token: string;
  onToken: (v: string) => void;
  model: string;
  onModel: (v: string) => void;
  models: Model[];
  loading: boolean;
  status: string;
  onDiscover: () => void;
  limit: number;
  onLimit: (n: number) => void;
  native: boolean;
  onNative: (v: boolean) => void;
  allow: boolean;
  onAllow: (v: boolean) => void;
  instructions: string;
  onInstructions: (v: string) => void;
  prefs: AgentPrefs;
  onPrefs: (patch: Partial<AgentPrefs>) => void;
  sessionAllowed: string[];
  onClearSessionAllowed: () => void;
  threads: Thread[];
  connected: boolean;
  sandboxMode: string;
  syncStatus: string;
  onMigrateToFolder: () => void;
  onLoadFromFolder: () => void;
  onSyncNow: () => void;
  onDisconnectFolder: () => void;
  onExportJson: () => void;
  onImportJson: () => void;
  onPruneEmpty: () => void;
  commands: readonly [string, string][];
  cmdIcon: (key: string) => ReactNode;
  gptAuth: GptAuthSession | null;
  gptLoginPending: boolean;
  gptLoginUrl: string;
  gptCallbackInput: string;
  onGptCallbackInput: (v: string) => void;
  onGptStartLogin: () => void;
  onGptCompleteManual: () => void;
  onGptCancelLogin: () => void;
  onGptLogout: () => void;
  cuRunning: boolean;
  onStopComputerUse: () => void;
  onTestScreenshot: () => void;
}) {
  const totalMessages = threads.reduce((n, t) => n + t.messages.length, 0);
  const storageSize = formatBytes(estimateStorageBytes(threads));
  const canUseDisk = connected;
  const isUnsandboxed = sandboxMode === "unsandboxed";

  return (
    <Dialog title="Web# Agent 设置" close={onClose}>
      <div className="settingsShell">
        <nav className="settingsNav" aria-label="设置分类">
          {NAV_ITEMS.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              className={tab === key ? "active" : ""}
              onClick={() => onTab(key)}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="settingsContent scroll">
          {tab === "模型" && (
            <div className="settingsSection">
              <div className="sectionTitle">接入方式</div>
              <div className="line segRow">
                {(
                  [
                    ["api", "自定义 API（OpenAI 兼容）"],
                    ["gpt", "ChatGPT / GPT 账号登录"],
                  ] as [AuthMode, string][]
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={prefs.authMode === k}
                    onClick={() => {
                      onPrefs({ authMode: k });
                      if (k === "gpt" && !model) {
                        onModel(GPT_DEFAULT_MODELS[0]);
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {prefs.authMode === "gpt" ? (
                <>
                  <div className="gptAuthCard">
                    {gptAuth ? (
                      <div className="gptAccountRow">
                        <div className="gptAccountInfo">
                          <div className="line">
                            <CheckCircle2 className="actIcon ok" />
                            <b>
                              {gptAuth.email ||
                                gptAuth.name ||
                                "ChatGPT 账号已登录"}
                            </b>
                            {gptAuth.planType && (
                              <span className="tagPill">
                                {gptAuth.planType}
                              </span>
                            )}
                          </div>
                          {gptAuth.accountId && (
                            <small className="muted">
                              Account ID · {gptAuth.accountId.slice(0, 12)}…
                            </small>
                          )}
                        </div>
                        <button
                          type="button"
                          className="ghostBtn"
                          onClick={onGptLogout}
                        >
                          <LogOut />
                          退出登录
                        </button>
                      </div>
                    ) : gptLoginPending ? (
                      <div className="gptPendingBox">
                        <div className="line wrapRow">
                          <b>正在等待 OpenAI OAuth 授权完成…</b>
                          {gptLoginUrl && (
                            <button
                              type="button"
                              className="ghostBtn"
                              onClick={() =>
                                window.open(
                                  gptLoginUrl,
                                  "_blank",
                                  "noopener,noreferrer",
                                )
                              }
                            >
                              <ExternalLink />
                              重新打开登录页
                            </button>
                          )}
                        </div>
                        <small>
                          {connected
                            ? "已通过 Web# 启动本机回调监听（http://localhost:1455/auth/callback），浏览器登录完成后将自动回填；若端口被占用，也可直接粘贴浏览器跳转后的回调链接："
                            : "未连接 Web# 时请将登录完成后的浏览器回调链接（http://localhost:1455/auth/callback?code=...）粘贴到下方："}
                        </small>
                        <input
                          placeholder="粘贴回调链接或授权码 code…"
                          value={gptCallbackInput}
                          onChange={(e) => onGptCallbackInput(e.target.value)}
                        />
                        <div className="line wrapRow">
                          <button
                            type="button"
                            className="selected"
                            disabled={!gptCallbackInput.trim()}
                            onClick={onGptCompleteManual}
                          >
                            完成登录
                          </button>
                          <button
                            type="button"
                            className="ghostBtn"
                            onClick={onGptCancelLogin}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="gptSignInBox">
                        <p>
                          使用 OpenAI OAuth 2.0 PKCE 登录你的 ChatGPT / Codex
                          账号，无需手工填写 API Key。登录后的请求直接经 Web#
                          本机通道（零 CORS）访问 OpenAI Codex Responses
                          流式接口。
                        </p>
                        <div className="line wrapRow">
                          <button
                            type="button"
                            className="selected"
                            onClick={onGptStartLogin}
                          >
                            <LogIn />
                            使用 ChatGPT 账号登录
                          </button>
                        </div>
                        {!connected && (
                          <small>
                            提示：建议先连接 Web# 扩展，这样可自动监听本机 1455
                            回调端口并绕过浏览器跨域限制。
                          </small>
                        )}
                      </div>
                    )}
                  </div>

                  <label>
                    GPT / Codex 模型
                    <input
                      list="gptModels"
                      value={model}
                      onChange={(e) => onModel(e.target.value)}
                      placeholder={GPT_DEFAULT_MODELS[0]}
                    />
                  </label>
                  <datalist id="gptModels">
                    {GPT_DEFAULT_MODELS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <div className="line wrapRow">
                    {GPT_DEFAULT_MODELS.slice(0, 5).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={
                          "ghostBtn" + (model === m ? " selected" : "")
                        }
                        onClick={() => onModel(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="sectionTitle">模型服务连接</div>
                  <label>
                    接口地址 · OpenAI 兼容
                    <input
                      placeholder="http://127.0.0.1:3425"
                      value={url}
                      disabled={loading}
                      onChange={(e) => onUrl(e.target.value)}
                    />
                  </label>
                  <label>
                    API 密钥 · 仅当前页面
                    <input
                      autoComplete="off"
                      type="password"
                      disabled={loading}
                      value={token}
                      onChange={(e) => onToken(e.target.value)}
                    />
                  </label>
                  <label>
                    模型名称
                    <input
                      list="upstream"
                      value={model}
                      onChange={(e) => onModel(e.target.value)}
                      placeholder="手动输入或获取模型"
                    />
                  </label>
                  <datalist id="upstream">
                    {models.map((m) => (
                      <option key={m.id} value={m.id} />
                    ))}
                  </datalist>
                  <div className="line">
                    <button
                      type="button"
                      className="selected"
                      disabled={loading || !url}
                      onClick={onDiscover}
                    >
                      <RefreshCw />
                      {loading ? "正在获取…" : "获取上游模型"}
                    </button>
                    {!!models.length && (
                      <select
                        aria-label="上游模型"
                        value={model}
                        onChange={(e) => onModel(e.target.value)}
                      >
                        {models.map((m) => (
                          <option key={m.id}>{m.id}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  {status && <small role="status">{status}</small>}

                  <label className="line toggleRow">
                    <input
                      type="checkbox"
                      checked={native}
                      onChange={(e) => onNative(e.target.checked)}
                    />
                    <span>本机 HTTP 优先通过已连接的 Web# 访问</span>
                  </label>
                </>
              )}

              <label>
                上下文窗口 · tokens
                <input
                  type="number"
                  min="1"
                  value={limit || ""}
                  onChange={(e) =>
                    onLimit(Math.max(0, Math.floor(+e.target.value)))
                  }
                />
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">推理与生成参数</div>

              <label>
                推理强度（Reasoning Effort）
                <div className="line segRow">
                  {(
                    [
                      ["default", "模型默认"],
                      ["low", "低"],
                      ["medium", "中"],
                      ["high", "高"],
                    ] as [ReasoningEffort, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.reasoningEffort === k}
                      onClick={() => onPrefs({ reasoningEffort: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              {prefs.authMode === "api" && (
                <label>
                  温度采样风格（Temperature）
                  <div className="line segRow">
                    {(
                      [
                        ["default", "默认"],
                        ["precise", "精准 0.2"],
                        ["balanced", "均衡 0.7"],
                        ["creative", "发散 1.0"],
                      ] as [TempPreset, string][]
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={prefs.tempPreset === k}
                        onClick={() => onPrefs({ tempPreset: k })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </label>
              )}

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.streamEnabled}
                  onChange={(e) => onPrefs({ streamEnabled: e.target.checked })}
                />
                <span>启用 SSE 流式输出</span>
              </label>

              <p>
                支持自定义 OpenAI 兼容服务或 ChatGPT OAuth
                账号直连。历史、附件与工具结果会发送至所选服务，切换前请新建对话。
              </p>
            </div>
          )}

          {tab === "权限" && (
            <div className="settingsSection">
              <div className="sectionTitle">执行审批策略</div>
              <label>
                默认权限模式
                <div className="line segRow">
                  {(["ask", "auto", "full"] as PermissionMode[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.permission === k}
                      onClick={() => onPrefs({ permission: k })}
                    >
                      {PERMISSION_INFO[k].label}
                    </button>
                  ))}
                </div>
                <small>{PERMISSION_INFO[prefs.permission].desc}</small>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={allow}
                  onChange={(e) => onAllow(e.target.checked)}
                />
                <span>允许模型申请本地工具（文件读写、搜索、Shell 终端）</span>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.guardDangerous}
                  onChange={(e) =>
                    onPrefs({ guardDangerous: e.target.checked })
                  }
                />
                <span>
                  高危命令二次确认（Ask / Auto 下强制拦截 rm -rf、强制删除、git
                  reset --hard 等）
                </span>
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">
                原生 Computer Use（单 HTML 常驻内存引擎）
              </div>
              <div className="storageCard">
                <div className="line wrapRow">
                  <Monitor className="actIcon" />
                  <b>桌面键鼠与视觉自动化</b>
                  <span
                    className={
                      "sandboxBadge" + (isUnsandboxed ? " ok" : " warn")
                    }
                  >
                    {isUnsandboxed
                      ? "无沙箱（已就绪）"
                      : "OS 沙箱（需切换无沙箱）"}
                  </span>
                  {cuRunning && (
                    <span className="sandboxBadge ok">常驻运行中</span>
                  )}
                </div>
                <label className="line toggleRow">
                  <input
                    type="checkbox"
                    checked={prefs.computerUseEnabled}
                    onChange={(e) =>
                      onPrefs({ computerUseEnabled: e.target.checked })
                    }
                  />
                  <span>
                    启用 Computer Use
                    工具（截屏、鼠标点击/拖拽、键盘输入、窗口聚焦与 UIA
                    控件树；首次启动在内存中编译一次，后续毫秒级复用）
                  </span>
                </label>
                {!isUnsandboxed && (
                  <small className="warnNote">
                    <AlertTriangle className="actIcon warn" /> 当前运行在 Web#
                    默认 OS 沙箱中，无法控制外部桌面窗口。请在 Web# 扩展管理中心
                    → 执行隔离 → 将此应用切换为「无沙箱」后使用。
                  </small>
                )}
                {connected && (
                  <div className="line wrapRow">
                    <button
                      type="button"
                      className="ghostBtn"
                      disabled={!isUnsandboxed}
                      onClick={onTestScreenshot}
                    >
                      <Camera />
                      截屏自测
                    </button>
                    {cuRunning && (
                      <button
                        type="button"
                        className="cuStopBtn"
                        onClick={onStopComputerUse}
                      >
                        <OctagonX />
                        立即急停引擎
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="sectionDivider" />
              <div className="sectionTitle">运行限制</div>

              <div className="twoCol">
                <label>
                  单轮最大工具步数
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={prefs.maxRounds}
                    onChange={(e) =>
                      onPrefs({
                        maxRounds: Math.max(
                          1,
                          Math.min(100, Math.floor(+e.target.value) || 1),
                        ),
                      })
                    }
                  />
                </label>
                <label>
                  单条命令超时（秒）
                  <input
                    type="number"
                    min="15"
                    max="600"
                    value={prefs.commandTimeoutSec}
                    onChange={(e) =>
                      onPrefs({
                        commandTimeoutSec: Math.max(
                          15,
                          Math.min(600, Math.floor(+e.target.value) || 120),
                        ),
                      })
                    }
                  />
                </label>
              </div>

              <div className="sectionDivider" />
              <div className="sectionTitle">本会话已放行的工具类别</div>
              {sessionAllowed.length ? (
                <div className="line wrapRow">
                  {sessionAllowed.map((name) => (
                    <span key={name} className="tagPill">
                      {name}
                    </span>
                  ))}
                  <button
                    type="button"
                    className="ghostBtn"
                    onClick={onClearSessionAllowed}
                  >
                    <RotateCcw />
                    清空本会话放行
                  </button>
                </div>
              ) : (
                <small>暂无本会话临时放行规则。</small>
              )}
            </div>
          )}

          {tab === "外观" && (
            <div className="settingsSection">
              <div className="sectionTitle">视觉与布局</div>
              <label>
                界面主题
                <div className="line segRow">
                  {(
                    [
                      ["dark", "深色 (Codex)"],
                      ["light", "浅色"],
                      ["system", "跟随系统"],
                    ] as [ThemeMode, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.theme === k}
                      onClick={() => onPrefs({ theme: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              <label>
                对话内容区宽度
                <div className="line segRow">
                  {(
                    [
                      ["compact", "紧凑"],
                      ["comfortable", "舒适"],
                      ["wide", "宽屏"],
                      ["full", "铺满"],
                    ] as [WidthMode, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.width === k}
                      onClick={() => onPrefs({ width: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              <label>
                正文字号
                <div className="line segRow">
                  {(
                    [
                      ["sm", "小"],
                      ["md", "标准"],
                      ["lg", "大"],
                    ] as [FontSizeMode, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.fontSize === k}
                      onClick={() => onPrefs({ fontSize: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">时间线折叠与输入习惯</div>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.autoFoldTurn}
                  onChange={(e) => onPrefs({ autoFoldTurn: e.target.checked })}
                />
                <span>
                  任务汇报完成后，自动将思考和工具调用收起进「Worked for Xs」
                </span>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.mergeReads}
                  onChange={(e) => onPrefs({ mergeReads: e.target.checked })}
                />
                <span>自动合并连续只读探查步骤（读取 / 浏览 / 搜索）</span>
              </label>

              <label>
                发送快捷键
                <div className="line segRow">
                  {(
                    [
                      ["enter", "Enter 发送 / Shift+Enter 换行"],
                      ["ctrl_enter", "Ctrl+Enter 发送 / Enter 换行"],
                    ] as [SendKeyMode, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.sendKey === k}
                      onClick={() => onPrefs({ sendKey: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>
            </div>
          )}

          {tab === "指令" && (
            <div className="settingsSection">
              <div className="sectionTitle">自定义系统指令</div>
              <label>
                附加到每次请求的系统提示词
                <textarea
                  rows={6}
                  value={instructions}
                  onChange={(e) => onInstructions(e.target.value)}
                  placeholder="例如：优先使用中文回复；修改代码后自动运行单元测试；遵守仓库代码风格。"
                />
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">上下文容量管理</div>

              <label>
                高占用提醒阈值
                <div className="line segRow">
                  {[
                    [75, "75%"],
                    [85, "85%"],
                    [90, "90%"],
                    [0, "关闭提醒"],
                  ].map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={prefs.compactThreshold === v}
                      onClick={() => onPrefs({ compactThreshold: Number(v) })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.autoCompact}
                  onChange={(e) => onPrefs({ autoCompact: e.target.checked })}
                />
                <span>
                  发送前若估算上下文超过阈值，自动先压缩历史再继续（需先配置模型）
                </span>
              </label>
            </div>
          )}

          {tab === "存储" && (
            <div className="settingsSection">
              <div className="sectionTitle">当前存储概览</div>
              <div className="storageCard">
                <div className="storageStats">
                  <div>
                    <span className="muted">保存位置</span>
                    <b className="storagePath">
                      {prefs.storageDir
                        ? prefs.storageDir
                        : "浏览器本地（IndexedDB）"}
                    </b>
                  </div>
                  <div className="storageNums">
                    <span>{threads.length} 段对话</span>
                    <span>{totalMessages} 条消息</span>
                    <span>约 {storageSize}</span>
                  </div>
                </div>
                {syncStatus && <small className="syncNote">{syncStatus}</small>}
              </div>

              <div className="sectionTitle">本机目录保存与迁移（Web#）</div>
              <p>
                指定一个本机文件夹后，Agent 会自动将全部对话同步保存到该目录下的{" "}
                <code>positron-agent-threads.json</code>
                （同时保留浏览器 IndexedDB 缓存兜底）。换浏览器、重装或升级{" "}
                <code>agent.html</code>{" "}
                时，只需指向同一目录即可无缝恢复全部历史。
              </p>

              <div className="line wrapRow">
                <button
                  type="button"
                  className="selected"
                  onClick={onMigrateToFolder}
                >
                  <FolderOpen />
                  {prefs.storageDir
                    ? "迁移到新本机目录…"
                    : "选择本机目录并迁移…"}
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onLoadFromFolder}
                >
                  <FolderSync />
                  从本机目录载入恢复…
                </button>
                {prefs.storageDir && (
                  <>
                    <button
                      type="button"
                      className="ghostBtn"
                      disabled={!canUseDisk}
                      onClick={onSyncNow}
                    >
                      <RefreshCw />
                      立即同步
                    </button>
                    <button
                      type="button"
                      className="ghostBtn"
                      onClick={onDisconnectFolder}
                    >
                      <Unlink />
                      切回仅浏览器存储
                    </button>
                  </>
                )}
              </div>
              {!canUseDisk && (
                <small>
                  提示：直接读写本机目录需先连接 Web#；未连接时可使用下方 JSON
                  离线备份迁移。
                </small>
              )}

              <div className="sectionDivider" />
              <div className="sectionTitle">离线全量备份与维护</div>
              <div className="line wrapRow">
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onExportJson}
                >
                  <Download />
                  导出全部对话 (.json)
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onImportJson}
                >
                  <Upload />
                  导入备份并合并 (.json)
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onPruneEmpty}
                >
                  <Trash2 />
                  清理空白对话
                </button>
              </div>
            </div>
          )}

          {tab === "命令" && (
            <div className="settingsSection">
              <div className="sectionTitle">斜杠命令</div>
              <div className="cmdHelpList">
                {commands.map(([k, d]) => (
                  <div className="line cmdHelpRow" key={k}>
                    <span className="cmdGlyph">{cmdIcon(k)}</span>
                    <b>/{k}</b>
                    <span className="muted">{d}</span>
                  </div>
                ))}
              </div>
              <div className="sectionDivider" />
              <div className="sectionTitle">常用快捷键</div>
              <div className="shortcutGrid">
                <div>
                  <kbd>/</kbd>
                  <span>打开斜杠命令菜单</span>
                </div>
                <div>
                  <kbd>@</kbd>
                  <span>引用工作区文件</span>
                </div>
                <div>
                  <kbd>Enter</kbd>
                  <span>发送（运行中按 Enter 加入待发队列）</span>
                </div>
                <div>
                  <kbd>Shift + Enter</kbd>
                  <span>输入框换行</span>
                </div>
                <div>
                  <kbd>Ctrl + Enter</kbd>
                  <span>审批卡片快速「允许本次」</span>
                </div>
                <div>
                  <kbd>Esc</kbd>
                  <span>关闭菜单 / 拒绝当前审批</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="settingsFoot">
        <span className="muted">
          {prefs.authMode === "gpt"
            ? "OAuth Token 保存在本地浏览器，API 请求经 Web# 通道直连 OpenAI"
            : "API 密钥仅保留在当前页面内存，不写入磁盘"}
        </span>
        <button
          type="button"
          className="primary"
          disabled={loading || !limit}
          onClick={onDone}
        >
          完成
        </button>
      </div>
    </Dialog>
  );
}
