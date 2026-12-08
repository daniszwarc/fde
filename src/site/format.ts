import { SITE } from "./config.ts";
import type { Strings } from "./strings.en.ts";

// Dates are formatted from the data's own timestamps in the site's time zone. Month names and a.m./p.m. come
// from our own tables, so the output does not depend on which locale data the Node build happens to ship.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: SITE.timeZone,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

type Zoned = { year: number; month: number; day: number; hour: number; minute: number };

function zoned(iso: string): Zoned | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const p: Record<string, number> = {};
  for (const x of parts.formatToParts(new Date(t))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { year: p.year!, month: p.month!, day: p.day!, hour: p.hour! % 24, minute: p.minute! };
}

/** "8 Dec 2026", or "" for an unparseable value. */
export function formatDate(iso: string): string {
  const z = zoned(iso);
  return z ? `${z.day} ${MONTHS[z.month - 1]} ${z.year}` : "";
}

/** "8 Dec 2026, 6:15 a.m. ET", or "" for an unparseable value. */
export function formatDateTime(iso: string, s: Pick<Strings, "am" | "pm" | "tzLabel">): string {
  const z = zoned(iso);
  if (!z) return "";
  const h12 = z.hour % 12 === 0 ? 12 : z.hour % 12;
  const mm = String(z.minute).padStart(2, "0");
  return `${z.day} ${MONTHS[z.month - 1]} ${z.year}, ${h12}:${mm} ${z.hour < 12 ? s.am : s.pm} ${s.tzLabel}`;
}

/** Calendar date in the site's zone as YYYY-MM-DD (for <time datetime> and the sitemap). */
export function isoDate(iso: string): string {
  const z = zoned(iso);
  return z ? `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}` : "";
}
