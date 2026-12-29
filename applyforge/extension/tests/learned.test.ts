import { describe, expect, it } from "vitest";
import { LearnedAnswers } from "../src/core/LearnedAnswers";
import { MemoryStore } from "../src/core/storage";
import type { Mapping } from "../src/shared/types";
import { field } from "./helpers";

const answered = (field_id: string, value: string): Mapping => ({ field_id, key: "unknown", value, source: "explicit", confidence: 1, needs_review: false, reason: "edited by you" });
const empty = (field_id: string): Mapping => ({ field_id, key: "unknown", value: null, source: "none", confidence: 0, needs_review: true, reason: "" });

describe("LearnedAnswers", () => {
  it("reuses your answer for the same question on another form, still marked for review", async () => {
    const learned = new LearnedAnswers(new MemoryStore());
    await learned.learn([field({ field_id: "a", label: "Favourite editor *" })], [answered("a", "Vim")]);
    const [m] = await learned.apply([field({ field_id: "z", label: "Favourite editor" })], [empty("z")]);
    expect(m).toMatchObject({ value: "Vim", source: "explicit", needs_review: true });
  });
  it("never keeps sensitive questions or values you did not type", async () => {
    const store = new MemoryStore();
    const learned = new LearnedAnswers(store);
    const gender = field({ field_id: "g", label: "Gender" });
    const other = field({ field_id: "o", label: "Favourite editor" });
    await learned.learn([gender, other], [answered("g", "Female"), { ...answered("o", "Vim"), source: "llm" }]);
    expect(await store.get("af.learned")).toBeUndefined();
    expect((await learned.apply([gender], [empty("g")]))[0]!.value).toBeNull();
  });
  it("never keeps ID or bank numbers", async () => {
    const store = new MemoryStore();
    const fields = [field({ field_id: "p", label: "PAN number" }), field({ field_id: "b", label: "Bank account number" })];
    await new LearnedAnswers(store).learn(fields, [answered("p", "ABCDE0000F"), answered("b", "000000")]);
    expect(await store.get("af.learned")).toBeUndefined();
  });
  it("skips an answer that is not one of the options, and forgets on request", async () => {
    const learned = new LearnedAnswers(new MemoryStore());
    await learned.learn([field({ field_id: "a", label: "Shirt size" })], [answered("a", "M")]);
    const select = field({ field_id: "s", label: "Shirt size", html_type: "select", options: ["Small", "Large"] });
    expect((await learned.apply([select], [empty("s")]))[0]!.value).toBeNull();
    await learned.clear();
    expect((await learned.apply([field({ field_id: "t", label: "Shirt size" })], [empty("t")]))[0]!.value).toBeNull();
  });
});
