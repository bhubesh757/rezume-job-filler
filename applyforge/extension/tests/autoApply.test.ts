import { describe, expect, it } from "vitest";
import { createAppStore } from "../src/sidepanel/store";
import type { PanelRequest } from "../src/shared/messages";
import type { Mapping } from "../src/shared/types";
import { field } from "./helpers";

function fake(pages: Array<{ id: string; required?: boolean; value: string | null }>) {
  const sent: string[] = [];
  let page = 0;
  const store = createAppStore(async (req: PanelRequest) => {
    sent.push(req.type);
    const p = pages[page]!;
    const m: Mapping = { field_id: p.id, key: "first_name", value: p.value, source: p.value ? "profile" : "none", confidence: 1, needs_review: !p.value, reason: "" };
    if (req.type === "map") return { ok: true, data: { fields: [field({ field_id: p.id, label: p.id, required: p.required ?? false })], mappings: [m], mode: "offline", templateHit: false } };
    if (req.type === "fill") return { ok: true, data: { filled: [p.id], skipped: [] } };
    if (req.type === "next") { if (page + 1 < pages.length) { page++; return { ok: true, data: { moved: true, step: page } }; } return { ok: true, data: { moved: false, step: page } }; }
    if (req.type === "review") return { ok: true, data: { captcha: false, duplicate: false, validation: { ok: true, issues: [] }, fingerprint: "f" } };
    return { ok: false, error: `unexpected ${req.type}` };
  });
  return { store, sent };
}

describe("auto apply", () => {
  it("walks every page, ends on Review and never submits", async () => {
    const { store, sent } = fake([{ id: "a", value: "x" }, { id: "b", value: "y" }]);
    await store.getState().autoApply();
    expect(sent).toEqual(["map", "fill", "next", "map", "fill", "next", "review"]);
    expect(store.getState().screen).toBe("review");
  });
  it("stops on a required field it cannot fill", async () => {
    const { store, sent } = fake([{ id: "a", value: null, required: true }, { id: "b", value: "y" }]);
    await store.getState().autoApply();
    expect(sent).toEqual(["map", "fill"]);
    expect(store.getState().notice).toMatch(/need you/);
  });
});
