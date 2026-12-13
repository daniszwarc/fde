// The one place to rename the site or move it to another hostname.
// The preview image (site/assets/og.png) has the title baked in: re-render it after a rename (see README).

export const SITE = {
  title: "Canada AI Jobs",
  hostname: "fde.daniszwarc.cloud",
  language: "en",
  /** Dates are shown in this zone, formatted from the data's own timestamps (never the build clock). */
  timeZone: "America/Toronto",
  /** How often the cron refreshes the data (README: 17 5,11,17,23 * * *). Only used for visitor-facing copy. */
  refreshEveryHours: 6,
  /** Visitors see a "may be out of date" notice when the data is older than this. */
  staleAfterHours: 24,
} as const;

/** Age filter ("Posted"): the choices offered, in days. "Any time" is always offered as well. */
export const AGE_OPTIONS = [30, 60, 90] as const;
/** The age filter's default. Must be one of AGE_OPTIONS. Change it here and nowhere else. */
export const DEFAULT_AGE_DAYS = 90;

export const SITE_ORIGIN = `https://${SITE.hostname}`;

/** Publishing rules for build-site. */
export const BUILD = {
  /** Refuse to publish when the new job count falls under this share of the live release (see minBaseline). */
  minShareOfPrevious: 0.5,
  /** The share rule only applies once the live release had at least this many jobs. */
  minBaseline: 5,
  /** Releases kept on disk for rollback: 8 builds at 4 a day is about 2 days. */
  keepReleases: 8,
} as const;
