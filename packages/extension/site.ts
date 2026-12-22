// Derive the grant key only from browser-provided URLs, never a page message.
const SIGNED_KEY_RE =
  /^signed:([0-9a-f]{16}):([A-Za-z0-9][A-Za-z0-9._-]{1,95})$/;

export function isSignedKey(raw?: string): boolean {
  return typeof raw === "string" && SIGNED_KEY_RE.test(raw);
}

export function siteKey(raw?: string) {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "file:" && !url.host) {
      const path = url.pathname;
      if (
        /\.html?$/i.test(path) &&
        !/%(?:00|2f|5c)/i.test(path) &&
        !path.split("/").includes("..")
      ) {
        const isWindowsDrive = /^\/[a-z]:\/.+$/i.test(path);
        const isPosixAbs =
          path.startsWith("/") &&
          !path.startsWith("//") &&
          path.length > 6 &&
          path[2] !== ":";
        if (isWindowsDrive || isPosixAbs) return "file://" + path;
      }
    }
  } catch {
    /* Unsupported tab. */
  }
  return "";
}

export function grantKey(raw?: string) {
  if (!raw) return "";
  if (isSignedKey(raw)) return raw;
  return siteKey(raw);
}

export function displaySite(key: string) {
  const signed = SIGNED_KEY_RE.exec(key);
  if (signed) return `${signed[2]} (${signed[1].slice(0, 8)}…)`;
  if (!key.startsWith("file:")) return key;
  try {
    return decodeURI(key).replace(
      /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,
      encodeURIComponent,
    );
  } catch {
    return key;
  }
}
