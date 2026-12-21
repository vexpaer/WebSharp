import type { Session } from "@positron/sdk";

export function apiUrl(base: string, kind: "models" | "chat/completions") {
  const u = new URL(base.trim());
  if (
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    !(u.protocol === "https:" || local(u))
  )
    throw Error("请输入 HTTPS 或本机 HTTP 地址，不要携带密钥或查询参数");
  const path = u.pathname
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|models)$/, "");
  u.pathname =
    (path ||
      (/\/(chat\/completions|models)\/?$/.test(u.pathname) ? "" : "/v1")) +
    "/" +
    kind;
  return u;
}
function local(u: URL) {
  return (
    u.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
  );
}

export async function request(
  base: string,
  key: string,
  signal: AbortSignal,
  rt?: Session,
  body?: string,
) {
  const url = apiUrl(base, body ? "chat/completions" : "models");
  key = key.trim();
  if (/[\r\n]/.test(key)) throw Error("密钥不能包含换行");
  if (!rt || !local(url)) {
    try {
      return await fetch(url, {
        method: body ? "POST" : "GET",
        body,
        signal,
        credentials: "omit",
        redirect: "error",
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(key ? { Authorization: "Bearer " + key } : {}),
        },
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw Error(
        local(url)
          ? "无法直连本机服务，请检查端口、跨域设置或连接 Positron 并启用本机通道"
          : "无法连接，请检查接口地址和 CORS 设置",
      );
    }
  }
  return rt.network.fetch(
    url,
    body
      ? { method: "POST", body, bearer: key, signal }
      : { bearer: key, signal },
  );
}
