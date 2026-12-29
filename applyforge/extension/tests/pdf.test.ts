import { describe, expect, it } from "vitest";
import { textToPdf, wrapLines } from "../src/core/pdf";

describe("tailored resume PDF", () => {
  it("is a PDF whose cross-reference offsets point at its objects", () => {
    const pdf = textToPdf("Asha Verma\nPython (Django) \\ APIs");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdf).toContain("(Python \\(Django\\) \\\\ APIs) Tj");
    const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
    offsets.forEach((at, i) => expect(pdf.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
    expect(Number(pdf.match(/startxref\n(\d+)/)![1])).toBe(pdf.indexOf("xref\n0 "));
  });
  it("wraps long lines and starts a new page when one is full", () => {
    expect(wrapLines("word ".repeat(100)).every((l) => l.length <= 92)).toBe(true);
    expect(textToPdf("line\n".repeat(120))).toContain("/Count 3");
  });
  it("keeps every byte inside Latin-1", () => {
    expect([...textToPdf("₹12 – “quoted” • ✓ café")].every((c) => c.charCodeAt(0) < 256)).toBe(true);
    expect(wrapLines("₹12 – ✓")).toEqual(["Rs 12 - ?"]);
  });
});
