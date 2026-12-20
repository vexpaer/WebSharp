// Derive the grant key only from browser-provided URLs, never a page message.
export function siteKey(raw?: string) {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.origin;
    if (
      url.protocol === "file:" &&
      !url.host &&
      /^\/[a-z]:\/.+\.html?$/i.test(url.pathname) &&
      !/%(?:00|2f|5c)/i.test(url.pathname)
    )
      return "file://" + url.pathname;
  } catch {
    /* Unsupported tab. */
  }
  return "";
}
export function displaySite(key: string) {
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
