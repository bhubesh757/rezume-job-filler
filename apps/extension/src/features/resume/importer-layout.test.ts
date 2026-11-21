import { describe, expect, it, vi } from "vitest";
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "" }));
vi.mock("mammoth", () => ({ extractRawText: vi.fn() }));
import { pdfItemsToText, profileDraftFromText } from "./importer.ts";

// Synthetic two-column resume (left text, right-aligned locations/dates), the common LaTeX layout.
const item = (str: string, x: number, y: number, width = str.length * 5) => ({ str, transform: [1, 0, 0, 1, x, y], width, height: 10 });

describe("PDF layout reconstruction", () => {
  it("keeps line breaks, marks right-aligned text with a tab, and inlines link targets", () => {
    const text = pdfItemsToText([
      item("Jordan Avery", 40, 760), item("LinkedIn", 40, 745), item(" ", 80, 745, 2), item("GitHub", 86, 745),
      item("Lumen Labs", 40, 700), item(" ", 90, 700, 300), item("Remote", 500, 700),
    ], [
      { subtype: "Link", url: "https://www.linkedin.com/in/jordan-avery/", rect: [38, 743, 82, 756] },
      { subtype: "Link", url: "https://github.com/javery", rect: [84, 743, 118, 756] },
    ]);
    expect(text.split("\n")).toEqual([
      "Jordan Avery",
      "LinkedIn (https://www.linkedin.com/in/jordan-avery/) GitHub (https://github.com/javery)",
      "Lumen Labs\tRemote",
    ]);
  });
});

describe("structured import of a typical resume", () => {
  const text = [
    "Jordan Avery",
    "+1 555 010 3030 | jordan.avery@example.test | LinkedIn (https://www.linkedin.com/in/jordan-avery/) | GitHub (https://github.com/javery) | Portfolio (https://jordan.example.test/)",
    "Education",
    "Riverbend University\tAustin, TX",
    "Master of Computer Science; CGPA: 8.1\tSep 2022 – Present",
    "Skills",
    "Languages: TypeScript, Python, C/C++",
    "Tools:Git , Docker",
    "Experience",
    "Lumen Labs\tRemote",
    "Data Science intern\tOct 2020 – Dec 2020",
    "• Built a scoring model for match outcomes, resulting in fewer errors and providing",
    "useful insights for planning.",
    "• Deployed the model behind an API.",
    "Projects",
    "Shelf Tracker | GitHub (https://github.com/javery/shelf) React , Firebase",
    "• Built a small app for tracking borrowed books.",
    "Achievements",
    "• Winner of a campus hackathon",
    "Certificates",
    "• Cloud Fundamentals - Example Academy",
  ].join("\n");
  const p = profileDraftFromText(text);

  it("reads contact details and personal links from the header", () => {
    expect(p.contact).toMatchObject({ fullName: "Jordan Avery", email: "jordan.avery@example.test", phone: "+1 555 010 3030", website: "https://jordan.example.test/" });
    expect(p.contact.links).toEqual([{ label: "LinkedIn", url: "https://www.linkedin.com/in/jordan-avery/" }, { label: "GitHub", url: "https://github.com/javery" }]);
  });

  it("pairs org/location and title/date lines and merges wrapped bullets", () => {
    expect(p.experience).toHaveLength(1);
    expect(p.experience[0]).toMatchObject({ title: "Data Science intern", employer: "Lumen Labs", location: "Remote", startDate: "2020-10", endDate: "2020-12" });
    expect(p.experience[0].bullets.map((b) => b.text)).toEqual([
      "Built a scoring model for match outcomes, resulting in fewer errors and providing useful insights for planning.",
      "Deployed the model behind an API.",
    ]);
  });

  it("splits education into institution, degree, score and dates", () => {
    expect(p.education[0]).toMatchObject({ institution: "Riverbend University", degree: "Master of Computer Science", startDate: "2022-09", endDate: "Present" });
    expect(p.education[0].details).toContain("CGPA: 8.1");
  });

  it("keeps skill categories and projects, certificates and achievements", () => {
    expect(p.skills.map((s) => `${s.category}:${s.name}`)).toEqual(["Languages:TypeScript", "Languages:Python", "Languages:C/C++", "Tools:Git", "Tools:Docker"]);
    expect(p.projects[0]).toMatchObject({ name: "Shelf Tracker", url: "https://github.com/javery/shelf" });
    expect(p.projects[0].details).toBe("Tech: React, Firebase. Built a small app for tracking borrowed books.");
    expect(p.certifications[0]).toMatchObject({ name: "Cloud Fundamentals", issuer: "Example Academy" });
    expect(p.customSections[0]).toMatchObject({ title: "Achievements" });
    expect(p.customSections[0].items[0].text).toBe("Winner of a campus hackathon");
  });

  it("marks every imported fact for review", () => {
    expect([...p.skills, ...p.projects, ...p.certifications].every((f) => f.sourceType === "import")).toBe(true);
  });
});
