// Decides whether a posting names Canada. Deliberately conservative: a role is kept only when
// Canada is named explicitly (country, province, or an unambiguous Canadian city).
// "Remote, North America" does NOT count.

const CANADA_WORD = /\bcanad(a|ian)\b/i;
const PROVINCE_NAME =
  /\b(ontario|qu[eé]bec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|prince edward island)\b/i;
const CITY =
  /\b(toronto|montr[eé]al|vancouver|ottawa|calgary|edmonton|waterloo|kitchener|halifax|winnipeg|mississauga|regina|saskatoon|gatineau|fredericton|moncton|charlottetown|st\.? john'?s|burnaby|markham|brampton|oakville)\b/i;

// Province codes that cannot be mistaken for another country's ISO code.
const PROVINCE_CODES = new Set(["ON", "QC", "BC", "AB", "MB", "NS", "NB", "YT", "NT", "NU"]);
// NL = Netherlands, PE = Peru, SK = Slovakia: only trusted next to a Canadian city or province name.
const AMBIGUOUS_CODES = new Set(["NL", "PE", "SK"]);

const REMOTE = /\bremote\b|t[eé]l[eé]travail|work from home/i;

/** Splits one free-text location field into its separate places (on | ; newline, " / " and bullets). */
export function splitLocations(s: string): string[] {
  return s.split(/\s*[|;\n]\s*|\s+\/\s+|\s+•\s+/).map((x) => x.trim()).filter(Boolean);
}

function segmentIsCanadian(seg: string): boolean {
  if (CANADA_WORD.test(seg)) return true;
  // Uppercase two-letter code after a comma: "Toronto, ON", "Vancouver, WA".
  // Case-sensitive on purpose, so the English word "on" never matches.
  const code = seg.match(/,\s*([A-Z]{2})\b/)?.[1];
  if (code) {
    if (PROVINCE_CODES.has(code)) return true;
    if (AMBIGUOUS_CODES.has(code)) return CITY.test(seg) || PROVINCE_NAME.test(seg);
    return false; // some other region code, e.g. "Vancouver, WA" or "Victoria, AU"
  }
  return PROVINCE_NAME.test(seg) || CITY.test(seg);
}

export type LocationMatch = { canadian: boolean; remote: boolean };

/**
 * @param locations free-text locations from the posting (each may itself hold several, separated by | ; /)
 * @param country   structured country when the ATS provides one (Lever `country`, Ashby address country)
 */
export function matchLocation(locations: string[], country?: string | null): LocationMatch {
  const segments = locations.flatMap(splitLocations);
  const countryHit = country ? /^(ca|can|canada)$/i.test(country.trim()) : false;
  return {
    canadian: countryHit || segments.some(segmentIsCanadian),
    remote: segments.some((s) => REMOTE.test(s)),
  };
}

// ---- Provinces ----------------------------------------------------------------------------------------------
// Used by the MCP server's `province` filter. Derived from the same free text as `matchLocation`, with the same
// conservative rules: a province is only reported when the text names it or names a city in it. "Canada" and
// "Remote (Canada)" name no province, so they get none.

export const PROVINCE_CODES_ALL = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"] as const;
export type ProvinceCode = (typeof PROVINCE_CODES_ALL)[number];

const PROVINCE_BY_NAME: [RegExp, ProvinceCode][] = [
  [/\bontario\b/i, "ON"],
  [/\bqu[eé]bec\b/i, "QC"],
  [/\bbritish columbia\b/i, "BC"],
  [/\balberta\b/i, "AB"],
  [/\bmanitoba\b/i, "MB"],
  [/\bsaskatchewan\b/i, "SK"],
  [/\bnova scotia\b/i, "NS"],
  [/\bnew brunswick\b/i, "NB"],
  [/\bnewfoundland\b/i, "NL"],
  [/\bprince edward island\b/i, "PE"],
];

// Every city in CITY above, with its province. Gatineau is in Quebec, Waterloo/Kitchener in Ontario.
const PROVINCE_BY_CITY: [RegExp, ProvinceCode][] = [
  [/\b(toronto|ottawa|waterloo|kitchener|mississauga|markham|brampton|oakville)\b/i, "ON"],
  [/\b(montr[eé]al|gatineau)\b/i, "QC"],
  [/\b(vancouver|burnaby)\b/i, "BC"],
  [/\b(calgary|edmonton)\b/i, "AB"],
  [/\bwinnipeg\b/i, "MB"],
  [/\b(regina|saskatoon)\b/i, "SK"],
  [/\bhalifax\b/i, "NS"],
  [/\b(fredericton|moncton)\b/i, "NB"],
  [/\bcharlottetown\b/i, "PE"],
  [/\bst\.? john'?s\b/i, "NL"],
];

/** The province a single place names, or null. `Vancouver, WA` and `Toronto, Ohio`-style text name none. */
function segmentProvince(seg: string): ProvinceCode | null {
  const code = seg.match(/,\s*([A-Z]{2})\b/)?.[1];
  if (code) {
    if (PROVINCE_CODES.has(code) || AMBIGUOUS_CODES.has(code)) {
      // An uppercase code after a comma is authoritative, but the ambiguous ones (NL, PE, SK) need Canadian context.
      if (AMBIGUOUS_CODES.has(code) && !(CITY.test(seg) || PROVINCE_NAME.test(seg))) return null;
      return code as ProvinceCode;
    }
    return null; // another region's code
  }
  for (const [re, p] of PROVINCE_BY_NAME) if (re.test(seg)) return p;
  for (const [re, p] of PROVINCE_BY_CITY) if (re.test(seg)) return p;
  return null;
}

/** Sorted, de-duplicated province codes named anywhere in the posting's locations. */
export function provincesOf(locations: string[]): ProvinceCode[] {
  const found = new Set<ProvinceCode>();
  for (const seg of locations.flatMap(splitLocations)) {
    const p = segmentProvince(seg);
    if (p) found.add(p);
  }
  return [...found].sort();
}
