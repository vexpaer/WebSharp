/**
 * ChatGPT / OpenAI Account OAuth 2.0 PKCE Login + Codex Responses SSE client.
 *
 * Uses Web# native `rt.network.fetch` (bypassing browser CORS cleanly) and
 * optionally launches a 1-shot loopback callback listener on
 * `http://localhost:1455/auth/callback` via `rt.proc.start`, with a manual
 * callback-URL paste fallback that works in every environment.
 */
import type { Proc, Session } from "@websharp/sdk";
import type { Msg, ReasoningEffort, Tool } from "./agentTypes";
import { L } from "./i18n";

export const OPENAI_OAUTH_AUTHORIZE_URL =
  "https://auth.openai.com/oauth/authorize";
export const OPENAI_OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OPENAI_OAUTH_REDIRECT_URI = "http://localhost:1455/auth/callback";
export const CODEX_RESPONSES_URL =
  "https://chatgpt.com/backend-api/codex/responses";

export const GPT_DEFAULT_MODELS = [
  "gpt-5.3-codex",
  "gpt-5.2-codex",
  "gpt-5.1-codex",
  "gpt-5.1-codex-mini",
  "gpt-5",
  "o4-mini",
  "o3",
] as const;

const STORAGE_KEY = "websharp.agent.gptAuth.v1";
const OAUTH_CONFIG_KEY = "websharp.agent.gptOAuthConfig.v1";
const CALLBACK_PREFIX = "__WEBSHARP_OAUTH__:";

export interface GptOAuthConfig {
  clientId: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  redirectUri?: string;
  responsesUrl?: string;
}

export function loadGptOAuthConfig(): GptOAuthConfig {
  try {
    const raw = localStorage.getItem(OAUTH_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return {
          clientId:
            typeof parsed.clientId === "string" ? parsed.clientId.trim() : "",
          authorizeUrl:
            typeof parsed.authorizeUrl === "string"
              ? parsed.authorizeUrl.trim() || undefined
              : undefined,
          tokenUrl:
            typeof parsed.tokenUrl === "string"
              ? parsed.tokenUrl.trim() || undefined
              : undefined,
          redirectUri:
            typeof parsed.redirectUri === "string"
              ? parsed.redirectUri.trim() || undefined
              : undefined,
          responsesUrl:
            typeof parsed.responsesUrl === "string"
              ? parsed.responsesUrl.trim() || undefined
              : undefined,
        };
      }
    }
  } catch {
    /* ignore */
  }
  return { clientId: "" };
}

export function saveGptOAuthConfig(config: GptOAuthConfig) {
  try {
    const cleaned: GptOAuthConfig = {
      clientId: (config.clientId || "").trim(),
      ...(config.authorizeUrl?.trim()
        ? { authorizeUrl: config.authorizeUrl.trim() }
        : {}),
      ...(config.tokenUrl?.trim() ? { tokenUrl: config.tokenUrl.trim() } : {}),
      ...(config.redirectUri?.trim()
        ? { redirectUri: config.redirectUri.trim() }
        : {}),
      ...(config.responsesUrl?.trim()
        ? { responsesUrl: config.responsesUrl.trim() }
        : {}),
    };
    localStorage.setItem(OAUTH_CONFIG_KEY, JSON.stringify(cleaned));
  } catch {
    /* ignore */
  }
}

function resolveClientId(explicit?: string): string {
  const cid = (explicit ?? loadGptOAuthConfig().clientId ?? "").trim();
  if (!cid) {
    throw Error(
      L(
        "请先在下方填写你的 OAuth Client ID（开源版本不内置第三方客户端 ID），或切换为「自定义 API」使用 API Key",
        "Enter your OAuth Client ID first (open-source builds do not bundle a third-party client ID), or switch to Custom API with an API key",
      ),
    );
  }
  return cid;
}

export interface GptAuthSession {
  accessToken: string;
  refreshToken: string;
  idToken?: string;
  clientId?: string;
  expiresAt: number; // epoch ms
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
}

export interface PkceState {
  verifier: string;
  challenge: string;
  state: string;
  clientId: string;
  authorizeUrl: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeJwtPayload(jwt?: string): Record<string, any> | null {
  if (!jwt) return null;
  const parts = jwt.split(".");
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export function extractGptProfile(
  accessToken: string,
  idToken?: string,
): {
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
} {
  const idClaims = decodeJwtPayload(idToken) ?? {};
  const accClaims = decodeJwtPayload(accessToken) ?? {};
  const authClaim =
    idClaims["https://api.openai.com/auth"] ??
    accClaims["https://api.openai.com/auth"] ??
    {};
  const profileClaim =
    idClaims["https://api.openai.com/profile"] ??
    accClaims["https://api.openai.com/profile"] ??
    {};
  return {
    email: idClaims.email || profileClaim.email || accClaims.email || undefined,
    name: idClaims.name || profileClaim.name || undefined,
    accountId: authClaim.chatgpt_account_id || undefined,
    planType: authClaim.chatgpt_plan_type || undefined,
  };
}

export async function createPkceFlow(
  clientId?: string,
  configOverride?: Partial<GptOAuthConfig>,
): Promise<PkceState> {
  const cfg = { ...loadGptOAuthConfig(), ...configOverride };
  const resolvedClientId = resolveClientId(clientId ?? cfg.clientId);
  const authorizeEndpoint = cfg.authorizeUrl || OPENAI_OAUTH_AUTHORIZE_URL;
  const redirectUri = cfg.redirectUri || OPENAI_OAUTH_REDIRECT_URI;
  const vBytes = new Uint8Array(32);
  const sBytes = new Uint8Array(16);
  crypto.getRandomValues(vBytes);
  crypto.getRandomValues(sBytes);
  const verifier = base64UrlEncode(vBytes);
  const state = base64UrlEncode(sBytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = base64UrlEncode(new Uint8Array(digest));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: resolvedClientId,
    redirect_uri: redirectUri,
    scope: "openid profile email offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    originator: "websharp",
    state,
  });
  return {
    verifier,
    challenge,
    state,
    clientId: resolvedClientId,
    authorizeUrl: `${authorizeEndpoint}?${params.toString()}`,
  };
}

/** Parses an authorization code + optional state from a pasted redirect URL or raw code. */
export function parseOAuthCallbackInput(
  raw: string,
  expectedState?: string,
): { code: string; state?: string } {
  const trimmed = raw.trim();
  if (!trimmed)
    throw Error(L("请粘贴回调链接或授权码", "Paste the callback URL or code"));
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const err = u.searchParams.get("error");
    if (err) {
      throw Error(
        L("OpenAI 授权被拒绝: ", "OpenAI authorization denied: ") +
          (u.searchParams.get("error_description") || err),
      );
    }
    const code = u.searchParams.get("code")?.trim();
    const state = u.searchParams.get("state")?.trim() || undefined;
    if (!code)
      throw Error(
        L("回调链接中缺少 code 参数", "Missing code parameter in callback URL"),
      );
    if (expectedState && state && state !== expectedState) {
      throw Error(
        L(
          "OAuth state 校验不匹配，请重新发起登录",
          "OAuth state mismatch; please restart login",
        ),
      );
    }
    return { code, state };
  }
  return { code: trimmed };
}

export function loadGptAuth(): GptAuthSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.accessToken === "string" &&
      typeof parsed.refreshToken === "string"
    ) {
      return parsed as GptAuthSession;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function saveGptAuth(session: GptAuthSession | null) {
  try {
    if (!session) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    /* ignore */
  }
}

async function postTokenForm(
  form: URLSearchParams,
  rt?: Session,
  signal?: AbortSignal,
  tokenUrl?: string,
): Promise<any> {
  const endpoint = tokenUrl || loadGptOAuthConfig().tokenUrl || OPENAI_OAUTH_TOKEN_URL;
  const body = form.toString();
  const res = rt
    ? await rt.network.fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal,
      })
    : await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal,
        credentials: "omit",
      });
  const text = await res.text();
  let data: any = {};
  try {
    data = JSON.parse(text);
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    throw Error(
      data?.error_description ||
        data?.error ||
        L(
          `OpenAI Token 换取失败（HTTP ${res.status}）`,
          `OpenAI token exchange failed (HTTP ${res.status})`,
        ),
    );
  }
  return data;
}

export async function exchangeGptOAuthCode(
  code: string,
  verifier: string,
  rt?: Session,
  signal?: AbortSignal,
  clientId?: string,
): Promise<GptAuthSession> {
  const cfg = loadGptOAuthConfig();
  const resolvedClientId = resolveClientId(clientId ?? cfg.clientId);
  const redirectUri = cfg.redirectUri || OPENAI_OAUTH_REDIRECT_URI;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: resolvedClientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  const data = await postTokenForm(form, rt, signal, cfg.tokenUrl);
  const accessToken = String(data.access_token || "");
  const refreshToken = String(data.refresh_token || "");
  const idToken = data.id_token ? String(data.id_token) : undefined;
  if (!accessToken)
    throw Error(
      L("OpenAI 未返回 access_token", "OpenAI did not return access_token"),
    );
  const expiresIn = Number(data.expires_in || 3600);
  const profile = extractGptProfile(accessToken, idToken);
  const session: GptAuthSession = {
    accessToken,
    refreshToken,
    idToken,
    clientId: resolvedClientId,
    expiresAt: Date.now() + expiresIn * 1000,
    ...profile,
  };
  saveGptAuth(session);
  return session;
}

export async function ensureFreshGptAuth(
  current: GptAuthSession,
  rt?: Session,
  signal?: AbortSignal,
  clientId?: string,
): Promise<GptAuthSession> {
  if (current.expiresAt - Date.now() > 60_000 || !current.refreshToken) {
    return current;
  }
  const cfg = loadGptOAuthConfig();
  const resolvedClientId = resolveClientId(
    clientId ?? current.clientId ?? cfg.clientId,
  );
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: resolvedClientId,
    refresh_token: current.refreshToken,
  });
  const data = await postTokenForm(form, rt, signal, cfg.tokenUrl);
  const accessToken = String(data.access_token || current.accessToken);
  const refreshToken = String(data.refresh_token || current.refreshToken);
  const idToken = data.id_token ? String(data.id_token) : current.idToken;
  const expiresIn = Number(data.expires_in || 3600);
  const profile = extractGptProfile(accessToken, idToken);
  const updated: GptAuthSession = {
    ...current,
    accessToken,
    refreshToken,
    idToken,
    clientId: resolvedClientId,
    expiresAt: Date.now() + expiresIn * 1000,
    ...profile,
  };
  saveGptAuth(updated);
  return updated;
}

const WIN_CALLBACK_PS = String.raw`
$ErrorActionPreference='Stop'
try {
  $l = [System.Net.HttpListener]::new()
  $l.Prefixes.Add('http://localhost:1455/')
  $l.Start()
} catch {
  Write-Output '__WEBSHARP_OAUTH__:{"listening":false,"error":"listener_unavailable"}'
  return
}
Write-Output '__WEBSHARP_OAUTH__:{"listening":true}'
try {
  while ($true) {
    $ctx = $l.GetContext()
    $req = $ctx.Request
    if ($req.Url.AbsolutePath -eq '/auth/callback') {
      $code = $req.QueryString['code']
      $state = $req.QueryString['state']
      $err = $req.QueryString['error']
      $html = '<!doctype html><html><meta charset="utf-8"><title>Web# GPT Login</title><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;background:#0f1117;color:#eef2ff"><div style="text-align:center"><h2>Web# GPT 账号登录成功</h2><p>你可以关闭此标签页，返回 Web# Agent 继续对话。</p></div></body></html>'
      $buf = [System.Text.Encoding]::UTF8.GetBytes($html)
      $ctx.Response.ContentType = 'text/html; charset=utf-8'
      $ctx.Response.ContentLength64 = $buf.Length
      $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
      $ctx.Response.Close()
      $obj = @{ code = $code; state = $state; error = $err } | ConvertTo-Json -Compress
      Write-Output ('__WEBSHARP_OAUTH__:' + $obj)
      break
    } else {
      $ctx.Response.StatusCode = 404
      $ctx.Response.Close()
    }
  }
} finally {
  $l.Stop()
}
`;

const UNIX_CALLBACK_PY = String.raw`
import http.server, json, sys, urllib.parse

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path != '/auth/callback':
            self.send_response(404); self.end_headers(); return
        q = urllib.parse.parse_qs(u.query)
        html = '<!doctype html><html><meta charset="utf-8"><title>Web# GPT Login</title><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;background:#0f1117;color:#eef2ff"><div style="text-align:center"><h2>Web# GPT 账号登录成功</h2><p>你可以关闭此标签页，返回 Web# Agent 继续对话。</p></div></body></html>'.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(html)))
        self.end_headers()
        self.wfile.write(html)
        payload = {"code": (q.get("code") or [""])[0], "state": (q.get("state") or [""])[0], "error": (q.get("error") or [""])[0]}
        sys.stdout.write("__WEBSHARP_OAUTH__:" + json.dumps(payload) + "\n")
        sys.stdout.flush()
        raise SystemExit(0)

srv = http.server.HTTPServer(('127.0.0.1', 1455), Handler)
sys.stdout.write('__WEBSHARP_OAUTH__:{"listening":true}\n')
sys.stdout.flush()
try:
    srv.serve_forever()
except SystemExit:
    pass
finally:
    srv.server_close()
`;

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/**
 * Starts a 1-shot loopback callback listener on localhost:1455 via Web# `proc.start`
 * so the browser OAuth redirect completes automatically without copy-pasting.
 */
export async function waitForLocalOAuthCallback(
  rt: Session,
  platform: string,
  expectedState: string,
  signal: AbortSignal,
): Promise<{ code: string; state?: string }> {
  const isWin =
    platform === "windows" ||
    (!platform && /win/i.test(navigator.platform || navigator.userAgent));
  let proc: Proc;
  if (isWin) {
    // The selected shell is already PowerShell. A nested powershell.exe
    // can fail to resolve its working directory inside AppContainer.
    proc = await rt.proc.start({
      shell: "powershell",
      command: WIN_CALLBACK_PS,
      io: "pipes",
      lifetime: "session",
      timeoutMs: 180_000,
    });
  } else {
    proc = await rt.proc.start({
      shell: "bash",
      command: `python3 -u -c "import base64; exec(base64.b64decode('${toBase64Utf8(UNIX_CALLBACK_PY)}').decode('utf-8'))"`,
      io: "pipes",
      lifetime: "session",
      timeoutMs: 180_000,
    });
  }

  const stop = () => void proc.stop({ force: true }).catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  try {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const ev of proc.output({ follow: true, signal })) {
      if (ev.channel === "stderr") continue;
      buf += decoder.decode(ev.bytes, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith(CALLBACK_PREFIX)) continue;
        const payload = JSON.parse(line.slice(CALLBACK_PREFIX.length));
        if (payload.listening) continue;
        if (payload.error === "listener_unavailable")
          throw Error(
            L(
              "系统不允许监听本机端口 1455，或该端口已被占用",
              "Cannot listen on localhost:1455 (blocked or already in use)",
            ),
          );
        if (payload.error)
          throw Error(
            L("OpenAI 授权失败: ", "OpenAI authorization failed: ") +
              payload.error,
          );
        if (payload.code) {
          if (payload.state && payload.state !== expectedState) {
            throw Error(
              L("OAuth state 校验不匹配", "OAuth state mismatch"),
            );
          }
          return { code: String(payload.code), state: payload.state };
        }
      }
    }
    throw Error(
      L(
        "本地回调监听已结束，请粘贴浏览器地址栏的回调链接完成登录",
        "Local callback listener ended; paste the redirect URL from your browser to complete sign-in",
      ),
    );
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

/** Converts Agent messages into OpenAI Responses API `instructions` + `input` items. */
export function buildCodexResponsesPayload(
  model: string,
  messages: Msg[],
  tools: readonly Record<string, unknown>[],
  reasoningEffort?: ReasoningEffort,
): Record<string, unknown> {
  const instructionsParts: string[] = [];
  const input: Record<string, unknown>[] = [];

  // Keep only the latest 2 Computer Use screenshots in wire payload for faster Vision prefill
  const visionToolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "tool" && m.meta?.kind === "tool" && m.meta.imageDataUrl) {
      visionToolIndices.push(i);
    }
  }
  const activeVisionSet = new Set(visionToolIndices.slice(-2));

  for (let idx = 0; idx < messages.length; idx++) {
    const m = messages[idx];
    if (m.role === "system") {
      if (m.content) instructionsParts.push(m.content);
      continue;
    }
    if (m.role === "user") {
      input.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: m.content }],
      });
      continue;
    }
    if (m.role === "assistant") {
      if (m.content) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: m.content }],
        });
      }
      if (m.tool_calls?.length) {
        for (const call of m.tool_calls) {
          input.push({
            type: "function_call",
            call_id: call.id,
            name: call.function.name,
            arguments: call.function.arguments || "{}",
          });
        }
      }
      continue;
    }
    if (m.role === "tool" && m.tool_call_id) {
      input.push({
        type: "function_call_output",
        call_id: m.tool_call_id,
        output: m.content,
      });
      // Attach live desktop screenshot for the latest 2 Computer Use observations
      if (m.meta?.kind === "tool" && m.meta.imageDataUrl) {
        if (activeVisionSet.has(idx)) {
          input.push({
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "Latest desktop screenshot from computer tool:",
              },
              {
                type: "input_image",
                image_url: m.meta.imageDataUrl,
              },
            ],
          });
        } else {
          input.push({
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "[Earlier desktop screenshot omitted to keep context compact]",
              },
            ],
          });
        }
      }
    }
  }

  const mappedTools = tools.map((t: any) => ({
    type: "function",
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));

  const payload: Record<string, unknown> = {
    model: model || GPT_DEFAULT_MODELS[0],
    instructions:
      instructionsParts.join("\n\n") ||
      "You are a concise, accurate engineering assistant running inside Web#.",
    input,
    store: false,
    stream: true,
    ...(mappedTools.length ? { tools: mappedTools } : {}),
    ...(reasoningEffort && reasoningEffort !== "default"
      ? { reasoning: { effort: reasoningEffort, summary: "auto" } }
      : {}),
  };
  return payload;
}

export interface UsageReport {
  totalTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
}

/** Streams a ChatGPT / Codex Responses API turn over Web# native `rt.network.fetch`. */
export async function streamGptCodexCompletion(
  auth: GptAuthSession,
  model: string,
  messages: Msg[],
  tools: readonly Record<string, unknown>[],
  signal: AbortSignal,
  paint: (body: string, reasoning: string) => void,
  rt?: Session,
  usage?: (u: UsageReport) => void,
  reasoningEffort?: ReasoningEffort,
): Promise<{ msg: Msg; updatedAuth: GptAuthSession }> {
  const fresh = await ensureFreshGptAuth(auth, rt, signal);
  const responsesUrl = loadGptOAuthConfig().responsesUrl || CODEX_RESPONSES_URL;
  const payload = buildCodexResponsesPayload(
    model,
    messages,
    tools,
    reasoningEffort,
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    originator: "websharp",
  };
  if (fresh.accountId) headers["chatgpt-account-id"] = fresh.accountId;

  const response = rt
    ? await rt.network.fetch(responsesUrl, {
        method: "POST",
        headers,
        bearer: fresh.accessToken,
        body: JSON.stringify(payload),
        signal,
      })
    : await fetch(responsesUrl, {
        method: "POST",
        headers: {
          ...headers,
          Authorization: `Bearer ${fresh.accessToken}`,
        },
        body: JSON.stringify(payload),
        signal,
        credentials: "omit",
      });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw Error(
      L(
        `GPT 服务返回 HTTP ${response.status}${errText ? ": " + errText.slice(0, 200) : "，请检查登录状态或重新登录 GPT 账号"}`,
        `GPT service returned HTTP ${response.status}${errText ? ": " + errText.slice(0, 200) : "; please check login or sign in again"}`,
      ),
    );
  }

  let content = "";
  let reasoning = "";
  let reasoningStart = 0;
  let reasoningEnd = 0;
  const callsByItem = new Map<string, Tool>();

  const reader = response.body?.getReader();
  if (!reader)
    throw Error(L("GPT 响应流不可读", "GPT response stream is not readable"));
  const decoder = new TextDecoder();
  let buf = "";

  const processEvent = (data: any) => {
    const type = String(data?.type || "");
    if (
      type === "response.output_text.delta" &&
      typeof data.delta === "string"
    ) {
      content += data.delta;
      paint(content, reasoning);
    } else if (
      (type === "response.reasoning_summary_text.delta" ||
        type === "response.reasoning_text.delta") &&
      typeof data.delta === "string"
    ) {
      if (!reasoningStart) reasoningStart = performance.now();
      reasoning += data.delta;
      reasoningEnd = performance.now();
      paint(content, reasoning);
    } else if (
      type === "response.output_item.added" &&
      data.item?.type === "function_call"
    ) {
      const itemId = String(
        data.item.id || data.output_index || callsByItem.size,
      );
      callsByItem.set(itemId, {
        id: String(data.item.call_id || data.item.id || crypto.randomUUID()),
        type: "function",
        function: {
          name: String(data.item.name || ""),
          arguments: String(data.item.arguments || ""),
        },
      });
    } else if (type === "response.function_call_arguments.delta") {
      const itemId = String(data.item_id || data.output_index || "");
      const existing = callsByItem.get(itemId);
      if (existing && typeof data.delta === "string") {
        existing.function.arguments += data.delta;
      }
    } else if (
      type === "response.output_item.done" &&
      data.item?.type === "function_call"
    ) {
      const itemId = String(data.item.id || data.output_index || "");
      callsByItem.set(itemId, {
        id: String(data.item.call_id || data.item.id || crypto.randomUUID()),
        type: "function",
        function: {
          name: String(data.item.name || ""),
          arguments: String(data.item.arguments || "{}"),
        },
      });
    } else if (type === "response.completed") {
      const u = data.response?.usage;
      if (u && (typeof u.total_tokens === "number" || typeof u.input_tokens === "number")) {
        const inputTokens = typeof u.input_tokens === "number" ? u.input_tokens : undefined;
        const outputTokens = typeof u.output_tokens === "number" ? u.output_tokens : undefined;
        const cachedTokens = typeof u.input_tokens_details?.cached_tokens === "number"
          ? u.input_tokens_details.cached_tokens
          : undefined;
        const totalTokens =
          typeof u.total_tokens === "number"
            ? u.total_tokens
            : (inputTokens ?? 0) + (outputTokens ?? 0);
        if (totalTokens > 0) {
          usage?.({ totalTokens, inputTokens, outputTokens, cachedTokens });
        }
      }
    } else if (type === "error" || type === "response.failed") {
      throw Error(
        data?.error?.message ||
          data?.response?.error?.message ||
          L("GPT 推理请求失败", "GPT completion request failed"),
      );
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    buf += decoder.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const body = line.slice(5).trim();
      if (!body || body === "[DONE]") continue;
      try {
        processEvent(JSON.parse(body));
      } catch (e) {
        if (e instanceof Error && /GPT|失败|failed/i.test(e.message)) throw e;
      }
    }
    if (done) break;
  }

  const calls = Array.from(callsByItem.values());
  const msg: Msg = {
    role: "assistant",
    content,
    ...(reasoning
      ? {
          reasoning,
          reasoningMs: reasoningStart
            ? Math.max(1, Math.round(reasoningEnd - reasoningStart))
            : undefined,
        }
      : {}),
    ...(calls.length ? { tool_calls: calls } : {}),
  };
  return { msg, updatedAuth: fresh };
}
