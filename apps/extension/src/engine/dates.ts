// Date handling for segmented date inputs (Workday's MM / DD / YYYY boxes and similar). Pure.

export type DatePart = "m" | "d" | "y";
export interface DateParts { y: number; m?: number; d?: number }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Parses "2021-03", "2021-03-15", "2021", "03/2021", "03/15/2021", "Mar 2021", "March 2021". "Present" → undefined. */
export function parseDateValue(value: string): DateParts | undefined {
  const v = (value ?? "").trim().toLowerCase();
  if (!v || /present|current|now|ongoing/.test(v)) return undefined;
  let m = v.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (m) return valid({ y: +m[1], m: +m[2], ...(m[3] ? { d: +m[3] } : {}) });
  m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return valid({ y: +m[3], m: +m[1], d: +m[2] });
  m = v.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (m) return valid({ y: +m[2], m: +m[1] });
  m = v.match(/^([a-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m) { const i = MONTHS.indexOf(m[1].slice(0, 3)); return i >= 0 ? valid({ y: +m[2], m: i + 1 }) : undefined; }
  m = v.match(/^(\d{4})$/);
  if (m) return valid({ y: +m[1] });
  return undefined;
}

function valid(p: DateParts): DateParts | undefined {
  if (p.y < 1900 || p.y > 2100) return undefined;
  if (p.m !== undefined && (p.m < 1 || p.m > 12)) return undefined;
  if (p.d !== undefined && (p.d < 1 || p.d > 31)) return undefined;
  return p;
}

/** Which part a date segment holds, from its label / aria-label / placeholder / automation id. */
export function segmentPart(signal: string): DatePart | undefined {
  const s = (signal ?? "").toLowerCase();
  if (/month|\bmm\b|datesectionmonth/.test(s)) return "m";
  if (/year|\byyyy\b|\byy\b|datesectionyear/.test(s)) return "y";
  if (/\bday\b|\bdd\b|datesectionday/.test(s)) return "d";
  return undefined;
}

/** Text to type into one segment: "03", "15", "2021". Undefined when the value has no such part. */
export function segmentText(part: DatePart, p: DateParts): string | undefined {
  if (part === "y") return String(p.y);
  const n = part === "m" ? p.m : p.d;
  return n === undefined ? undefined : String(n).padStart(2, "0");
}

/** "MM/YYYY" style format string for a list of segment parts. */
export function formatOf(parts: DatePart[]): string {
  return parts.map((p) => (p === "m" ? "MM" : p === "d" ? "DD" : "YYYY")).join("/");
}

/** Renders parts in a segment order, e.g. ["m","y"] → "03/2021". Missing parts render empty. */
export function renderDate(order: DatePart[], p: DateParts | undefined): string {
  return order.map((part) => (p ? segmentText(part, p) ?? "" : "")).join("/");
}
