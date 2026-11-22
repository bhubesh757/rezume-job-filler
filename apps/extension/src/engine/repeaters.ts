// Repeating sections ("Work Experience", "Education", "Websites") with Add / Add Another buttons. Pure helpers:
// which section a heading names, which control adds an entry, and which entry value a field inside an entry takes.

export type RepeaterSection = "experience" | "education" | "websites";

/**
 * Values of one entry, as sent by the panel/background in RJF_FILL_ENTRIES:
 *   experience: title, company, location, startDate (YYYY-MM), endDate (YYYY-MM or ""), current ("true"/""), description
 *   education:  school, degree, field, gpa, startDate, endDate
 *   websites:   url
 */
export type EntryValues = Partial<Record<EntryKey, string>>;
export type EntryKey = "title" | "company" | "location" | "startDate" | "endDate" | "current" | "description" | "school" | "degree" | "field" | "gpa" | "url";

const squash = (s: string) => (s ?? "").normalize("NFKC").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

/** The section a heading introduces ("Work Experience", "Education", "Websites"), ignoring "Work Experience 2". */
export function sectionOfHeading(text: string): RepeaterSection | undefined {
  const t = squash(text).replace(/\s*\*$/, "").toLowerCase();
  if (!t || t.length > 60) return undefined;
  if (/^(work |professional |employment |job )?(experience|history|employment)( history)?( \d+)?$|^employment$|^work history$|^previous employ(ment|ers)$/.test(t)) return "experience";
  if (/^(education|academic (history|background|qualifications)|educational (background|history)|qualifications)( \d+)?$/.test(t)) return "education";
  if (/^(websites?|links?|social (network )?(urls?|links?)|online profiles?|web ?sites? and (social )?links?)( \d+)?$/.test(t)) return "websites";
  return undefined;
}

/** "Work Experience 2", "Education 1": the heading of one entry inside a section. */
export function entryIndexOfHeading(text: string): number | undefined {
  const m = squash(text).match(/^(?:work experience|experience|employment|education|website|link|job)\s*(\d{1,2})$/i);
  return m ? Number(m[1]) : undefined;
}

/** A control that adds one entry to a section. Never a submit / save-the-application label. */
export function isAddControl(text: string): boolean {
  const t = squash(text).replace(/^\+\s*/, "").toLowerCase();
  return /^add( another| more| new| an?)?( (work )?experience| job| position| employment| employer| education| school| degree| qualification| website| url| link| social link)?$/.test(t);
}

/** A per-entry Save button (inline editors). "Save and Continue" is page navigation, not this. */
export function isEntrySave(text: string): boolean {
  return /^(save|done|ok|save entry|save (work )?experience|save education|save website|add to (profile|list))$/i.test(squash(text));
}

const RULES: Record<RepeaterSection, Array<[EntryKey, RegExp]>> = {
  experience: [
    ["current", /currently (work|employed|working)|i (currently )?work here|current(ly)? (role|job|position|employer)|still (work|employed)|present (role|job|position)/i],
    ["title", /job title|^title\b|position( title)?\b|\brole\b(?! description)|designation/i],
    ["company", /company|employer|organi[sz]ation|business name/i],
    ["location", /location|city/i],
    ["startDate", /^(from|start|started|begin|start date|date from|from date)\b/i],
    ["endDate", /^(to|end|ended|until|end date|date to|to date)\b/i],
    ["description", /description|responsibilit|summary|duties|achievements|what (did|do) you do/i],
  ],
  education: [
    ["school", /school|universit|college|institut|academy/i],
    ["degree", /degree|qualification|diploma|level of education/i],
    ["field", /field of study|major|discipline|area of study|subject|speciali[sz]ation|course/i],
    ["gpa", /gpa|grade|overall result|score|cgpa/i],
    ["startDate", /^(from|start|started|begin|start date|date from)\b/i],
    ["endDate", /^(to|end|until|end date|date to|graduat|completion|expected)\b/i],
  ],
  websites: [
    ["url", /url|website|link|address|profile/i],
  ],
};

/** The entry value a field inside an entry takes, by its label. Undefined when it is something else. */
export function entryFieldKey(label: string, section: RepeaterSection): EntryKey | undefined {
  const t = squash(label).replace(/\s*\*\s*$/, "");
  if (!t) return undefined;
  for (const [key, re] of RULES[section]) if (re.test(t)) return key;
  return undefined;
}
