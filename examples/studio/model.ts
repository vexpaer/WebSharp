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

// A fixed request destination is visible in the permission dialog. Neither
// model input nor credentials are interpolated into executable code or argv.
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
  const command = String.raw`
$ErrorActionPreference='Stop'
try {
  $r=[Net.HttpWebRequest]::Create('${url.href.replaceAll("'", "''")}')
  $r.Proxy=$null
  $r.AllowAutoRedirect=$false
  $r.Timeout=180000
  $reader=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8)
  $data=$reader.ReadLine() | ConvertFrom-Json
  if($data.key){ $r.Headers['Authorization']='Bearer '+$data.key }
  if($data.body){
    $r.Method='POST'
    $r.ContentType='application/json'
    $b=[Text.Encoding]::UTF8.GetBytes($data.body)
    $r.ContentLength=$b.Length
    $s=$r.GetRequestStream()
    $s.Write($b,0,$b.Length)
    $s.Close()
  }
  try { $res=$r.GetResponse() } catch [Net.WebException] { $res=$_.Exception.Response; if(!$res){throw} }
  [Console]::WriteLine(([int]$res.StatusCode).ToString()+' '+$res.ContentType.Split(';')[0])
  $out=[Console]::OpenStandardOutput()
  $res.GetResponseStream().CopyTo($out)
  $res.Close()
} catch {exit 1}`;
  const job = await rt.process.spawn(
    {
      executable: "powershell.exe",
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
      stdin: "pipe",
      lifetime: "session",
      timeoutMs: 200000,
    },
    { signal },
  );
  const stop = () => void job.stop({ force: true }).catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  const cleanup = () => signal.removeEventListener("abort", stop);
  try {
    signal.throwIfAborted();
    await job.write(JSON.stringify({ key, body }) + "\n");
    const it = job
      .output({ channel: "stdout", follow: true, signal })
      [Symbol.asyncIterator]();
    let head = "";
    for (;;) {
      const part = await it.next();
      if (part.done)
        throw Error("本机连接失败，请检查模型服务、端口和 Positron 权限");
      const data = part.value.bytes,
        n = data.indexOf(10);
      head += new TextDecoder().decode(n < 0 ? data : data.slice(0, n));
      if (n < 0) continue;
      const [status, type] = head.trim().split(" ");
      if (+status >= 300) {
        cleanup();
        stop();
        return new Response(null, { status: +status });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          if (data.length > n + 1) c.enqueue(data.slice(n + 1));
        },
        async pull(c) {
          try {
            const p = await it.next();
            if (!p.done) return c.enqueue(p.value.bytes);
            cleanup();
            if ((await job.wait()).exitCode !== 0) throw Error("本机响应中断");
            c.close();
          } catch (e) {
            cleanup();
            stop();
            c.error(e);
          }
        },
        cancel() {
          cleanup();
          stop();
          void it.return?.();
        },
      });
      return new Response(stream, {
        status: +status,
        headers: { "Content-Type": type || "application/json" },
      });
    }
  } catch (e) {
    cleanup();
    stop();
    throw e;
  }
}
