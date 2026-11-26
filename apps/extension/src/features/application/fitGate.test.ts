// jobFit with extracted JobSkills (synonym-aware) and the tailor gate (#3).
import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import { jobFit, profileHasSkill } from "./jobFit";
import { tailorDecision } from "./fitGate";
import { localJobSkills } from "./jobSkills";
import { qaProfile } from "../../__regression__/qa-data.ts";
import { TAILOR_THRESHOLD, type JobSkills } from "../journey/contracts";

const profileWith = (skills: string[], extra: Partial<ResumeProfile> = {}) => qaProfile({
  skills: skills.map((name, i) => ({ id: `s${i}`, sourceType: "user", confidence: "high", name })),
  experience: [], certifications: [], projects: [], ...extra,
});
const JD = "We run Kubernetes on AWS with Terraform, write Python and Go services, and build RAG features with LLMs. Kafka is a plus.";
const skillsOf = (...list: Array<[string, boolean?, string[]?]>): JobSkills => ({ skills: list.map(([name, required = true, aliases]) => (aliases ? { name, required, aliases } : { name, required })), source: "llm", cachedAt: "2026-11-26T00:00:00Z" });

describe("jobFit with extracted skills", () => {
  it("asked skills are the extracted ones; the profile alias 'k8s' counts for Kubernetes", () => {
    const fit = jobFit(profileWith(["k8s", "Python"]), JD, localJobSkills(JD));
    expect(fit.matched).toEqual(expect.arrayContaining(["k8s", "Python"]));
    expect(fit.missing).toEqual(expect.arrayContaining(["Amazon Web Services", "Terraform", "Go", "RAG", "Large language models", "Apache Kafka"]));
    expect(fit.total).toBe(8);
  });

  it("'LLMs' in an experience bullet counts for Large language models", () => {
    const profile = profileWith(["Python"], { experience: [{ id: "x", title: "Engineer", employer: "Acme", bullets: [{ id: "b", sourceType: "user", confidence: "high", text: "Shipped LLMs features with RAG", sourceFactIds: [] }] }] } as Partial<ResumeProfile>);
    const fit = jobFit(profile, JD, skillsOf(["Large language models"], ["RAG"], ["Python"]));
    expect(fit.matched).toEqual(["Large language models", "RAG", "Python"]);
    expect(fit.level).toBe("strong");
  });

  it("a profile that writes 'Golang' matches an asked 'Go'; 'go to' in the profile does not", () => {
    expect(jobFit(profileWith(["Golang"]), JD, skillsOf(["Go"], ["Rust"], ["Java"])).matched).toEqual(["Golang"]);
    const bullet = profileWith([], { summary: { id: "s", sourceType: "user", confidence: "high", text: "I go to meetups.", sourceFactIds: [] } } as Partial<ResumeProfile>);
    expect(jobFit(bullet, JD, skillsOf(["Go"], ["Rust"], ["Java"])).matched).toEqual([]);
  });

  it("LLM aliases are used for matching", () => {
    const fit = jobFit(profileWith(["Acme Flow"]), JD, skillsOf(["AcmeFlow Studio", true, ["Acme Flow"]], ["Python"], ["Go"]));
    expect(fit.matched).toEqual(["AcmeFlow Studio"]);
  });

  it("profile skills the vocabulary does not know are still checked against the text", () => {
    const fit = jobFit(profileWith(["Zephyr Scale"]), `${JD} Test management in Zephyr Scale.`, skillsOf(["Python"], ["Go"]));
    expect(fit.matched).toContain("Zephyr Scale");
  });

  it("without skills, jobFit keeps the v0.11 behaviour", () => {
    const fit = jobFit(profileWith(["Kubernetes"]), JD);
    expect(fit.missing).toContain("go");
    expect(fit.matched).toEqual(["Kubernetes"]);
  });

  it("empty extracted skills and a short description is 'unknown'", () => {
    expect(jobFit(profileWith(["Python"]), "Engineer", skillsOf())).toEqual({ matched: [], missing: [], total: 0, level: "unknown" });
  });

  it("profileHasSkill uses vocabulary aliases both ways", () => {
    expect(profileHasSkill("Built ReactJS apps", "React")).toBe(true);
    expect(profileHasSkill("Built React apps", "ReactJS")).toBe(true);
    expect(profileHasSkill("Reactive streams", "React")).toBe(false);
  });
});

describe("tailorDecision", () => {
  it("uses the contract threshold by default", () => {
    expect(TAILOR_THRESHOLD).toBe(0.6);
  });

  it.each([
    [{ matched: [], missing: [], total: 0 }, { tailor: false, reason: "no_description" }],
    [{ matched: ["a", "b", "c"], missing: ["d", "e"], total: 5 }, { tailor: false, reason: "fits" }],
    [{ matched: ["a", "b"], missing: ["c", "d", "e"], total: 5 }, { tailor: true, reason: "gaps", missing: ["c", "d", "e"] }],
    [{ matched: [], missing: ["x"], total: 1 }, { tailor: true, reason: "gaps", missing: ["x"] }],
    [{ matched: ["x"], missing: [], total: 1 }, { tailor: false, reason: "fits" }],
  ])("%j → %j", (fit, decision) => {
    expect(tailorDecision(fit)).toEqual(decision);
  });

  it("honours a custom threshold (and clamps silly ones)", () => {
    const fit = { matched: ["a", "b"], missing: ["c", "d", "e"], total: 5 };
    expect(tailorDecision(fit, 0.4)).toEqual({ tailor: false, reason: "fits" });
    expect(tailorDecision(fit, 0.9).tailor).toBe(true);
    expect(tailorDecision(fit, 5).tailor).toBe(true);
    expect(tailorDecision(fit, Number.NaN)).toEqual({ tailor: true, reason: "gaps", missing: ["c", "d", "e"] });
  });

  it("works end to end from a posting", () => {
    const decision = tailorDecision(jobFit(profileWith(["Python"]), JD, localJobSkills(JD)));
    expect(decision.tailor).toBe(true);
    expect(decision.tailor && decision.missing).toContain("Kubernetes");
  });

  it("does not mutate the fit's missing list", () => {
    const fit = { matched: [], missing: ["a"], total: 1 };
    const d = tailorDecision(fit);
    if (d.tailor) d.missing.push("b");
    expect(fit.missing).toEqual(["a"]);
  });
});
