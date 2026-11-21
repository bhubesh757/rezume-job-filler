import { describe, expect, it, vi } from "vitest";
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "" }));
vi.mock("mammoth", () => ({ extractRawText: vi.fn() }));
import { detectLinks, detectName, detectPhone, profileDraftFromText } from "./importer.ts";

describe("contact extraction", () => {
  it("finds the name when contact details share the first line", () => {
    expect(detectName(["Jordan Avery | jordan@example.test | +1 555 010 3030"])).toBe("Jordan Avery");
    expect(detectName(["Jordan Avery", "Austin, TX"])).toBe("Jordan Avery");
    expect(detectName(["RESUME", "Priya N. Raman · Chennai"])).toBe("Priya N. Raman");
  });

  it("returns empty rather than guessing when no line looks like a name", () => {
    expect(detectName(["jordan@example.test | +1 555 010 3030", "2020 - 2024"])).toBe("");
  });

  it("does not mistake a year range for a phone number", () => {
    expect(detectPhone("Engineer 2020 - 2022\nPhone +1 (555) 010-3030")).toBe("+1 (555) 010-3030");
    expect(detectPhone("2019-03 to 2022-07 only dates")).toBeUndefined();
  });

  it("extracts LinkedIn, GitHub and a personal site", () => {
    const found = detectLinks("linkedin.com/in/jordan-avery | github.com/javery | https://jordan.example.test/");
    expect(found.links).toEqual([
      { label: "LinkedIn", url: "https://linkedin.com/in/jordan-avery" },
      { label: "GitHub", url: "https://github.com/javery" },
    ]);
    expect(found.website).toBe("https://jordan.example.test/");
  });

  it("fills contact fields in a full draft", () => {
    const profile = profileDraftFromText("Jordan Avery | jordan.avery@example.test | +1 555 010 3030 | linkedin.com/in/jordan-avery\n\nSkills\nTypeScript\n");
    expect(profile.contact).toMatchObject({ fullName: "Jordan Avery", email: "jordan.avery@example.test", phone: "+1 555 010 3030" });
    expect(profile.contact.links[0]).toEqual({ label: "LinkedIn", url: "https://linkedin.com/in/jordan-avery" });
  });
});
