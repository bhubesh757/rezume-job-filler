// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TailorReview } from "../src/sidepanel/components/TailorReview";

afterEach(cleanup);
const result = {
  summary: "new", skills: [], missing: [], issues: [], resume_text: "SUMMARY\nnew words\n\nSKILLS\nB, A",
  edits: [{ section: "Summary", before: "old words", after: "new words", reason: "r1" }, { section: "Skills", before: "A, B", after: "B, A", reason: "r2" }],
};
const text = () => (screen.getByLabelText("Full text (edit before you use it)") as HTMLTextAreaElement).value;

describe("TailorReview", () => {
  it("keeps every change by default and restores the original of one you switch off", () => {
    render(<TailorReview result={result} />);
    expect(text()).toContain("new words");
    fireEvent.click(screen.getByLabelText("Summary"));
    expect(text()).toContain("old words");
    expect(text()).toContain("B, A");
    expect(screen.getByText("1 of 2 changes kept")).toBeTruthy();
  });
});
