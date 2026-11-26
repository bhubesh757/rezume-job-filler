// Country answer sets (#4): job location → country, default sets, injected storage, and country-first answer lookup.
import { describe, expect, it } from "vitest";
import {
  COUNTRY_SETS_KEY, countryFromLocation, countryQuestions, defaultCountrySet, findAnswerWithCountry, findCountryAnswer, getCountrySet, getCountrySets,
  phoneCodeFor, saveCountrySet, setCountryAnswer, type CountrySets, type SetsStorage,
} from "./countrySets";
import { mapFields, type SavedAnswer, type ScannedField } from "./chrome-api";
import { meaningKey } from "./corrections";
import { createSampleProfile } from "../resume/storage";

const memory = (): SetsStorage & { data: Record<string, unknown> } => {
  const data: Record<string, unknown> = {};
  return { data, async get(k) { return k in data ? { [k]: structuredClone(data[k]) } : {}; }, async set(items) { Object.assign(data, structuredClone(items)); } };
};
const NOW = "2026-11-26T00:00:00.000Z";

describe("countryFromLocation", () => {
  it.each<[string, string | undefined]>([
    // India
    ["Bangalore, India", "IN"], ["Bengaluru", "IN"], ["Hyderabad", "IN"], ["Remote - India", "IN"], ["Pune, MH", "IN"],
    ["Gurugram, Haryana", "IN"], ["Noida, Uttar Pradesh, India", "IN"], ["Chennai, TN", "IN"], ["Mumbai (Hybrid)", "IN"], ["New Delhi", "IN"],
    ["Kochi, Kerala", "IN"], ["Hybrid - Gurgaon", "IN"], ["Bengaluru, Karnataka, IN", "IN"], ["Remote (India)", "IN"], ["Work from home, Bharat", "IN"],
    // United States
    ["Austin, TX", "US"], ["San Francisco, CA", "US"], ["New York, NY 10001", "US"], ["Remote (US)", "US"], ["Seattle, WA", "US"],
    ["Nashville, TN", "US"], ["Indianapolis, IN", "US"], ["United States", "US"], ["Remote - USA", "US"], ["Boston, Massachusetts", "US"], ["US Remote", "US"],
    // United Kingdom
    ["London, UK", "GB"], ["Manchester, England", "GB"], ["Edinburgh, Scotland", "GB"], ["Remote, United Kingdom", "GB"], ["Perth, Scotland", "GB"],
    // Germany
    ["Berlin, Germany", "DE"], ["München", "DE"], ["Munich, Bavaria", "DE"], ["Berlin, DE", "DE"], ["Köln", "DE"],
    // Singapore, UAE
    ["Singapore", "SG"], ["Dubai, UAE", "AE"], ["Abu Dhabi", "AE"], ["Remote - United Arab Emirates", "AE"],
    // Canada, Australia
    ["Toronto, ON", "CA"], ["Vancouver, BC", "CA"], ["London, Ontario", "CA"], ["Montréal, Québec", "CA"], ["Toronto, CA", "CA"],
    ["Sydney NSW 2000", "AU"], ["Melbourne, Victoria", "AU"], ["Perth, WA", "AU"], ["Brisbane, Queensland, Australia", "AU"], ["Sydney, New South Wales", "AU"],
    // unsure
    ["Remote", undefined], ["", undefined], ["Anywhere", undefined], ["India or United States", undefined], ["Remote, IN", undefined],
    ["Hybrid", undefined], ["Vancouver, WA", undefined], ["Indiana Jones Street", "US"], ["Latin America", undefined], ["Wilmington, DE", undefined],
  ])("%j → %s", (text, iso) => {
    expect(countryFromLocation(text)).toBe(iso);
  });

  it("handles null and undefined", () => {
    expect(countryFromLocation(undefined)).toBeUndefined();
    expect(countryFromLocation(null)).toBeUndefined();
  });
});

describe("default sets", () => {
  it("India: +91, notice period, current and expected CTC in LPA, work authorisation in India; all answers blank", () => {
    const set = defaultCountrySet("in", NOW);
    expect(set.country).toBe("IN");
    expect(set.phoneCode).toBe("+91");
    expect(set.updatedAt).toBe(NOW);
    const questions = countryQuestions("IN").map((q) => q.question);
    expect(questions).toEqual(expect.arrayContaining(["Notice period", "Current CTC (LPA)", "Expected CTC (LPA)", "Are you authorised to work in India?"]));
    expect(Object.values(set.answers).every((a) => a === "")).toBe(true);
    expect(Object.keys(set.answers)).toContain(meaningKey("Current CTC (LPA)"));
  });

  it.each([["US", "+1"], ["GB", "+44"], ["DE", "+49"], ["SG", "+65"], ["AE", "+971"], ["CA", "+1"], ["AU", "+61"], ["ZZ", ""]])("%s phone code %s", (c, code) => {
    expect(phoneCodeFor(c)).toBe(code);
    expect(defaultCountrySet(c, NOW).phoneCode).toBe(code);
  });

  it("other countries get a generic set", () => {
    expect(countryQuestions("BR").map((q) => q.question)).toEqual(["Notice period", "Expected salary", "Willing to relocate"]);
  });

  it("setCountryAnswer stores by meaning key and never mutates", () => {
    const set = defaultCountrySet("IN", NOW);
    const next = setCountryAnswer(set, "What is your notice period?", " 30 days ", "2026-11-27T00:00:00.000Z");
    expect(next.answers[meaningKey("Notice period")]).toBe("30 days");
    expect(set.answers[meaningKey("Notice period")]).toBe("");
    expect(next.updatedAt).toBe("2026-11-27T00:00:00.000Z");
  });
});

describe("storage (injected)", () => {
  it("save then get round-trips under COUNTRY_SETS_KEY", async () => {
    const storage = memory();
    const set = setCountryAnswer(defaultCountrySet("IN", NOW), "Notice period", "Immediate", NOW);
    await saveCountrySet(storage, set);
    expect(Object.keys(storage.data)).toEqual([COUNTRY_SETS_KEY]);
    expect((await getCountrySets(storage)).IN).toEqual(set);
    expect(await getCountrySet(storage, "in")).toEqual(set);
  });

  it("missing set falls back to the default; malformed entries are dropped", async () => {
    const storage = memory();
    storage.data[COUNTRY_SETS_KEY] = { IN: { country: "IN", phoneCode: "+91", answers: { notice: 30 }, updatedAt: NOW }, US: "bad" };
    expect(await getCountrySets(storage)).toEqual({});
    expect((await getCountrySet(storage, "US")).phoneCode).toBe("+1");
  });

  it("refuses to save an invalid set", async () => {
    await expect(saveCountrySet(memory(), { country: "India", phoneCode: "+91", answers: {}, updatedAt: NOW })).rejects.toThrow();
  });

  it("a storage error reads as no sets", async () => {
    const broken: SetsStorage = { get: async () => { throw new Error("x"); }, set: async () => undefined };
    expect(await getCountrySets(broken)).toEqual({});
  });
});

describe("country-first answer lookup", () => {
  const india = setCountryAnswer(setCountryAnswer(setCountryAnswer(defaultCountrySet("IN", NOW), "Notice period", "30 days", NOW), "Expected CTC (LPA)", "18", NOW), "Are you authorised to work in India?", "Yes", NOW);
  const us = setCountryAnswer(defaultCountrySet("US", NOW), "Desired salary (USD per year)", "140000", NOW);
  const sets: CountrySets = { IN: india, US: us };
  const generic: SavedAnswer[] = [
    { id: "g1", question: "What is your notice period?", answer: "2 months", updatedAt: NOW },
    { id: "g2", question: "How did you hear about us?", answer: "LinkedIn", updatedAt: NOW },
  ];

  it("a country-specific answer wins over a generic one for the same meaning", () => {
    const hit = findAnswerWithCountry(generic, "Notice period?", { sets, country: "IN" });
    expect(hit?.answer.answer).toBe("30 days");
    expect(hit?.country).toBe("IN");
  });

  it("without a country (or for another country) the generic answer is used", () => {
    expect(findAnswerWithCountry(generic, "Notice period?", undefined)?.answer.answer).toBe("2 months");
    expect(findAnswerWithCountry(generic, "Notice period?", { sets, country: "US" })?.answer.answer).toBe("2 months");
  });

  it("unrelated questions still use generic saved answers", () => {
    expect(findAnswerWithCountry(generic, "How did you hear about this job?", { sets, country: "IN" })?.answer.id).toBe("g2");
  });

  it("expected CTC matches the LPA answer; current CTC (blank) does not", () => {
    expect(findCountryAnswer({ sets, country: "IN" }, "What is your expected CTC?")?.answer.answer).toBe("18");
    expect(findCountryAnswer({ sets, country: "IN" }, "Current CTC")).toBeUndefined();
  });

  it("sensitive questions (work authorisation) need a standing consent", () => {
    expect(findCountryAnswer({ sets, country: "IN" }, "Are you authorised to work in India?")).toBeUndefined();
    expect(findCountryAnswer({ sets, country: "IN", allowSensitive: true }, "Are you authorised to work in India?")?.answer.answer).toBe("Yes");
  });

  it("mapFields uses the country answer when given a country context", () => {
    const field = { id: "f1", label: "Notice period", question: "Notice period", kind: "text", inputType: "text", required: true } as unknown as ScannedField;
    const withCountry = mapFields([field], createSampleProfile(), generic, { sets, country: "IN" });
    expect(withCountry.candidates.find((c) => c.fieldId === "f1")?.value).toBe("30 days");
    const without = mapFields([field], createSampleProfile(), generic);
    expect(without.candidates.find((c) => c.fieldId === "f1")?.value).toBe("2 months");
  });
});
