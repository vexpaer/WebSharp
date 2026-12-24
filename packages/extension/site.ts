// Derive the grant key only from browser-provided URLs, never a page message.
const SIGNED_KEY_RE =
  /^signed:([0-9a-f]{64}):([A-Za-z0-9][A-Za-z0-9._-]{1,95})$/;

const HASH_KEY_RE = /^sha256:[0-9a-f]{64}$/;

import { siteKey } from "../web-sdk/site";
export { siteKey };

export function grantKey(raw?: string) {
  if (!raw) return "";
  if (SIGNED_KEY_RE.test(raw) || HASH_KEY_RE.test(raw)) return raw;
  return siteKey(raw);
}

export function displaySite(key: string) {
  if (HASH_KEY_RE.test(key)) return "HTML · " + key.slice(7, 19);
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
