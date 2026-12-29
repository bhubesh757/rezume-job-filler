// International dialling codes for the phone country-code control, from the profile's country (or its phone's prefix).
import { normalize } from "./dom";

const BY_COUNTRY: Record<string, string> = {
  india: "91", "united states": "1", usa: "1", us: "1", "united states of america": "1", canada: "1",
  "united kingdom": "44", uk: "44", "great britain": "44", england: "44", ireland: "353", germany: "49", france: "33",
  netherlands: "31", spain: "34", italy: "39", portugal: "351", switzerland: "41", sweden: "46", norway: "47",
  denmark: "45", finland: "358", poland: "48", belgium: "32", austria: "43", singapore: "65", malaysia: "60",
  indonesia: "62", philippines: "63", thailand: "66", vietnam: "84", japan: "81", "south korea": "82", korea: "82",
  china: "86", "hong kong": "852", taiwan: "886", australia: "61", "new zealand": "64", "united arab emirates": "971",
  uae: "971", "saudi arabia": "966", qatar: "974", kuwait: "965", oman: "968", bahrain: "973", israel: "972",
  pakistan: "92", bangladesh: "880", "sri lanka": "94", nepal: "977", "south africa": "27", nigeria: "234",
  kenya: "254", egypt: "20", brazil: "55", mexico: "52", argentina: "54",
};

/** "India" -> "91"; "+44 20 7946 0000" -> "44" (only when the country is unknown). */
export function dialCode(country: string, phone = ""): string | undefined {
  const byCountry = BY_COUNTRY[normalize(country)];
  if (byCountry) return byCountry;
  const prefix = phone.trim().match(/^(?:\+|00)\s*(\d+)/)?.[1];
  if (!prefix) return undefined;
  const known = new Set(Object.values(BY_COUNTRY));
  for (const len of [3, 2, 1]) if (prefix.length >= len && known.has(prefix.slice(0, len))) return prefix.slice(0, len);
  return undefined;
}

/** The option that carries "+91" (as a whole code), else one naming the country. */
export function dialOption(options: readonly string[], code: string, country: string): number {
  const re = new RegExp(`(^|[^\\d])\\+\\s*${code}(?!\\d)|^\\s*${code}\\s*$|\\(\\s*${code}\\s*\\)`);
  const byCode = options.findIndex((o) => re.test(o));
  if (byCode >= 0) return byCode;
  const c = normalize(country);
  return c ? options.findIndex((o) => normalize(o).startsWith(c)) : -1;
}
