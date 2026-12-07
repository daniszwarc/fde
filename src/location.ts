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

function splitLocations(s: string): string[] {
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
