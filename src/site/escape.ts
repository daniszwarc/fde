// Everything from the database is untrusted third-party text. It only ever reaches the page through these helpers.

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Control characters and the bidirectional override/isolate characters (which can make text display in a
// misleading order) are removed. Everything else is kept exactly as the company wrote it.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g;

/** Text for display: unsafe characters removed, whitespace runs collapsed. NOT yet HTML-escaped. */
export function cleanText(s: string): string {
  return s.replace(UNSAFE_CHARS, "").replace(/\s+/g, " ").trim();
}

/** Escaped, display-ready text. */
export const text = (s: string): string => escapeHtml(cleanText(s));

/** An https URL with no embedded credentials, or null. Anything else (javascript:, http:, data:, garbage) is refused. */
export function safeHttpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const LS = new RegExp(String.fromCharCode(0x2028), "g");
const PS = new RegExp(String.fromCharCode(0x2029), "g");

/** JSON that is safe inside a <script type="application/json"> element. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(LS, "\\u2028")
    .replace(PS, "\\u2029");
}

/** Lower-case, accent-free form used for searching. Must match normalize() in site/assets/filter.js (a test checks it). */
export function normalizeForSearch(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
