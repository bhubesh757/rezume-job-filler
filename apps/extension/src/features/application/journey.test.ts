import { describe, expect, it } from "vitest";
import { createSampleProfile } from "../resume/storage";
import { jobFit } from "./jobFit";
import { markSubmitted, postingKey, removeApplication, upsertApplication } from "./tracker";

const JD = `Site Reliability Engineer. Qualifications: 2-4 years in site reliability. Proficiency in Python or Go.
Experience with Linux, containers, Kubernetes and a major cloud platform. Experience with CI/CD and Terraform.
Working knowledge of monitoring and alerting. Familiarity with TypeScript and React is a plus. Accessibility awareness.`;

describe("jobFit", () => {
  it("counts skills the post names and which the profile shows", () => {
    const fit = jobFit(createSampleProfile(), JD);
    expect(fit.matched).toEqual(expect.arrayContaining(["TypeScript", "React", "Accessibility"]));
    expect(fit.missing).toEqual(expect.arrayContaining(["kubernetes", "terraform"]));
    expect(fit.total).toBe(fit.matched.length + fit.missing.length);
    expect(["good", "stretch", "strong"]).toContain(fit.level);
  });
  it("does not match parts of words", () => {
    const fit = jobFit(createSampleProfile(), "We value going the extra mile and good gopher energy. ".repeat(4));
    expect(fit.matched.concat(fit.missing)).not.toContain("go");
  });
  it("says unknown for tiny text", () => { expect(jobFit(createSampleProfile(), "Engineer").level).toBe("unknown"); });
});

describe("application tracker", () => {
  const t0 = new Date("2026-11-21T10:00:00Z");
  it("creates one entry per posting, ignoring query strings", () => {
    let list = upsertApplication([], { url: "https://jobs.example.test/role/42?src=li", title: "SRE", company: "Example" }, t0);
    list = upsertApplication(list, { url: "https://jobs.example.test/role/42#apply", title: "", company: "", filledCount: 5, resumeName: "SRE cut" }, t0);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "SRE", company: "Example", filledCount: 5, resumeName: "SRE cut", status: "in_progress" });
    expect(postingKey("https://Jobs.Example.test/role/42/")).toBe("jobs.example.test/role/42");
  });
  it("marks sent once and can remove", () => {
    let list = upsertApplication([], { url: "https://a.test/x", title: "A", company: "A" }, t0);
    list = markSubmitted(list, "https://a.test/x?done=1", t0);
    expect(list[0].status).toBe("submitted");
    expect(list[0].submittedAt).toBe(t0.toISOString());
    expect(removeApplication(list, list[0].id)).toHaveLength(0);
  });
});
