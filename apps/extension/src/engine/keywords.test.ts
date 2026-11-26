import { describe, expect, it } from "vitest";
import { MAX_TERMS, cleanTerms, countHits, findKeywordHits, keywordRegex, prepareTerms, termPattern } from "./keywords";

/** The matched substrings of `text` for one term list. */
const found = (text: string, matched: string[], missing: string[] = []) =>
  findKeywordHits(text, prepareTerms(matched, missing)).map((h) => text.slice(h.start, h.end));

describe("whole-word, case-insensitive matching", () => {
  const cases: Array<[string, string, string[], string[]]> = [
    ["plain word", "We use Python daily.", ["Python"], ["Python"]],
    ["case-insensitive", "we use PYTHON and python", ["Python"], ["PYTHON", "python"]],
    ["not inside a longer word", "Pythonic code", ["Python"], []],
    ["Java is not JavaScript", "JavaScript and TypeScript", ["Java"], []],
    ["Java before a comma", "Java, Kotlin", ["Java"], ["Java"]],
    ["Java with a hyphen suffix", "Java-based services", ["Java"], ["Java"]],
    ["C++ matches", "Strong C++ skills", ["C++"], ["C++"]],
    ["C++ at sentence end", "We write C++.", ["C++"], ["C++"]],
    ["C++ in parentheses", "(C++, Rust)", ["C++"], ["C++"]],
    ["C does not match inside C++", "C++ only", ["C"], []],
    ["C does not match inside C#", "C# only", ["C"], []],
    ["C alone matches", "C and Go", ["C"], ["C"]],
    ["C# matches", "C#/.NET stack", ["C#"], ["C#"]],
    ["Node.js matches", "APIs in Node.js and Go", ["Node.js"], ["Node.js"]],
    ["Node.js before a full stop", "We use Node.js.", ["Node.js"], ["Node.js"]],
    ["Node.js is case-insensitive", "NODE.JS services", ["Node.js"], ["NODE.JS"]],
    ["Node.js not inside Node.jsx", "Node.jsx files", ["Node.js"], []],
    ["dot is literal (Node.js does not match Nodexjs)", "Nodexjs", ["Node.js"], []],
    ["CI/CD matches", "Own the CI/CD pipeline", ["CI/CD"], ["CI/CD"]],
    ["CI/CD lower case", "ci/cd experience", ["CI/CD"], ["ci/cd"]],
    ["CI does not match inside CI/CD's neighbours only", "CICD", ["CI/CD"], []],
    [".NET matches on its own", "Experience with .NET Core", [".NET"], [".NET"]],
    [".NET not inside ASP.NET", "ASP.NET MVC", [".NET"], []],
    ["multi-word term", "Hands-on machine learning work", ["machine learning"], ["machine learning"]],
    ["multi-word across a line break", "machine\nlearning", ["machine learning"], ["machine\nlearning"]],
    ["multi-word with a hyphen in the text", "front-end engineers", ["front end"], ["front-end"]],
    ["hyphenated term matches spaced text", "front end engineers", ["front-end"], ["front end"]],
    ["non-breaking space", "machine learning", ["machine learning"], ["machine learning"]],
    ["regex metacharacters are literal", "Use (a|b) syntax? no", ["a|b"], ["a|b"]],
    ["accented word", "Expérience en Python requise", ["Expérience"], ["Expérience"]],
    ["word boundary with accents", "Développeur", ["Dével"], []],
    ["digits count as word characters", "Python3 and Python 3", ["Python"], ["Python"]],
    ["underscore counts as a word character", "snake_case", ["snake"], []],
    ["several hits", "Go, Go and more Go", ["Go"], ["Go", "Go", "Go"]],
    ["longest term wins at the same spot", "machine learning and learning", ["learning", "machine learning"], ["machine learning", "learning"]],
    ["slash-separated list", "Kubernetes/Terraform", ["Kubernetes", "Terraform"], ["Kubernetes", "Terraform"]],
    ["no terms, no hits", "anything", [], []],
    ["empty text", "", ["Go"], []],
  ];
  it.each(cases)("%s", (_n, text, terms, want) => expect(found(text, terms)).toEqual(want));
});

describe("matched and missing groups", () => {
  it("labels each hit with its group", () => {
    const hits = findKeywordHits("Python and Rust", prepareTerms(["Python"], ["Rust"]));
    expect(hits.map((h) => [h.term, h.group])).toEqual([["Python", "matched"], ["Rust", "missing"]]);
    expect(countHits(hits)).toEqual({ matchedHits: 1, missingHits: 1 });
  });
  it("a term in both lists counts as matched", () => {
    const terms = prepareTerms(["SQL"], ["sql", "Docker"]);
    expect(terms.filter((t) => t.term.toLowerCase() === "sql")).toEqual([{ term: "SQL", group: "matched" }]);
  });
  it("hits do not overlap", () => {
    const hits = findKeywordHits("CI/CD and CI", prepareTerms(["CI/CD"], ["CI"]));
    expect(hits.map((h) => h.term)).toEqual(["CI/CD", "CI"]);
    for (let i = 1; i < hits.length; i += 1) expect(hits[i].start).toBeGreaterThanOrEqual(hits[i - 1].end);
  });
  it("counts are zero without hits", () => expect(countHits([])).toEqual({ matchedHits: 0, missingHits: 0 }));
  it("a reused regex starts from the beginning each time", () => {
    const terms = prepareTerms(["Go"], []);
    const re = keywordRegex(terms)!;
    expect(findKeywordHits("Go Go", terms, re)).toHaveLength(2);
    expect(findKeywordHits("Go", terms, re)).toHaveLength(1);
  });
});

describe("cleanTerms", () => {
  const cases: Array<[string, unknown, string[]]> = [
    ["trims and squashes", ["  machine   learning "], ["machine learning"]],
    ["dedupes case-insensitively, keeps the first", ["SQL", "sql", "Sql"], ["SQL"]],
    ["treats hyphen and space as the same", ["front-end", "front end"], ["front-end"]],
    ["drops non-strings", ["Go", 4, null, { a: 1 }], ["Go"]],
    ["drops empty and symbol-only terms", ["", "   ", "++", "/"], []],
    ["drops over-long terms", ["x".repeat(61), "Go"], ["Go"]],
    ["not an array", "Go", []],
  ];
  it.each(cases)("%s", (_n, raw, want) => expect(cleanTerms(raw)).toEqual(want));
  it("caps the number of terms", () => expect(cleanTerms(Array.from({ length: 200 }, (_, i) => `term${i}`))).toHaveLength(MAX_TERMS));
});

describe("termPattern", () => {
  it("compiles for awkward terms", () => {
    for (const t of ["C++", "C#", ".NET", "Node.js", "CI/CD", "a|b", "(x)", "$money", "[tag]", "R&D", "back\\slash"]) {
      expect(() => new RegExp(termPattern(t), "giu")).not.toThrow();
    }
  });
  it("prepareTerms sorts longest first", () => {
    expect(prepareTerms(["Go", "Kubernetes", "SQL"], []).map((t) => t.term)).toEqual(["Kubernetes", "SQL", "Go"]);
  });
});
