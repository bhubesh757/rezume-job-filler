// Job fit (acceptance area 5): which posted skills the profile shows evidence of, and the fit level.
import { describe, expect, it } from "vitest";
import { FIT_LABEL, jobFit } from "./jobFit.ts";
import { qaProfile } from "../../__regression__/qa-data.ts";
import type { ResumeProfile } from "@rezume/contracts";

const pad = (text: string) => `${text} We work in a small, collaborative team and value clear writing, code review and steady delivery.`;

const profileWith = (skills: string[], extra: Partial<ResumeProfile> = {}) => qaProfile({
  skills: skills.map((name, i) => ({ id: `s${i}`, sourceType: "user", confidence: "high", name })),
  experience: [],
  certifications: [],
  projects: [],
  ...extra,
});

describe("jobFit: levels from the share of posted skills the profile covers", () => {
  it.each([
    [["Python", "Kubernetes", "Terraform", "AWS", "Docker"], ["Python", "Kubernetes", "Terraform", "AWS", "Docker"], "strong", 0],
    [["Python", "Kubernetes", "Terraform", "AWS"], ["Python", "Kubernetes", "Terraform"], "strong", 1],
    [["Python", "Kubernetes", "Terraform", "AWS", "Docker"], ["Python", "Kubernetes"], "good", 3],
    [["Python", "Kubernetes", "Terraform", "AWS", "Docker"], ["Python"], "stretch", 4],
    [["Python", "Kubernetes", "Terraform"], [], "stretch", 3],
  ])("posted %j, profile %j is %s", (posted, mine, level, missingCount) => {
    const result = jobFit(profileWith(mine), pad(`We need ${posted.join(", ")} experience.`));
    expect(result.level).toBe(level);
    expect(result.missing).toHaveLength(missingCount);
    expect(result.total).toBe(posted.length);
  });

  it("fewer than three recognised skills is 'not enough detail', whatever the profile holds", () => {
    const result = jobFit(profileWith(["Python", "Go", "Rust"]), pad("We need Python and Docker."));
    expect(result.total).toBeLessThan(3);
    expect(result.level).toBe("unknown");
  });

  it("a very short description is 'unknown' with nothing listed", () => {
    expect(jobFit(profileWith(["Python"]), "Python engineer")).toEqual({ matched: [], missing: [], total: 0, level: "unknown" });
  });

  it("FIT_LABEL has a plain-language label for every level", () => {
    expect(FIT_LABEL.strong).toBe("Strong fit");
    expect(FIT_LABEL.good).toBe("Good fit");
    expect(FIT_LABEL.stretch).toBe("A stretch");
    expect(FIT_LABEL.unknown).toBe("Not enough detail");
  });
});

describe("jobFit: matching is whole-word and case-insensitive", () => {
  it("JavaScript in a posting is not read as Java", () => {
    const result = jobFit(profileWith(["Go"]), pad("Strong JavaScript and Go skills, plus Docker and Linux."));
    expect(result.missing).toContain("javascript");
    expect(result.missing).not.toContain("java");
  });

  it("a word that only appears inside another word is not counted", () => {
    const result = jobFit(profileWith([]), pad("You will enjoy the interest in good reporting and interesting restful work."));
    expect(result.total).toBe(0);
  });

  it("'Go' counts only as a standalone word", () => {
    const result = jobFit(profileWith([]), pad("Go to market planning with Docker and Linux."));
    expect(result.missing).toContain("go");
  });

  it("matches terms regardless of case in the posting", () => {
    const result = jobFit(profileWith(["Kubernetes"]), pad("KUBERNETES and TERRAFORM and AWS are our stack."));
    expect(result.matched).toEqual(["Kubernetes"]);
  });

  it("C++ is recognised with its symbols", () => {
    const result = jobFit(profileWith([]), pad("Experience with C++ and Rust for low-latency services."));
    expect(result.missing).toEqual(expect.arrayContaining(["c++", "rust"]));
  });
});

describe("jobFit: evidence comes from the profile and uses the profile's own spelling", () => {
  it("a skill the profile lists under a custom name is shown with that spelling", () => {
    const result = jobFit(profileWith(["Figma"]), pad("Design with Figma and Docker and Linux."));
    expect(result.matched).toContain("Figma");
  });

  it("evidence in an experience bullet counts as matched", () => {
    const profile = profileWith(["Go"], {
      experience: [{ id: "e", title: "Engineer", employer: "E", bullets: [{ id: "b", sourceType: "user", confidence: "high", text: "Operated Kafka clusters for billing.", sourceFactIds: [] }] }],
    });
    const result = jobFit(profile, pad("We run Kafka and Docker and Linux."));
    expect(result.matched).toContain("kafka");
    expect(result.missing).toEqual(expect.arrayContaining(["docker", "linux"]));
  });

  it("evidence only in the summary or a project counts too", () => {
    const profile = profileWith([], { summary: { id: "s", sourceType: "user", confidence: "high", text: "Built observability with Grafana.", sourceFactIds: [] } });
    const result = jobFit(profile, pad("Own Grafana dashboards, Docker images and Linux hosts."));
    expect(result.matched).toContain("grafana");
  });

  it("a skill the posting names that the profile never mentions is missing", () => {
    const result = jobFit(profileWith(["Go"]), pad("Terraform, Helm and Ansible for every environment."));
    expect(result.matched).toHaveLength(0);
    expect(result.missing).toEqual(expect.arrayContaining(["terraform", "helm", "ansible"]));
  });
});
