// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PageEngine } from "../src/core/PageEngine";
import type { Mapping } from "../src/shared/types";

describe("undo", () => {
  it("puts back the text and select values that fill changed", async () => {
    document.body.innerHTML = `<form><label for="a">First name</label><input id="a" value="old">
      <label for="s">Country</label><select id="s"><option value="">Select</option><option>India</option></select></form>`;
    for (const el of document.querySelectorAll<HTMLElement>("input,select")) el.getClientRects = () => [{}] as unknown as DOMRectList;
    const engine = new PageEngine({ url: () => "https://x.test/apply" });
    const fields = engine.analyze();
    const mappings: Mapping[] = fields.map((f) => ({ field_id: f.field_id, key: "first_name", value: f.html_type === "select" ? "India" : "new", source: "explicit", confidence: 1, needs_review: false, reason: "" }));
    const result = await engine.fill(mappings);
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    expect(result.filled.length).toBe(2);
    expect([value("a"), value("s")]).toEqual(["new", "India"]);
    expect(engine.undo()).toBe(2);
    expect([value("a"), value("s")]).toEqual(["old", ""]);
    expect(engine.undo()).toBe(0);
  });
});
