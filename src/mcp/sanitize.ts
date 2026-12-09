// Everything that comes out of the database is third-party text. These helpers are the only way it reaches a response.

// Control (Cc), format (Cf: zero-width, bidi marks and overrides, BOM, tag characters), private-use (Co),
// surrogate (Cs) and unassigned (Cn) code points are removed. Line and tab characters become spaces first.
const STRIP = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu;

/**
 * Display text: NFC-normalised, invisible and control characters removed, whitespace collapsed, cut to `max`
 * code points with a trailing `…`. This is hygiene against hidden or misleading text. It does NOT try to detect
 * injection wording: that is unreliable, and the response envelope says the text is untrusted instead.
 */
export function cleanOut(s: string, max: number): string {
  const flat = s.replace(/[\t\n\r\v\f\p{Zl}\p{Zp}]/gu, " ").replace(STRIP, "").normalize("NFC").replace(/\s+/gu, " ").trim();
  const cps = Array.from(flat);
  return cps.length <= max ? flat : cps.slice(0, max - 1).join("").trimEnd() + "…";
}

/** An https URL without credentials, or null (same rule as the website). */
export function safeHttpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Lower-case, accent-free form used for matching (same as the website's search). */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
