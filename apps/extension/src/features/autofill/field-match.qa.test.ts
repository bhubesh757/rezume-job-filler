// Regression table for field matching (acceptance area 3): which label maps to which profile fact, what is
// never suggested, and the reason each skipped field gives. Fictional profile from __regression__/qa-data.ts.
import { describe, expect, it } from "vitest";
import { classifyField, flattenProfile, isSensitiveField, mapFields, MISSING_PREFIX, yearsOfExperience } from "./chrome-api.ts";
import { qaProfile, sf } from "../../__regression__/qa-data.ts";

const candidateFor = (label: string, inputType = "text", extra: Record<string, unknown> = {}, profile = qaProfile()) => {
  const field = sf({ id: "f1", label, inputType, ...extra } as Parameters<typeof sf>[0]);
  return mapFields([field], profile).candidates[0];
};

describe("field matching: labels map to the right profile fact", () => {
  it.each([
    ["Email address", "email", "riley.quinn@example.test"],
    ["Mobile number", "tel", "+1 555 010 0199"],
    ["Cell phone", "tel", "+1 555 010 0199"],
    ["Telephone", "tel", "+1 555 010 0199"],
    ["Given name", "text", "Riley"],
    ["Surname", "text", "Quinn"],
    ["Full name", "text", "Riley Ann Quinn"],
    ["Headline", "text", "Platform Engineer"],
    ["Job title", "text", "Staff Engineer"],
    ["Current company", "text", "Northwind Labs"],
    ["Company name", "text", "Northwind Labs"],
    ["School name", "text", "Riverbend University"],
    ["Field of study", "text", "Computer Science"],
    ["Graduation year", "text", "2018"],
    ["GPA", "text", "3.7/4.0"],
    ["LinkedIn profile", "url", "https://www.linkedin.com/in/riley-quinn-example"],
    ["GitHub", "url", "https://github.com/riley-quinn-example"],
    ["Personal website", "url", "https://riley.example.test"],
    ["City", "text", "Portland"],
  ])("%j (%s) is suggested as %j", (label, inputType, value) => {
    const c = candidateFor(label, inputType);
    expect(c?.value).toBe(value);
    expect(c?.source).toBe("profile");
  });

  it("a skills box is filled from the profile skill names", () => {
    expect(candidateFor("Skills", "textarea", { kind: "textarea" })?.value).toBe("Go, Kubernetes");
  });

  it("a summary box is filled from the profile summary", () => {
    expect(candidateFor("Professional summary", "textarea", { kind: "textarea" })?.value).toBe("Platform engineer who builds reliable data services.");
  });

  it("a state select is matched by the state abbreviation in the location", () => {
    const field = sf({ id: "st", label: "State", inputType: "select", options: ["Ohio", "Oregon", "Texas"] });
    expect(mapFields([field], qaProfile()).candidates[0]).toMatchObject({ value: "Oregon", factKey: "region" });
  });
});

describe("field matching: look-alike labels that must not map to a profile fact", () => {
  it.each([
    ["Preferred first name"],
    ["Full name of your reference"],
    ["Emergency contact phone"],
    ["Phone extension"],
    ["Fax number"],
    ["Desired job title"],
    ["Company website"],
    ["Email of your manager"],
    ["Preferred work location"],
    ["Middle name"],
  ])("%j gets no suggestion", (label) => {
    expect(candidateFor(label, "text")).toBeUndefined();
  });

  it("a reference's phone number is not the applicant's phone", () => {
    const field = sf({ id: "r", label: "Phone", inputType: "tel", context: "Professional references" });
    expect(mapFields([field], qaProfile()).candidates).toEqual([]);
  });

  it("a school name inside a references section is not treated as the applicant's school", () => {
    const field = sf({ id: "r", label: "Full name", inputType: "text", context: "References" });
    expect(mapFields([field], qaProfile()).candidates).toEqual([]);
  });
});

describe("field matching: sensitive questions are never suggested", () => {
  it.each([
    ["Password"],
    ["Social Security number"],
    ["Passport number"],
    ["Bank account number"],
    ["Credit card number"],
    ["Gender"],
    ["Race / ethnicity"],
    ["Veteran status"],
    ["Disability status"],
    ["Are you legally authorized to work in the US?"],
    ["Will you now or in the future require visa sponsorship?"],
    ["Date of birth"],
    ["I agree to the privacy policy"],
    ["Current salary"],
    ["Consent to receive email from recruiters"],
    ["Prove you are human (captcha)"],
  ])("%j is excluded with the sensitive reason", (label) => {
    const field = sf({ id: "s1", label, inputType: "text" });
    const result = mapFields([field], qaProfile());
    expect(result.candidates).toEqual([]);
    expect(result.skipped).toEqual([{ fieldId: "s1", reason: expect.stringMatching(/^Sensitive, legal/) }]);
  });

  it("a sensitive field that already holds a value is still not a candidate", () => {
    const field = sf({ id: "s2", label: "Passport number", inputType: "text", hasValue: true });
    expect(mapFields([field], qaProfile()).candidates).toEqual([]);
  });

  it.each([
    ["Password", true],
    ["SSN", true],
    ["Passport country", true],
    ["Routing number", true],
    ["Authorized to work", true],
    ["Email address", false],
    ["Phone", false],
    ["Years of experience", false],
    ["Notice period", false],
    ["Message", false],
    ["Language", false],
    ["Stage of career", false],
    ["Agency name", false],
    ["LinkedIn profile", false],
    ["Current job title", false],
    ["Current employer", false],
  ])("isSensitiveField(%j) is %s", (label, sensitive) => {
    expect(isSensitiveField(sf({ id: "x", label }))).toBe(sensitive);
  });
});

describe("field matching: known defects (expected to fail until fixed)", () => {
  it("fixed (was a defect): 'Phone country code' must not be filled with the full phone number", () => {
    // Repro: mapFields([{id:"c", label:"Phone country code", inputType:"text"}], profile).candidates[0].value
    // is "+1 555 010 0199". The phone rule's exclusion for code fields is anchored to the start of the label.
    expect(candidateFor("Phone country code", "text")).toBeUndefined();
  });
});

describe("field matching: why a field is skipped", () => {
  it("names the missing profile fact when the profile is empty for it", () => {
    const profile = qaProfile({ contact: { fullName: "Riley Ann Quinn", links: [] } });
    const result = mapFields([sf({ id: "w", label: "Personal website", inputType: "url" })], profile);
    expect(result.skipped).toEqual([{ fieldId: "w", reason: `${MISSING_PREFIX}website` }]);
  });

  it.each([
    ["Street address", "street address"],
    ["Zip code", "postal code"],
  ])("%j says the profile has no %s", (label, fact) => {
    const result = mapFields([sf({ id: "m", label })], qaProfile());
    expect(result.skipped[0].reason).toBe(`${MISSING_PREFIX}${fact}`);
  });

  it("explains that the page's choices do not include the profile value", () => {
    const field = sf({ id: "st", label: "State", inputType: "select", options: ["Ohio", "Maine"] });
    const result = mapFields([field], qaProfile());
    expect(result.candidates).toEqual([]);
    expect(result.skipped[0].reason).toBe("No choice on the page matches your state / region “OR”");
  });

  it("an unknown question with no rule gets the generic reason", () => {
    const result = mapFields([sf({ id: "u", label: "Describe a time you led a migration" , inputType: "textarea" })], qaProfile());
    expect(result.skipped[0].reason).toBe("No confident match to a profile fact");
  });

  it("a field that already holds a value is offered but not selected", () => {
    const result = mapFields([sf({ id: "h", label: "Email", inputType: "email", hasValue: true, autocomplete: "email" })], qaProfile());
    expect(result.candidates[0]).toMatchObject({ selected: false });
    expect(result.candidates[0].reason).toMatch(/already contains a value/);
  });

  it("every field lands in exactly one of candidates or skipped", () => {
    const fields = [
      sf({ id: "a", label: "Email", inputType: "email" }),
      sf({ id: "b", label: "Password" }),
      sf({ id: "c", label: "Street address" }),
      sf({ id: "d", label: "Favourite colour" }),
      sf({ id: "e", label: "Mobile number", inputType: "tel", hasValue: true }),
    ];
    const result = mapFields(fields, qaProfile());
    const used = [...result.candidates.map((c) => c.fieldId), ...result.skipped.map((s) => s.fieldId)];
    expect(used.sort()).toEqual(fields.map((f) => f.id).sort());
    expect(new Set(used).size).toBe(used.length);
  });
});

describe("field matching: classifyField confidence", () => {
  it.each([
    [{ label: "Email", inputType: "email", autocomplete: "email" }, "email", 0.99],
    [{ label: "Email", inputType: "email" }, "email", 0.95],
    [{ label: "Linked in", inputType: "text", name: "linkedin" }, "linkedin", 0.95],
    [{ label: "Website", inputType: "url", autocomplete: "url" }, "website", 0.82],
  ])("%j is %s with confidence %d", (partial, key, confidence) => {
    const result = classifyField(sf({ id: "c", ...partial } as Parameters<typeof sf>[0]));
    expect(result?.key).toBe(key);
    expect(result?.confidence).toBeCloseTo(confidence, 5);
  });

  it("a Name field inside an education section is treated as the school", () => {
    expect(classifyField(sf({ id: "n", label: "Name", context: "Education history" }))?.key).toBe("school");
  });
});

describe("profile facts (flattenProfile)", () => {
  const today = new Date("2026-11-22T00:00:00Z");

  it.each([
    ["Riley Ann Quinn", "Riley", "Quinn"],
    ["Cher", "Cher", ""],
    ["  Ana   Lopez  ", "Ana", "Lopez"],
  ])("name %j splits into first %j and last %j", (fullName, first, last) => {
    const facts = flattenProfile(qaProfile({ contact: { fullName, links: [] } }), today);
    expect(facts.firstName).toBe(first);
    expect(facts.lastName).toBe(last);
  });

  it.each([
    ["Portland, OR, United States", "Portland", "OR", "United States"],
    ["Austin, TX", "Austin", "TX", "United States"],
    ["Berlin, Germany", "Berlin", "", "Germany"],
    ["Toronto, ON, Canada", "Toronto", "ON", "Canada"],
    ["Portland", "Portland", "", ""],
    ["", "", "", ""],
  ])("location %j gives city %j, region %j, country %j", (location, city, region, country) => {
    const facts = flattenProfile(qaProfile({ contact: { fullName: "A B", location, links: [] } }), today);
    expect({ city: facts.city, region: facts.region, country: facts.country }).toEqual({ city, region, country });
  });

  it.each([
    ["GPA: 3.7/4.0", "3.7/4.0"],
    ["CGPA - 8.9", "8.9"],
    ["Grade point average 3.95 / 4", "3.95 / 4"],
    ["Dean's list", ""],
  ])("education details %j give gpa %j", (details, gpa) => {
    const facts = flattenProfile(qaProfile({ education: [{ id: "e", institution: "X", endDate: "2018-05", details }] }), today);
    expect(facts.gpa).toBe(gpa);
  });

  it.each([
    ["2018-05", "2018"],
    ["2021", "2021"],
    ["Present", ""],
  ])("graduation end date %j gives year %j", (endDate, year) => {
    const facts = flattenProfile(qaProfile({ education: [{ id: "e", institution: "X", endDate }] }), today);
    expect(facts.graduationYear).toBe(year);
  });

  it("the most recent education wins, not the first one listed", () => {
    const facts = flattenProfile(qaProfile({
      education: [
        { id: "old", institution: "Old College", endDate: "2014-06" },
        { id: "new", institution: "New University", endDate: "2020-06" },
      ],
    }), today);
    expect(facts.school).toBe("New University");
  });

  it("links are found by label or by URL host", () => {
    const facts = flattenProfile(qaProfile({
      contact: { fullName: "A B", links: [{ label: "Profile", url: "https://www.linkedin.com/in/ab" }, { label: "Portfolio", url: "https://github.com/ab" }] },
    }), today);
    expect(facts.linkedin).toBe("https://www.linkedin.com/in/ab");
    expect(facts.github).toBe("https://github.com/ab");
  });

  it("years of experience counts from role dates up to today", () => {
    const profile = qaProfile({
      experience: [
        { id: "a", title: "Engineer", employer: "A", startDate: "2018-01", endDate: "2021-12", bullets: [] },
        { id: "b", title: "Lead", employer: "B", startDate: "2022-01", current: true, bullets: [] },
      ],
    });
    expect(yearsOfExperience(profile, today)).toBe(8.8);
    expect(flattenProfile(profile, today).yearsExperience).toBe("8");
  });

  it("no dated roles means no years figure", () => {
    expect(flattenProfile(qaProfile({ experience: [] }), today).yearsExperience).toBe("");
  });

  it("skills are joined and the summary and headline are copied as they are", () => {
    const facts = flattenProfile(qaProfile(), today);
    expect(facts.skills).toBe("Go, Kubernetes");
    expect(facts.summary).toBe("Platform engineer who builds reliable data services.");
    expect(facts.headline).toBe("Platform Engineer");
    expect(facts.streetAddress).toBe("");
    expect(facts.postalCode).toBe("");
  });
});
