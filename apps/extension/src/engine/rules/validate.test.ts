// Remote rules (#17): strict schema validation and merging of rules data.
import { describe, expect, it } from "vitest";
import type { RulesBundle } from "../../features/journey/contracts";
import bundledJson from "../../rules/default-rules.json";
import { mergeRules, mergeRulesDetailed, regexProblems, RULES_LIMITS, selectorProblems, splitSelectorList, validateRules, type RulesData } from "./validate";

const bundled = bundledJson as unknown as RulesData;
const clone = (): Record<string, unknown> => JSON.parse(JSON.stringify(bundled));
const minimal = (): Record<string, unknown> => ({
  schema: 1, version: "2026.12.01-2", issuedAt: "2026-12-01T10:00:00Z",
  atsHosts: [], atsMarkers: [], portals: [], questionSynonyms: {},
});
const errorsOf = (value: unknown) => validateRules(value).errors.join("; ");

// Compile-time check: the validated shape and the shared contract stay assignable both ways.
const toContract = (b: RulesData): RulesBundle => b;
const fromContract = (b: RulesBundle): RulesData => b;
void toContract; void fromContract;

describe("validateRules: accepts", () => {
  it("the bundled default rules", () => {
    const r = validateRules(bundled);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });
  it("the bundled default rules as raw JSON text", () => {
    expect(validateRules(JSON.stringify(bundled)).ok).toBe(true);
  });
  it("a minimal bundle with empty lists", () => {
    expect(validateRules(minimal()).ok).toBe(true);
  });
  it("returns a deep copy that later mutation of the input cannot change", () => {
    const input = clone();
    const r = validateRules(input);
    (input.atsHosts as Array<{ pattern: string }>)[0].pattern = "evil$";
    expect(r.bundle!.atsHosts[0].pattern).toBe(bundled.atsHosts[0].pattern);
  });
  it("optional portal fields and sensitive phrases with the =whole form", () => {
    const b = { ...minimal(), portals: [{ portal: "naukri", hostPattern: "(^|\\.)naukri\\.com$", pathPattern: "^/job-listings-", salary: ".salary" }], sensitiveQuestions: ["=pan", "pan number"] };
    expect(validateRules(b).ok).toBe(true);
  });
  it("issuedAt as a plain date and with an offset", () => {
    expect(validateRules({ ...minimal(), issuedAt: "2026-12-01" }).ok).toBe(true);
    expect(validateRules({ ...minimal(), issuedAt: "2026-12-01T10:00:00.123+05:30" }).ok).toBe(true);
  });
});

describe("validateRules: rejects malformed bundles", () => {
  const cases: Array<[string, () => unknown, RegExp]> = [
    ["null", () => null, /object/],
    ["an array", () => [], /object/],
    ["a number", () => 42, /object/],
    ["a string that is not JSON", () => "{nope", /not valid JSON/],
    ["a JSON string holding an array", () => "[1,2]", /object/],
    ["schema 2", () => ({ ...minimal(), schema: 2 }), /schema must be 1/],
    ["schema \"1\" as a string", () => ({ ...minimal(), schema: "1" }), /schema must be 1/],
    ["missing schema", () => { const b = minimal(); delete b.schema; return b; }, /schema must be 1/],
    ["version without a build number", () => ({ ...minimal(), version: "2026.11.26" }), /version/],
    ["semver version", () => ({ ...minimal(), version: "1.2.3" }), /version/],
    ["version with an impossible month", () => ({ ...minimal(), version: "2026.13.01-1" }), /impossible date/],
    ["version with day 0", () => ({ ...minimal(), version: "2026.11.0-1" }), /impossible date/],
    ["numeric version", () => ({ ...minimal(), version: 20261126 }), /version/],
    ["issuedAt not a date", () => ({ ...minimal(), issuedAt: "yesterday" }), /issuedAt/],
    ["issuedAt impossible", () => ({ ...minimal(), issuedAt: "2026-02-31T99:00:00Z" }), /issuedAt/],
    ["unknown top-level key", () => ({ ...minimal(), script: "alert(1)" }), /unknown key "script"/],
    ["__proto__ smuggled as a key", () => JSON.parse('{"schema":1,"version":"2026.12.01-1","issuedAt":"2026-12-01","atsHosts":[],"atsMarkers":[],"portals":[],"questionSynonyms":{},"__proto__":{"x":1}}'), /unknown key "__proto__"/],
    ["atsHosts not an array", () => ({ ...minimal(), atsHosts: {} }), /atsHosts must be an array/],
    ["atsHosts entry with extra key", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "(^|\\.)lever\\.co$", flags: "i" }] }), /unknown key "flags"/],
    ["atsHosts entry missing pattern", () => ({ ...minimal(), atsHosts: [{ system: "lever" }] }), /missing "pattern"/],
    ["atsHosts entry that is a tuple", () => ({ ...minimal(), atsHosts: [["lever", "lever\\.co$"]] }), /must be an object/],
    ["system name with capitals", () => ({ ...minimal(), atsHosts: [{ system: "Lever", pattern: "(^|\\.)lever\\.co$" }] }), /system/],
    ["system name too long", () => ({ ...minimal(), atsHosts: [{ system: "a".repeat(40), pattern: "x$" }] }), /system/],
    ["host pattern that does not compile", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "(lever$" }] }), /does not compile/],
    ["host pattern not anchored at the end", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "(^|\\.)lever\\.co" }] }), /must end with \$/],
    ["host pattern ending with an escaped dollar", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "lever\\$" }] }), /must end with \$/],
    ["host pattern too long", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: `${"a".repeat(RULES_LIMITS.maxPatternLength)}$` }] }), /longer than/],
    ["host pattern with nested quantifiers", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "^(a+)+\\.lever\\.co$" }] }), /nested quantifiers/],
    ["host pattern with a back-reference", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "^(a)\\1\\.co$" }] }), /back-references/],
    ["host pattern with a newline", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "lever\n$" }] }), /control characters/],
    ["empty host pattern", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: "" }] }), /must not be empty/],
    ["numeric host pattern", () => ({ ...minimal(), atsHosts: [{ system: "lever", pattern: 5 }] }), /must be a string/],
    ["too many host patterns", () => ({ ...minimal(), atsHosts: Array.from({ length: RULES_LIMITS.maxAtsHosts + 1 }, () => ({ system: "lever", pattern: "x$" })) }), /more than/],
    ["marker selector with braces (CSS injection)", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "a{display:none}" }] }), /not allowed/],
    ["marker selector with a semicolon", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "a;b" }] }), /not allowed/],
    ["marker selector with a backslash escape", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "#a\\31" }] }), /not allowed/],
    ["marker selector with markup", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "<script>" }] }), /not allowed/],
    ["marker selector with a pseudo-element", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "a::before" }] }), /pseudo-elements/],
    ["marker selector with an unknown pseudo-class", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "a:hover" }] }), /:hover/],
    ["marker selector with an unbalanced bracket", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "[class*='x'" }] }), /unbalanced|unterminated/],
    ["marker selector with an unterminated quote", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: "[class*='x]" }] }), /unterminated|unbalanced/],
    ["marker selector with an empty list item", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: ".a, , .b" }] }), /empty selector/],
    ["marker selector with a dangling combinator", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: ".a >" }] }), /dangling/],
    ["marker selector too long", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: `.${"a".repeat(RULES_LIMITS.maxSelectorLength)}` }] }), /longer than/],
    ["marker selector list too long", () => ({ ...minimal(), atsMarkers: [{ system: "lever", selector: Array.from({ length: RULES_LIMITS.maxSelectorParts + 1 }, (_, i) => `.c${i}`).join(", ") }] }), /more than/],
    ["portal without hostPattern", () => ({ ...minimal(), portals: [{ portal: "naukri" }] }), /missing "hostPattern"/],
    ["portal with an unknown field", () => ({ ...minimal(), portals: [{ portal: "naukri", hostPattern: "naukri\\.com$", onload: "x" }] }), /unknown key "onload"/],
    ["portal listed twice", () => ({ ...minimal(), portals: [{ portal: "naukri", hostPattern: "a$" }, { portal: "naukri", hostPattern: "b$" }] }), /listed twice/],
    ["portal path pattern not anchored at the start", () => ({ ...minimal(), portals: [{ portal: "naukri", hostPattern: "naukri\\.com$", pathPattern: "/job-listings-" }] }), /must start with \^/],
    ["portal with a bad title selector", () => ({ ...minimal(), portals: [{ portal: "naukri", hostPattern: "naukri\\.com$", title: "h1 { color: red }" }] }), /title/],
    ["portal selector that is a number", () => ({ ...minimal(), portals: [{ portal: "naukri", hostPattern: "naukri\\.com$", company: 7 }] }), /company must be a string/],
    ["questionSynonyms as an array", () => ({ ...minimal(), questionSynonyms: [] }), /questionSynonyms must be an object/],
    ["synonym key with capitals", () => ({ ...minimal(), questionSynonyms: { NoticePeriod: ["notice period"] } }), /lowercase name/],
    ["synonym list empty", () => ({ ...minimal(), questionSynonyms: { notice_period: [] } }), /1-/],
    ["synonym phrase with punctuation", () => ({ ...minimal(), questionSynonyms: { notice_period: ["notice period?"] } }), /lowercase words/],
    ["synonym phrase that is a regex", () => ({ ...minimal(), questionSynonyms: { notice_period: ["notice.*period"] } }), /lowercase words/],
    ["synonym phrase in capitals", () => ({ ...minimal(), questionSynonyms: { notice_period: ["Notice Period"] } }), /lowercase words/],
    ["synonym phrase with a double space", () => ({ ...minimal(), questionSynonyms: { notice_period: ["notice  period"] } }), /lowercase words/],
    ["synonym phrase using the =whole form", () => ({ ...minimal(), questionSynonyms: { pan: ["=pan"] } }), /lowercase words/],
    ["synonym phrase too long", () => ({ ...minimal(), questionSynonyms: { long: ["a".repeat(RULES_LIMITS.maxPhraseLength + 1)] } }), /characters/],
    ["synonym value that is a string", () => ({ ...minimal(), questionSynonyms: { notice_period: "notice period" } }), /phrases/],
    ["sensitiveQuestions not an array", () => ({ ...minimal(), sensitiveQuestions: "pan" }), /sensitiveQuestions/],
    ["sensitive phrase that is empty after =", () => ({ ...minimal(), sensitiveQuestions: ["="] }), /characters/],
    ["bundle larger than the size cap", () => ({ ...minimal(), questionSynonyms: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`k${i}`, Array.from({ length: 50 }, () => "x".repeat(40))])) }), /larger than/],
    ["raw JSON text larger than the size cap", () => " ".repeat(RULES_LIMITS.maxBytes + 1), /larger than/],
  ];
  it.each(cases)("rejects %s", (_name, make, pattern) => {
    const r = validateRules(make());
    expect(r.ok).toBe(false);
    expect(r.bundle).toBeUndefined();
    expect(r.errors.join("; ")).toMatch(pattern);
  });

  it("reports several problems at once, capped at 50 messages", () => {
    const b = { ...minimal(), schema: 3, version: "x", atsHosts: Array.from({ length: 80 }, () => ({ system: "BAD", pattern: "(" })) };
    const r = validateRules(b);
    expect(r.errors.length).toBe(50);
    expect(r.errors[0]).toMatch(/schema/);
  });
  it("does not throw on a circular object", () => {
    const b: Record<string, unknown> = minimal();
    b.self = b;
    expect(errorsOf(b)).toMatch(/serialised/);
  });
});

describe("regexProblems (catastrophic-pattern heuristic)", () => {
  it.each([
    "(a+)+$", "(\\w*)*$", "(x+){2,}$", "(?:a+)+$", "((a)+)+$", "(a|a)*$", "(|a)+$", "^(.*a){12}$",
  ])("rejects %s", (src) => {
    expect(regexProblems(src, "end").length).toBeGreaterThan(0);
  });
  it.each([
    "(^|\\.)lever\\.co$", "(a|b)*$", "^(?<n>a+)$", "a{1,5}b+$", "[(]+$", "\\(a+\\)+$", "(^|\\.)indeed\\.(com|co\\.in)$",
  ])("accepts %s", (src) => {
    expect(regexProblems(src, "end")).toEqual([]);
  });
  it("rejects too many unbounded quantifiers", () => {
    expect(regexProblems("a+b+c+d+e+f+g+$", "end").join()).toMatch(/too many/);
  });
  it("rejects groups nested too deeply", () => {
    expect(regexProblems(`${"(".repeat(10)}a${")".repeat(10)}$`, "end").join()).toMatch(/too deeply/);
  });
  it("every bundled pattern passes", () => {
    for (const h of bundled.atsHosts) expect(regexProblems(h.pattern, "end"), h.system).toEqual([]);
  });
});

describe("selectorProblems / splitSelectorList", () => {
  it("accepts every bundled marker and portal selector", () => {
    for (const m of bundled.atsMarkers) expect(selectorProblems(m.selector), m.system).toEqual([]);
    for (const p of bundled.portals) for (const k of ["title", "company", "location", "salary", "description"] as const) if (p[k]) expect(selectorProblems(p[k]), `${p.portal}.${k}`).toEqual([]);
  });
  it("accepts :not(), :has() and attribute operators", () => {
    expect(selectorProblems("div:not(.x) > a[href^='https'], li:has(span), [data-a|='b'], [c$=\"d\"]")).toEqual([]);
  });
  it("splits only at top-level commas", () => {
    expect(splitSelectorList("a[title='x, y'], b:is(.c, .d) , e")).toEqual(["a[title='x, y']", "b:is(.c, .d)", "e"]);
  });
});

describe("mergeRules", () => {
  const remote = (over: Record<string, unknown>) => ({ ...minimal(), ...over });

  it("keeps the bundled rules when the remote bundle is invalid", () => {
    const r = mergeRulesDetailed(bundled, { ...minimal(), schema: 9 });
    expect(r.usedRemote).toBe(false);
    expect(r.bundle).toBe(bundled);
    expect(r.errors.join()).toMatch(/schema/);
  });
  it("keeps the bundled rules when there is no remote bundle", () => {
    expect(mergeRules(bundled, undefined)).toBe(bundled);
    expect(mergeRules(bundled, null)).toBe(bundled);
  });
  it("an empty valid remote changes only version and issuedAt", () => {
    const m = mergeRules(bundled, minimal());
    expect(m.version).toBe("2026.12.01-2");
    expect(m.atsHosts).toEqual(bundled.atsHosts);
    expect(m.atsMarkers).toEqual(bundled.atsMarkers);
    expect(m.portals).toEqual(bundled.portals);
    expect(m.questionSynonyms).toEqual(bundled.questionSynonyms);
  });
  it("replaces a system's host patterns in place, keeping order", () => {
    const m = mergeRules(bundled, remote({ atsHosts: [{ system: "greenhouse", pattern: "(^|\\.)greenhouse\\.(io|com)$" }] }));
    const i = bundled.atsHosts.findIndex((h) => h.system === "greenhouse");
    expect(m.atsHosts[i]).toEqual({ system: "greenhouse", pattern: "(^|\\.)greenhouse\\.(io|com)$" });
    expect(m.atsHosts.length).toBe(bundled.atsHosts.length);
  });
  it("one remote system with two patterns replaces the single bundled one", () => {
    const m = mergeRules(bundled, remote({ atsHosts: [{ system: "lever", pattern: "(^|\\.)lever\\.co$" }, { system: "lever", pattern: "(^|\\.)leverdemo\\.co$" }] }));
    expect(m.atsHosts.filter((h) => h.system === "lever").map((h) => h.pattern)).toEqual(["(^|\\.)lever\\.co$", "(^|\\.)leverdemo\\.co$"]);
    expect(m.atsHosts.length).toBe(bundled.atsHosts.length + 1);
  });
  it("adds new systems at the end", () => {
    const m = mergeRules(bundled, remote({ atsHosts: [{ system: "newats", pattern: "(^|\\.)newats\\.test$" }] }));
    expect(m.atsHosts.at(-1)).toEqual({ system: "newats", pattern: "(^|\\.)newats\\.test$" });
  });
  it("overrides markers independently of host patterns", () => {
    const m = mergeRules(bundled, remote({ atsMarkers: [{ system: "keka", selector: "[data-keka-form]" }] }));
    expect(m.atsMarkers.find((x) => x.system === "keka")?.selector).toBe("[data-keka-form]");
    expect(m.atsHosts).toEqual(bundled.atsHosts);
  });
  it("overrides portals by key and keeps the others", () => {
    const m = mergeRules(bundled, remote({ portals: [{ portal: "naukri", hostPattern: "(^|\\.)naukri\\.com$", title: "h1.jd-title" }] }));
    expect(m.portals.find((p) => p.portal === "naukri")).toEqual({ portal: "naukri", hostPattern: "(^|\\.)naukri\\.com$", title: "h1.jd-title" });
    expect(m.portals.find((p) => p.portal === "foundit")).toEqual(bundled.portals.find((p) => p.portal === "foundit"));
  });
  it("replaces synonym lists per key and adds new keys", () => {
    const m = mergeRules(bundled, remote({ questionSynonyms: { notice_period: ["notice period"], joining_bonus: ["joining bonus"] } }));
    expect(m.questionSynonyms.notice_period).toEqual(["notice period"]);
    expect(m.questionSynonyms.joining_bonus).toEqual(["joining bonus"]);
    expect(m.questionSynonyms.expected_ctc).toEqual(bundled.questionSynonyms.expected_ctc);
  });
  it("sensitive phrases are a union: remote rules cannot make a question less sensitive", () => {
    const m = mergeRules(bundled, remote({ sensitiveQuestions: ["voter id"] }));
    expect(m.sensitiveQuestions).toEqual(expect.arrayContaining([...bundled.sensitiveQuestions!, "voter id"]));
    expect(mergeRules(bundled, remote({ sensitiveQuestions: [] })).sensitiveQuestions).toEqual(bundled.sensitiveQuestions);
  });
  it("does not mutate the bundled rules", () => {
    const before = JSON.stringify(bundled);
    mergeRules(bundled, remote({ atsHosts: [{ system: "lever", pattern: "x$" }], questionSynonyms: { notice_period: ["x"] } }));
    expect(JSON.stringify(bundled)).toBe(before);
  });
  it("accepts the remote bundle as raw JSON text", () => {
    expect(mergeRules(bundled, JSON.stringify(minimal())).version).toBe("2026.12.01-2");
  });
});
