// The one place to rename the site or move it to another hostname.
// The preview image (site/assets/og.png) has the title baked in: re-render it after a rename (see README).

export const SITE = {
  title: "Canada AI Jobs",
  hostname: "fde.daniszwarc.cloud",
  language: "en",
  /** Dates are shown in this zone, formatted from the data's own timestamps (never the build clock). */
  timeZone: "America/Toronto",
  /** Visitors see a "may be out of date" notice when the data is older than this. */
  staleAfterHours: 48,
} as const;

export const SITE_ORIGIN = `https://${SITE.hostname}`;

/** Publishing rules for build-site. */
export const BUILD = {
  /** Refuse to publish when the new job count falls under this share of the live release (see minBaseline). */
  minShareOfPrevious: 0.5,
  /** The share rule only applies once the live release had at least this many jobs. */
  minBaseline: 5,
  /** Releases kept on disk for rollback. */
  keepReleases: 3,
} as const;
