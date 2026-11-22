import { describe, expect, it } from "vitest";
import { inferChoiceKey, pickOption, searchTerms } from "./option-pick.ts";

const pick = (texts: string[], value: string, key?: Parameters<typeof pickOption>[2]) => {
  const r = pickOption(texts, value, key);
  return r && "index" in r ? texts[r.index] : r;
};

describe("pickOption (fill-time dropdown matching)", () => {
  it("prefers exact, then known equivalences", () => {
    expect(pick(["United States Minor Outlying Islands", "United States of America"], "United States", "country")).toBe("United States of America");
    expect(pick(["USA", "United States of America"], "United States", "country")).toBe("USA");
    expect(pick(["High School Diploma", "Associate's Degree", "Bachelor's Degree", "Master's Degree", "Doctorate"], "Bachelor of Science", "degree")).toBe("Bachelor's Degree");
    expect(pick(["Texas", "TX - other"], "TX", "region")).toBe("Texas");
    expect(pick(["0-1", "2-4", "5-7", "8+"], "7", "yearsExperience")).toBe("5-7");
    expect(pick(["Yes, I will", "No"], "Yes")).toBe("Yes, I will");
    expect(pick(["Canada", "Canada"], "Canada")).toBe("Canada");
  });
  it("reports ambiguity and refuses loose matches", () => {
    expect(pickOption(["United Kingdom", "United States of America"], "United")).toEqual({ ambiguous: ["United Kingdom", "United States of America"] });
    expect(pickOption(["Bachelor of Arts", "Bachelor of Engineering"], "Bachelor of Science", "degree")).toMatchObject({ ambiguous: expect.any(Array) });
    expect(pickOption(["Option A", "Option B"], "United States", "country")).toBeUndefined();
    expect(pickOption([], "x")).toBeUndefined();
  });
  it("infers the choice kind from a label and offers search terms", () => {
    expect(inferChoiceKey("Country *")).toBe("country");
    expect(inferChoiceKey("Country code")).toBeUndefined();
    expect(inferChoiceKey("Highest degree")).toBe("degree");
    expect(inferChoiceKey("Degree field / major")).toBeUndefined();
    expect(searchTerms("Bachelor of Science", "degree")).toEqual(["Bachelor of Science", "Bachelor", ""]);
    expect(searchTerms("United States", "country")[0]).toBe("United States");
    expect(searchTerms("United States", "country")).toContain("united states of america");
    expect(searchTerms("United States", "country").at(-1)).toBe("");
  });
});

describe("no meaning-changing partial matches (v0.8 QA defects)", () => {
  it("rejects prefixes and contains that are not at a word boundary or that add a qualifier", () => {
    expect(pickOption(["Nigeria", "Chad"], "Niger", "country")).toBeUndefined();
    expect(pickOption(["Indiana", "Iowa"], "India")).toBeUndefined();
    expect(pickOption(["Equatorial Guinea", "Ghana"], "Guinea", "country")).toBeUndefined();
    expect(pickOption(["Female", "Prefer not to say"], "Male")).toBeUndefined();
    expect(pickOption(["West Virginia", "Oregon"], "Virginia", "region")).toBeUndefined();
  });
  it("still accepts boundary prefixes and code-prefixed labels", () => {
    expect(pickOption(["Austin, TX", "Boston, MA"], "Austin")).toEqual({ index: 0 });
    expect(pickOption(["CA - Canada", "US - United States"], "Canada")).toEqual({ index: 0 });
  });
});

import { canonPlace } from "./option-pick";
describe("places with abbreviations", () => {
  it("matches state and country abbreviations, refusing ambiguity", () => {
    expect(canonPlace("Austin, TX, USA")).toBe("austin, texas, united states");
    const opts = ["Austin, Texas, United States", "Austin, Minnesota, United States", "Boston, Massachusetts, United States"];
    expect(pickOption(opts, "Austin, TX, United States")).toEqual({ index: 0 });
    expect(pickOption(opts, "Austin, MN")).toEqual({ index: 1 });
    expect(pickOption(["Portland, Oregon, United States", "Portland, Oregon, US"], "Portland, OR")).toEqual({ index: 0 });
    expect(pickOption(["Springfield, Illinois", "Springfield, Missouri"], "Springfield, United States")).toBeUndefined();
  });
});
