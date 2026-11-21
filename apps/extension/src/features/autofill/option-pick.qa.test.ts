// Regression table for fill-time dropdown matching (acceptance area 2). Synthetic option lists only.
import { describe, expect, it } from "vitest";
import { inferChoiceKey, pickOption, searchTerms, type ChoiceKey } from "./option-pick.ts";

/** The chosen option text, or the raw PickResult when nothing (or an ambiguity) was returned. */
const choose = (texts: string[], value: string, key?: ChoiceKey) => {
  const r = pickOption(texts, value, key);
  return r && "index" in r ? texts[r.index] : r;
};

describe("option picking: exact and case/whitespace variants", () => {
  it.each([
    ["Canada", ["Mexico", "Canada", "Chile"], "Canada"],
    ["canada", ["Mexico", "Canada", "Chile"], "Canada"],
    ["  CANADA  ", ["Mexico", "Canada", "Chile"], "Canada"],
    ["Mexico", ["  Mexico ", "Brazil"], "  Mexico "],
    ["New  Zealand", ["Australia", "New Zealand"], "New Zealand"],
    ["Bachelor’s Degree", ["Bachelor's Degree", "Master's Degree"], "Bachelor's Degree"],
    ["Côte d’Ivoire", ["Côte d'Ivoire", "Ghana"], "Côte d'Ivoire"],
    ["Prefer not to say", ["Yes", "Prefer not to say"], "Prefer not to say"],
  ])("exact or normalised match: %j among %j gives %j", (value, options, expected) => {
    expect(choose(options, value)).toBe(expected);
  });

  it("returns the first of two identical labels (duplicates are not ambiguous)", () => {
    expect(choose(["Canada", "Canada"], "Canada")).toBe("Canada");
    expect(choose(["Yes", "No", "Yes"], "yes")).toBe("Yes");
  });

  it.each([
    ["", ["Canada"]],
    ["   ", ["Canada"]],
    ["Canada", []],
  ])("nothing to match gives no result (value %j, %j options)", (value, options) => {
    expect(pickOption(options, value)).toBeUndefined();
  });
});

describe("option picking: country equivalences", () => {
  it.each([
    ["USA", ["Canada", "United States of America"], "United States of America"],
    ["U.S.A.", ["Canada", "United States of America"], "United States of America"],
    ["United States", ["United States Minor Outlying Islands", "United States of America"], "United States of America"],
    ["UK", ["France", "United Kingdom"], "United Kingdom"],
    ["Great Britain", ["France", "United Kingdom"], "United Kingdom"],
    ["Deutschland", ["Germany", "Austria"], "Germany"],
    ["Holland", ["Belgium", "Netherlands"], "Netherlands"],
    ["Korea, Republic of", ["North Korea", "South Korea"], "South Korea"],
    ["UAE", ["Oman", "United Arab Emirates"], "United Arab Emirates"],
    ["Bharat", ["Pakistan", "India"], "India"],
  ])("%j is the same country as %j", (value, options, expected) => {
    expect(choose(options, value, "country")).toBe(expected);
  });

  it.each([
    ["Austria", ["Australia", "Germany"]],
    ["Canada", ["Canadian Samoa", "Mexico"]],
  ])("%j must not match a similar-looking country %j", (value, options) => {
    expect(choose(options, value, "country")).toBeUndefined();
  });

  it("does not turn a country synonym into a different country when the family is absent", () => {
    expect(choose(["Germany", "Austria"], "UK", "country")).toBeUndefined();
  });

  it("reports ambiguity for a bare partial country name instead of guessing", () => {
    // Never a pick: either no match or an explicit ambiguity is acceptable.
    const r = pickOption(["North Korea", "South Korea"], "Korea");
    expect(r === undefined || !("index" in r)).toBe(true);
  });
});

describe("option picking: US state equivalences", () => {
  it.each([
    ["TX", ["Tennessee", "Texas"], "Texas"],
    ["tx", ["Texas", "Tennessee"], "Texas"],
    ["Texas", ["TX", "Tennessee"], "TX"],
    ["CA", ["California", "Colorado"], "California"],
    ["New York", ["NY", "NJ"], "NY"],
    ["DC", ["Maryland", "District of Columbia"], "District of Columbia"],
    ["Washington", ["WA", "Wisconsin"], "WA"],
  ])("state %j selects %j", (value, options, expected) => {
    expect(choose(options, value, "region")).toBe(expected);
  });

  it.each([
    ["Georgia", ["Gabon", "Ghana"]],
    ["Maine", ["Mainz", "Malta"]],
    ["Virginia", ["Vermont", "Victoria"]],
  ])("state %j is not guessed from %j", (value, options) => {
    expect(choose(options, value, "region")).toBeUndefined();
  });

  it("fixed (was a defect): 'Virginia' is loosely matched to 'West Virginia' when Virginia is not offered", () => {
    // Repro: pickOption(["West Virginia", "Oregon"], "Virginia", "region") returns "West Virginia" via the
    // unique "contains" fallback. A different state must never be chosen.
    expect(choose(["West Virginia", "Oregon"], "Virginia", "region")).toBeUndefined();
  });
});

describe("option picking: degree levels", () => {
  it.each([
    ["Bachelor of Science", ["Associate's Degree", "Bachelor's Degree", "Master's Degree"], "Bachelor's Degree"],
    ["Master's", ["Bachelor's Degree", "Master's Degree"], "Master's Degree"],
    ["MBA", ["Bachelor's", "MBA"], "MBA"],
    ["PhD", ["Master's Degree", "Doctorate (PhD)"], "Doctorate (PhD)"],
    ["Ph.D. in Physics", ["Master's", "Doctorate"], "Doctorate"],
    ["B.Sc.", ["High School Diploma", "B.Sc. (Hons)"], "B.Sc. (Hons)"],
    ["Associate degree", ["Associate's Degree", "High School Diploma"], "Associate's Degree"],
    ["GED", ["High School Diploma or GED", "Bachelor's"], "High School Diploma or GED"],
    ["High school diploma", ["Bachelor's", "High School Diploma"], "High School Diploma"],
  ])("%j resolves to the single %j level choice", (value, options, expected) => {
    expect(choose(options, value, "degree")).toBe(expected);
  });

  it.each([
    ["Bachelor of Science", ["Bachelor of Arts", "Bachelor of Engineering"]],
    ["Master's", ["Master of Arts", "Master of Science"]],
  ])("two same-level choices for %j are ambiguous, never guessed", (value, options) => {
    expect(pickOption(options, value, "degree")).toMatchObject({ ambiguous: expect.any(Array) });
  });

  it.each([
    ["Bachelor's", ["Master's Degree", "Doctorate"]],
    ["Master's", ["Bachelor's Degree", "Associate's Degree"]],
    ["Doctorate", ["Master's Degree", "Bachelor's Degree"]],
    ["High school diploma", ["Associate's Degree", "Bachelor's Degree"]],
  ])("%j must not become a different level from %j", (value, options) => {
    expect(choose(options, value, "degree")).toBeUndefined();
  });
});

describe("option picking: years of experience ranges", () => {
  it.each([
    ["5", ["0-1", "2-4", "5-7", "8+"], "5-7"],
    ["8", ["0-1", "2-4", "5-7", "8+"], "8+"],
    ["10", ["0-1", "2-4", "5-7", "8+"], "8+"],
    ["0", ["Less than 1 year", "1-3 years"], "Less than 1 year"],
    ["1", ["Less than 2", "2-4"], "Less than 2"],
    ["3", ["Less than 2", "2-4", "5+"], "2-4"],
    ["6", ["0-5", "6-10"], "6-10"],
    ["5", ["5 years", "10 years"], "5 years"],
    ["4.5", ["3-4", "5-6"], undefined],
  ])("%j years falls in %j", (value, options, expected) => {
    expect(choose(options, value, "yearsExperience")).toBe(expected);
  });

  it("reports both ranges when a value sits on a shared boundary", () => {
    expect(pickOption(["3-5", "5-7"], "5", "yearsExperience")).toEqual({ ambiguous: ["3-5", "5-7"] });
  });

  it("caps the ambiguous list at four labels", () => {
    const options = ["Alpha East", "Alpha West", "Alpha North", "Alpha South", "Alpha Central"];
    const r = pickOption(options, "Alpha", undefined);
    expect(r).toEqual({ ambiguous: options.slice(0, 4) });
  });
});

describe("option picking: yes/no answers", () => {
  it.each([
    ["Yes", ["Yes, I will", "No"], "Yes, I will"],
    ["No, I do not", ["Yes", "No"], "No"],
    ["Yes", ["No", "Yes - authorised"], "Yes - authorised"],
    ["No", ["No", "Maybe"], "No"],
  ])("%j picks %j", (value, options, expected) => {
    expect(choose(options, value)).toBe(expected);
  });

  it("does not match a yes-looking word that means something else", () => {
    const r = pickOption(["Nothing", "Not applicable"], "No");
    expect(r === undefined || !("index" in r)).toBe(true);
    expect(choose(["Nope"], "Yes")).toBeUndefined();
  });
});

describe("option picking: former defects (regression guards)", () => {
  // Each case was a real wrong guess the matcher made before v0.8; they now guard against regressions.
  it("fixed (was a defect): 'Niger' is not Nigeria (a prefix of another country name)", () => {
    expect(choose(["Nigeria", "Chad"], "Niger", "country")).toBeUndefined();
  });
  it("fixed (was a defect): 'India' is not Indiana (a prefix of a US state name)", () => {
    expect(choose(["Indiana", "Iowa"], "India", "country")).toBeUndefined();
  });
  it("fixed (was a defect): 'Guinea' is not Equatorial Guinea (a suffix-sharing country name)", () => {
    expect(choose(["Equatorial Guinea", "Ghana"], "Guinea", "country")).toBeUndefined();
  });
  it("fixed (was a defect): 'Male' is not Female (a substring of another option)", () => {
    expect(choose(["Female", "Prefer not to say"], "Male")).toBeUndefined();
  });
});

describe("option picking: similar but different meaning must not match", () => {
  it.each([
    ["Bachelor's", ["Master's Degree"]],
    ["Master's", ["Bachelor's Degree"]],
    ["Remote", ["Hybrid", "On-site"]],
    ["Hybrid", ["Remote only", "On-site"]],
    ["On-site", ["Remote", "Hybrid"]],
    ["Senior", ["Junior", "Principal"]],
    ["Junior", ["Senior Engineer"]],
    ["Austria", ["Australia"]],
    ["Austria", ["Australia", "Hungary"]],
    ["Expected salary", ["Current salary"]],
    ["Full-time", ["Part-time"]],
    ["Male", ["Prefer not to say"]],
    ["Associate", ["Bachelor's Degree"]],
  ])("%j is not chosen from %j", (value, options) => {
    expect(choose(options, value)).toBeUndefined();
  });

  it("a partial word shared by two options (Bachelor) is ambiguous, not chosen", () => {
    expect(pickOption(["Bachelor of Arts", "Bachelor of Science"], "Bachelor")).toEqual({ ambiguous: ["Bachelor of Arts", "Bachelor of Science"] });
  });

  it("an empty option list never matches", () => {
    expect(pickOption([], "Canada")).toBeUndefined();
  });
});

describe("option picking: disabled and placeholder labels", () => {
  it("a placeholder label can never be produced from an empty value", () => {
    expect(pickOption(["Select…", "Canada"], "")).toBeUndefined();
  });

  it("the caller removes disabled options; the remaining list is what gets matched", () => {
    // content.ts passes only enabled labels, so the only remaining option is the one picked.
    expect(choose(["Canada"], "Canada")).toBe("Canada");
    expect(pickOption([], "Canada")).toBeUndefined();
  });
});

describe("option picking: searchTerms and inferChoiceKey", () => {
  it.each([
    ["Canada", "country", ["Canada", ""]],
    ["   ", undefined, [""]],
    ["AI", undefined, ["AI", ""]],
    ["Python developer", undefined, ["Python developer", "Python", ""]],
  ])("searchTerms(%j, %j) lists what to type, most specific first", (value, key, expected) => {
    expect(searchTerms(value, key as ChoiceKey | undefined)).toEqual(expected);
  });

  it("country searches also try the common family names, without duplicates", () => {
    const terms = searchTerms("United States", "country");
    expect(terms).toEqual(expect.arrayContaining(["United States", "united states of america", "United"]));
    expect(new Set(terms).size).toBe(terms.length);
    expect(terms.at(-1)).toBe("");
  });

  it("region searches add the full state name for an abbreviation", () => {
    expect(searchTerms("TX", "region")).toEqual(["TX", "Texas", ""]);
  });

  it.each([
    ["Country", "country"],
    ["Country *", "country"],
    ["State or province", "region"],
    ["Province", "region"],
    ["Highest degree", "degree"],
    ["Education level", "degree"],
    ["Level of education", "degree"],
    ["Years of professional experience", "yearsExperience"],
    ["Experience level", "yearsExperience"],
    ["How many years of experience do you have in Python?", "yearsExperience"],
  ])("%j is a %j choice", (label, key) => {
    expect(inferChoiceKey(label)).toBe(key);
  });

  it.each([
    ["Citizenship country"],
    ["Phone country code"],
    ["Which United States state were you born in?"],
    ["Major"],
    ["Notice period"],
    ["Salary range"],
    ["Visa status"],
  ])("%j is not a choice kind autofill infers", (label) => {
    expect(inferChoiceKey(label)).toBeUndefined();
  });
});
