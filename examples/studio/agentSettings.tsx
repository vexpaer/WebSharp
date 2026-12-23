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
  getPermissionInfo,
} from "./agentTypes";
import { estimateStorageBytes, formatBytes } from "./agentStorage";
import { GPT_DEFAULT_MODELS, type GptAuthSession } from "./agentGptAuth";
import { type CuSnapshotMeta } from "./agentComputerUse";
import { CuScreenshotPreview } from "./agentComponents";
import { useLang, type LangPref } from "./i18n";

export type SettingsTab = "模型" | "权限" | "外观" | "指令" | "存储" | "命令";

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
  gptClientId,
  onGptClientId,
  gptLoginPending,
  gptLoginUrl,
  gptCallbackInput,
  onGptCallbackInput,
  onGptStartLogin,
  onGptCompleteManual,
  onGptCancelLogin,
  onGptLogout,
  cuRunning,
  cuSnapshot,
  cuChecking,
  onStopComputerUse,
  onTestScreenshot,
  busy,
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
  gptClientId: string;
  onGptClientId: (v: string) => void;
  gptLoginPending: boolean;
  gptLoginUrl: string;
  gptCallbackInput: string;
  onGptCallbackInput: (v: string) => void;
  onGptStartLogin: () => void;
  onGptCompleteManual: () => void;
  onGptCancelLogin: () => void;
  onGptLogout: () => void;
  cuRunning: boolean;
  cuSnapshot?: CuSnapshotMeta | null;
  cuChecking?: boolean;
  onStopComputerUse: () => void;
  onTestScreenshot: () => void;
  busy?: boolean;
}) {
  const { t, pref: langPref, setPref: setLangPref } = useLang();
  const totalMessages = threads.reduce((n, th) => n + th.messages.length, 0);
  const storageSize = formatBytes(estimateStorageBytes(threads));
  const canUseDisk = connected;
  const isUnsandboxed = sandboxMode === "unsandboxed";

  const navItems: { key: SettingsTab; label: string; Icon: typeof Cpu }[] = [
    { key: "模型", label: t("模型与连接", "Models & Connection"), Icon: Cpu },
    { key: "权限", label: t("权限与安全", "Permissions & Safety"), Icon: Shield },
    { key: "外观", label: t("外观与折叠", "Appearance & Folding"), Icon: Palette },
    { key: "指令", label: t("指令与上下文", "Instructions & Context"), Icon: FileCode2 },
    { key: "存储", label: t("存储与迁移", "Storage & Migration"), Icon: HardDrive },
    { key: "命令", label: t("命令与快捷键", "Commands & Shortcuts"), Icon: Terminal },
  ];

  return (
    <Dialog
      title={t("Web# Agent 设置", "Web# Agent Settings")}
      close={onClose}
      className="agentSettingsDialog"
    >
      <div className="settingsShell">
        <nav
          className="settingsNav"
          aria-label={t("设置分类", "Settings sections")}
        >
          {navItems.map(({ key, label, Icon }) => (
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
          {busy && (
            <div className="settingsBusyHint">
              {t(
                "Agent 正在后台运行，你修改的权限、推理强度、外观和模型参数会在下一步立即生效。",
                "Agent is running in the background; changes to permissions, reasoning effort, appearance, and model settings apply immediately on the next step.",
              )}
            </div>
          )}

          {tab === "模型" && (
            <div className="settingsSection">
              <div className="sectionTitle">{t("接入方式", "Provider Mode")}</div>
              <div className="line segRow">
                {(
                  [
                    ["api", t("自定义 API（OpenAI 兼容）", "Custom API (OpenAI-Compatible)")],
                    ["gpt", t("ChatGPT / GPT 账号登录", "ChatGPT / GPT Account Login")],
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
                            <span className="settingItemTitle">
                              {gptAuth.email ||
                                gptAuth.name ||
                                t("ChatGPT 账号已登录", "Signed in to ChatGPT")}
                            </span>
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
                          {t("退出登录", "Sign Out")}
                        </button>
                      </div>
                    ) : gptLoginPending ? (
                      <div className="gptPendingBox">
                        <div className="line wrapRow">
                          <span className="settingItemTitle">
                            {t(
                              "正在等待 OpenAI OAuth 授权完成…",
                              "Waiting for OpenAI OAuth sign-in…",
                            )}
                          </span>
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
                              {t("重新打开登录页", "Reopen Login Page")}
                            </button>
                          )}
                        </div>
                        <small>
                          {connected
                            ? t(
                                "Web# 会尝试监听 http://localhost:1455/auth/callback。若沙箱限制监听或端口被占用，请在登录后粘贴浏览器跳转的回调链接。",
                                "Web# listens on http://localhost:1455/auth/callback. If blocked or busy, paste the redirected callback URL below.",
                              )
                            : t(
                                "未连接 Web# 时请将登录完成后的浏览器回调链接（http://localhost:1455/auth/callback?code=...）粘贴到下方：",
                                "Without Web# connected, paste the redirected callback URL (http://localhost:1455/auth/callback?code=...) below:",
                              )}
                        </small>
                        <input
                          placeholder={t(
                            "粘贴回调链接或授权码 code…",
                            "Paste callback URL or authorization code…",
                          )}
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
                            {t("完成登录", "Complete Sign-In")}
                          </button>
                          <button
                            type="button"
                            className="ghostBtn"
                            onClick={onGptCancelLogin}
                          >
                            {t("取消", "Cancel")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="gptSignInBox">
                        <p>
                          {t(
                            "使用 OpenAI OAuth 2.0 PKCE 登录（无需 API Key）。开源版本不内置第一方 Client ID，请填写你自己的 OAuth Client ID 后发起登录；或切换至「自定义 API」填写 OpenAI 兼容 API Key。",
                            "Sign in via OpenAI OAuth 2.0 PKCE without an API key. Open-source builds do not bundle a first-party Client ID—enter your own OAuth Client ID below, or switch to Custom API to use an API key.",
                          )}
                        </p>
                        <label>
                          {t("OAuth Client ID（本地保存）", "OAuth Client ID (stored locally)")}
                          <input
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="app_..."
                            value={gptClientId}
                            onChange={(e) => onGptClientId(e.target.value)}
                          />
                        </label>
                        <div className="line wrapRow">
                          <button
                            type="button"
                            className="selected"
                            disabled={!gptClientId.trim()}
                            onClick={onGptStartLogin}
                          >
                            <LogIn />
                            {t("使用 ChatGPT 账号登录", "Sign in with ChatGPT")}
                          </button>
                        </div>
                        {!connected && (
                          <small>
                            {t(
                              "提示：建议先连接 Web# 扩展，这样可自动监听本机 1455 回调端口并绕过浏览器跨域限制。",
                              "Tip: connect Web# first to listen on localhost:1455 automatically and avoid browser CORS limits.",
                            )}
                          </small>
                        )}
                      </div>
                    )}
                  </div>

                  <label>
                    {t("ChatGPT 模型", "ChatGPT Model")}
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
                  <div className="sectionTitle">
                    {t("模型服务连接", "API Endpoint")}
                  </div>
                  <label>
                    {t(
                      "接口地址 · OpenAI 兼容",
                      "Base URL · OpenAI-Compatible",
                    )}
                    <input
                      placeholder="http://127.0.0.1:3425"
                      value={url}
                      disabled={loading}
                      onChange={(e) => onUrl(e.target.value)}
                    />
                  </label>
                  <label>
                    {t(
                      "API 密钥 · 仅当前页面",
                      "API Key · Memory Only (Current Tab)",
                    )}
                    <input
                      autoComplete="off"
                      type="password"
                      disabled={loading}
                      value={token}
                      onChange={(e) => onToken(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("模型名称", "Model ID")}
                    <input
                      list="upstream"
                      value={model}
                      onChange={(e) => onModel(e.target.value)}
                      placeholder={t(
                        "手动输入或获取模型",
                        "Enter model ID or fetch upstream",
                      )}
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
                      {loading
                        ? t("正在获取…", "Fetching…")
                        : t("获取上游模型", "Fetch Upstream Models")}
                    </button>
                    {!!models.length && (
                      <select
                        aria-label={t("上游模型", "Upstream models")}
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
                    <span>
                      {t(
                        "本机 HTTP 优先通过已连接的 Web# 访问",
                        "Route local HTTP endpoints through connected Web# runtime",
                      )}
                    </span>
                  </label>
                </>
              )}

              <label>
                {t("上下文窗口 · tokens", "Context Window · tokens")}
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
              <div className="sectionTitle">
                {t("推理与生成参数", "Reasoning & Generation")}
              </div>

              <label>
                {t("推理强度（Reasoning Effort）", "Reasoning Effort")}
                <div className="line segRow">
                  {(
                    [
                      ["default", t("模型默认", "Default")],
                      ["low", t("低", "Low")],
                      ["medium", t("中", "Medium")],
                      ["high", t("高", "High")],
                      ["xhigh", t("极高", "Extra High")],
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
                  {t("温度采样风格（Temperature）", "Temperature Preset")}
                  <div className="line segRow">
                    {(
                      [
                        ["default", t("默认", "Default")],
                        ["precise", t("精准 0.2", "Precise 0.2")],
                        ["balanced", t("均衡 0.7", "Balanced 0.7")],
                        ["creative", t("发散 1.0", "Creative 1.0")],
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
                <span>{t("启用 SSE 流式输出", "Enable SSE streaming")}</span>
              </label>

              <p>
                {t(
                  "支持自定义 OpenAI 兼容服务或 ChatGPT OAuth 账号直连。历史、附件与工具结果会发送至所选服务，切换前请新建对话。",
                  "Supports custom OpenAI-compatible APIs or direct ChatGPT OAuth sign-in. Conversation history, files, and tool outputs are sent to the active provider.",
                )}
              </p>
            </div>
          )}

          {tab === "权限" && (
            <div className="settingsSection">
              <div className="sectionTitle">
                {t("执行审批策略", "Tool Approval Policy")}
              </div>
              <label>
                {t("默认权限模式", "Default Permission Mode")}
                <div className="line segRow">
                  {(["ask", "auto", "full"] as PermissionMode[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.permission === k}
                      onClick={() => onPrefs({ permission: k })}
                    >
                      {getPermissionInfo(k).label}
                    </button>
                  ))}
                </div>
                <small>{getPermissionInfo(prefs.permission).desc}</small>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={allow}
                  onChange={(e) => onAllow(e.target.checked)}
                />
                <span>
                  {t(
                    "允许模型申请本地工具（文件读写、搜索、Shell 终端）",
                    "Allow model to invoke local workspace tools (files, search, shell)",
                  )}
                </span>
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
                  {t(
                    "高危命令二次确认（Ask / Auto 下强制拦截 rm -rf、强制删除、git reset --hard 等）",
                    "Guard dangerous commands (require confirmation for rm -rf, git reset --hard, etc. in Ask/Auto)",
                  )}
                </span>
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">
                {t(
                  "桌面接管 Computer Use（纯原生常驻引擎）",
                  "Computer Use (Resident Native Desktop Engine)",
                )}
              </div>
              <div className="storageCard">
                <div className="line wrapRow">
                  <Monitor className="actIcon" />
                  <span className="settingItemTitle">
                    {t("桌面接管与视觉自动化", "Desktop Vision & Input Automation")}
                  </span>
                  <span
                    className={
                      "sandboxBadge" + (isUnsandboxed ? " ok" : " warn")
                    }
                  >
                    {isUnsandboxed
                      ? t("无沙箱（已就绪）", "Unsandboxed (Ready)")
                      : t("OS 沙箱（需切换无沙箱）", "OS Sandbox (Switch to Unsandboxed)")}
                  </span>
                  {cuRunning && (
                    <span className="sandboxBadge ok">
                      {t("常驻运行中", "Running")}
                    </span>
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
                    {t(
                      "启用统一 computer 桌面控制工具（对话中输入 /cu 开启或关闭，输入 /cu <任务> 立即接管桌面，/cu off 急停；支持全屏蓝紫呼吸光边框、自定义指针、按 Esc 秒停、批量动作、智能静帧截屏、局部放大与剪贴板加速）",
                      "Enable unified computer control tool (use /cu to toggle, /cu <task> to run immediately, /cu off to stop; includes full-screen glow overlay, custom pointer, Esc instant abort, batched actions, adaptive settle capture, region zoom & fast clipboard input)",
                    )}
                  </span>
                </label>
                {!isUnsandboxed && (
                  <small className="warnNote">
                    <AlertTriangle className="actIcon warn" />{" "}
                    {t(
                      "当前运行在 Web# 默认 OS 沙箱中，无法控制外部桌面窗口。请在 Web# 扩展管理中心 → 执行隔离 → 将此应用切换为「无沙箱」后使用。",
                      'Currently running in Web# OS Sandbox. Switch this app to "Unsandboxed" in the Web# Extension Dashboard to enable desktop control.',
                    )}
                  </small>
                )}
                {connected && (
                  <div className="line wrapRow">
                    <button
                      type="button"
                      className="ghostBtn"
                      disabled={!isUnsandboxed || cuChecking}
                      onClick={onTestScreenshot}
                    >
                      <Camera />
                      {cuChecking
                        ? t("正在捕获桌面…", "Capturing desktop…")
                        : t("验证桌面画面", "Verify Desktop")}
                    </button>
                    {cuRunning && (
                      <button
                        type="button"
                        className="cuStopBtn"
                        onClick={onStopComputerUse}
                      >
                        <OctagonX />
                        {t("立即急停引擎", "Emergency Stop")}
                      </button>
                    )}
                  </div>
                )}
                {cuSnapshot && (
                  <div className="cuSettingsPreview">
                    <CuScreenshotPreview
                      src={cuSnapshot.dataUrl}
                      marker={cuSnapshot.marker}
                      compact
                    />
                    <small className="muted">
                      {cuSnapshot.width}×{cuSnapshot.height}
                      {cuSnapshot.activeWindow
                        ? ` · ${cuSnapshot.activeWindow}`
                        : ""}
                    </small>
                  </div>
                )}
              </div>

              <div className="sectionDivider" />
              <div className="sectionTitle">{t("运行控制", "Execution")}</div>

              <div className="twoCol">
                <label>
                  {t("单条命令超时（秒）", "Command Timeout (seconds)")}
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
                <div className="unlimitedNote">
                  <span>{t("单轮工具步数", "Steps per turn")}</span>
                  <small className="muted">
                    {t(
                      "不限制最大步骤，任务将连续执行直至完成，可随时点击停止按钮中断。",
                      "Unlimited — runs until complete. Click Stop anytime to interrupt.",
                    )}
                  </small>
                </div>
              </div>

              <div className="sectionDivider" />
              <div className="sectionTitle">
                {t("本会话已放行的工具类别", "Session-Allowed Tool Categories")}
              </div>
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
                    {t("清空本会话放行", "Clear Session Approvals")}
                  </button>
                </div>
              ) : (
                <small>
                  {t("暂无本会话临时放行规则。", "No session-level approvals yet.")}
                </small>
              )}
            </div>
          )}

          {tab === "外观" && (
            <div className="settingsSection">
              <div className="sectionTitle">
                {t("视觉与语言", "Appearance & Language")}
              </div>

              <label>
                {t("界面语言", "Interface Language")}
                <div className="line segRow">
                  {(
                    [
                      ["auto", t("跟随系统", "System Auto")],
                      ["zh", "简体中文"],
                      ["en", "English"],
                    ] as [LangPref, string][]
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={langPref === k}
                      onClick={() => setLangPref(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </label>

              <label>
                {t("界面主题", "Theme")}
                <div className="line segRow">
                  {(
                    [
                      ["dark", t("深色", "Dark")],
                      ["light", t("浅色", "Light")],
                      ["system", t("跟随系统", "System")],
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
                {t("对话内容区宽度", "Conversation Width")}
                <div className="line segRow">
                  {(
                    [
                      ["compact", t("紧凑", "Compact")],
                      ["comfortable", t("舒适", "Comfortable")],
                      ["wide", t("宽屏", "Wide")],
                      ["full", t("铺满", "Full")],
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
                {t("正文字号", "Font Size")}
                <div className="line segRow">
                  {(
                    [
                      ["sm", t("小", "Small")],
                      ["md", t("标准", "Medium")],
                      ["lg", t("大", "Large")],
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
              <div className="sectionTitle">
                {t("时间线折叠与输入习惯", "Timeline Folding & Input")}
              </div>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.autoFoldTurn}
                  onChange={(e) => onPrefs({ autoFoldTurn: e.target.checked })}
                />
                <span>
                  {t(
                    "任务汇报完成后，自动将工作过程与中间汇报收起进「Worked for Xs」",
                    'Auto-fold work process and intermediate updates into "Worked for Xs" when done',
                  )}
                </span>
              </label>

              <label className="line toggleRow">
                <input
                  type="checkbox"
                  checked={prefs.mergeReads}
                  onChange={(e) => onPrefs({ mergeReads: e.target.checked })}
                />
                <span>
                  {t(
                    "自动合并连续只读探查步骤（读取 / 浏览 / 搜索）",
                    "Group consecutive read-only exploration steps (read / list / search)",
                  )}
                </span>
              </label>

              <label>
                {t("发送快捷键", "Send Shortcut")}
                <div className="line segRow">
                  {(
                    [
                      [
                        "enter",
                        t(
                          "Enter 发送 / Shift+Enter 换行",
                          "Enter to send / Shift+Enter newline",
                        ),
                      ],
                      [
                        "ctrl_enter",
                        t(
                          "Ctrl+Enter 发送 / Enter 换行",
                          "Ctrl+Enter to send / Enter newline",
                        ),
                      ],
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
              <div className="sectionTitle">
                {t("自定义系统指令", "Custom System Instructions")}
              </div>
              <label>
                {t(
                  "附加到每次请求的系统提示词",
                  "Appended to the system prompt on every turn",
                )}
                <textarea
                  rows={6}
                  value={instructions}
                  onChange={(e) => onInstructions(e.target.value)}
                  placeholder={t(
                    "例如：优先使用中文回复；修改代码后自动运行单元测试；遵守仓库代码风格。",
                    "e.g. Prefer concise answers; run unit tests after edits; follow repo style.",
                  )}
                />
              </label>

              <div className="sectionDivider" />
              <div className="sectionTitle">
                {t("上下文容量管理", "Context Window Management")}
              </div>

              <label>
                {t("高占用提醒阈值", "High Usage Warning Threshold")}
                <div className="line segRow">
                  {[
                    [75, "75%"],
                    [85, "85%"],
                    [90, "90%"],
                    [0, t("关闭提醒", "Off")],
                  ].map(([v, label]) => (
                    <button
                      key={String(v)}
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
                  {t(
                    "发送前若估算上下文超过阈值，自动先压缩历史再继续（需先配置模型）",
                    "Auto-compact history before sending when context exceeds threshold",
                  )}
                </span>
              </label>
            </div>
          )}

          {tab === "存储" && (
            <div className="settingsSection">
              <div className="sectionTitle">
                {t("当前存储概览", "Storage Overview")}
              </div>
              <div className="storageCard">
                <div className="storageStats">
                  <div>
                    <span className="muted">{t("保存位置", "Location")}</span>
                    <span className="storagePath">
                      {prefs.storageDir
                        ? prefs.storageDir
                        : t("浏览器本地（IndexedDB）", "Browser Local (IndexedDB)")}
                    </span>
                  </div>
                  <div className="storageNums">
                    <span>
                      {t(`${threads.length} 段对话`, `${threads.length} threads`)}
                    </span>
                    <span>
                      {t(`${totalMessages} 条消息`, `${totalMessages} messages`)}
                    </span>
                    <span>{t(`约 ${storageSize}`, `~${storageSize}`)}</span>
                  </div>
                </div>
                {syncStatus && <small className="syncNote">{syncStatus}</small>}
              </div>

              <div className="sectionTitle">
                {t(
                  "本机目录保存与迁移（Web#）",
                  "Local Folder Sync & Migration (Web#)",
                )}
              </div>
              <p>
                {t(
                  "指定一个本机文件夹后，Agent 会自动将全部对话同步保存到该目录下的 websharp-agent-threads.json（同时保留浏览器 IndexedDB 缓存兜底）。换浏览器、重装或升级 agent.html 时，只需指向同一目录即可无缝恢复全部历史。",
                  "Choose a local folder to auto-sync all threads to websharp-agent-threads.json (with IndexedDB fallback). Point to the same folder after switching browsers or upgrading agent.html to restore everything.",
                )}
              </p>

              <div className="line wrapRow">
                <button
                  type="button"
                  className="selected"
                  onClick={onMigrateToFolder}
                >
                  <FolderOpen />
                  {prefs.storageDir
                    ? t("迁移到新本机目录…", "Migrate to Another Folder…")
                    : t("选择本机目录并迁移…", "Choose Local Folder & Migrate…")}
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onLoadFromFolder}
                >
                  <FolderSync />
                  {t("从本机目录载入恢复…", "Load from Local Folder…")}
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
                      {t("立即同步", "Sync Now")}
                    </button>
                    <button
                      type="button"
                      className="ghostBtn"
                      onClick={onDisconnectFolder}
                    >
                      <Unlink />
                      {t("切回仅浏览器存储", "Use Browser Storage Only")}
                    </button>
                  </>
                )}
              </div>
              {!canUseDisk && (
                <small>
                  {t(
                    "提示：直接读写本机目录需先连接 Web#；未连接时可使用下方 JSON 离线备份迁移。",
                    "Tip: connect Web# for direct folder sync, or use offline JSON export/import below.",
                  )}
                </small>
              )}

              <div className="sectionDivider" />
              <div className="sectionTitle">
                {t("离线全量备份与维护", "Offline Backup & Maintenance")}
              </div>
              <div className="line wrapRow">
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onExportJson}
                >
                  <Download />
                  {t("导出全部对话 (.json)", "Export All Threads (.json)")}
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onImportJson}
                >
                  <Upload />
                  {t("导入备份并合并 (.json)", "Import & Merge Backup (.json)")}
                </button>
                <button
                  type="button"
                  className="ghostBtn"
                  onClick={onPruneEmpty}
                >
                  <Trash2 />
                  {t("清理空白对话", "Prune Empty Threads")}
                </button>
              </div>
            </div>
          )}

          {tab === "命令" && (
            <div className="settingsSection">
              <div className="sectionTitle">{t("斜杠命令", "Slash Commands")}</div>
              <div className="cmdHelpList">
                {commands.map(([k, d]) => (
                  <div className="line cmdHelpRow" key={k}>
                    <span className="cmdGlyph">{cmdIcon(k)}</span>
                    <span className="cmdHelpKey">/{k}</span>
                    <span className="muted">{d}</span>
                  </div>
                ))}
              </div>
              <div className="sectionDivider" />
              <div className="sectionTitle">
                {t("常用快捷键", "Keyboard Shortcuts")}
              </div>
              <div className="shortcutGrid">
                <div>
                  <kbd>/</kbd>
                  <span>{t("打开斜杠命令菜单", "Open slash command menu")}</span>
                </div>
                <div>
                  <kbd>@</kbd>
                  <span>{t("引用工作区文件", "Mention workspace file")}</span>
                </div>
                <div>
                  <kbd>Enter</kbd>
                  <span>
                    {t(
                      "发送（运行中按 Enter 加入待发队列）",
                      "Send (queues next prompt while running)",
                    )}
                  </span>
                </div>
                <div>
                  <kbd>Shift + Enter</kbd>
                  <span>{t("输入框换行", "Insert newline")}</span>
                </div>
                <div>
                  <kbd>Ctrl + Enter</kbd>
                  <span>
                    {t(
                      "审批卡片快速「允许本次」",
                      'Quickly "Allow Once" on approval card',
                    )}
                  </span>
                </div>
                <div>
                  <kbd>Esc</kbd>
                  <span>
                    {t("关闭菜单 / 拒绝当前审批", "Close menu / deny approval")}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="settingsFoot">
        <span className="muted">
          {prefs.authMode === "gpt"
            ? t(
                "OAuth Token 保存在本地浏览器，API 请求经 Web# 通道直连 OpenAI",
                "OAuth tokens stay in your browser; API requests route via Web# directly to OpenAI",
              )
            : t(
                "API 密钥仅保留在当前页面内存，不写入磁盘",
                "API keys stay in page memory only and are never written to disk",
              )}
        </span>
        <button
          type="button"
          className="primary"
          disabled={loading || !limit}
          onClick={onDone}
        >
          {t("完成", "Done")}
        </button>
      </div>
    </Dialog>
  );
}
