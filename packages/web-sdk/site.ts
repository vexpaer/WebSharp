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
