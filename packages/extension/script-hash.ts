// Change hint only. A URL cannot attest to the response bytes.
export async function scriptHash(scripts: Iterable<HTMLScriptElement>) {
  const entries = [];
  let size = 0;
  for (const script of scripts) {
    const type = script.type.trim().toLowerCase();
    if (type === "application/json" || type === "application/ld+json") continue;
    const src = script.src;
    const inline = src ? "" : script.textContent ?? "";
    if (!src && !inline.trim()) continue;
    size += type.length + src.length + inline.length + script.integrity.length;
    if (size > 8_000_000 || entries.length >= 2048) return;
    entries.push([type, src, inline, script.integrity, script.noModule]);
  }
  if (!entries.length) return;
  const bytes = new TextEncoder().encode(JSON.stringify(entries));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
