// Remembers the answers you typed or corrected, by question text, and offers them on the next form. Stays in this
// browser (chrome.storage.local). Sensitive questions, files and checkboxes are never stored or reused.
import { isSensitiveKey } from "../shared/types";
import type { FieldDescriptor, Mapping } from "../shared/types";
import { FieldClassifier } from "./FieldClassifier";
import type { KeyValueStore } from "./storage";

const KEY = "af.learned";
const MAX_ENTRIES = 500;
const SECRET = /password|passcode|\botp\b|\bpin\b|\bcvv\b|aadhaar|aadhar|\bpan\b|passport|social security|\bssn\b|national id|\bbank\b|account number|card number|\bifsc\b|\biban\b/i;
type Learned = Record<string, string>;

const questionOf = (f: FieldDescriptor): string => (f.label || f.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export class LearnedAnswers {
  private readonly classifier = new FieldClassifier();
  constructor(private readonly store: KeyValueStore) {}

  private reusable(f: FieldDescriptor, m: Mapping): boolean {
    if (f.html_type === "file" || f.html_type === "checkbox" || !questionOf(f)) return false;
    return !SECRET.test(`${f.label} ${f.name}`) && !isSensitiveKey(this.classifier.classify(f).key) && !isSensitiveKey(m.key);
  }

  /** Keep what you answered yourself (source "explicit"). */
  async learn(fields: FieldDescriptor[], mappings: Mapping[]): Promise<void> {
    const byId = new Map(mappings.map((m) => [m.field_id, m]));
    const learned = (await this.store.get<Learned>(KEY)) ?? {};
    let changed = false;
    for (const f of fields) {
      const m = byId.get(f.field_id);
      if (!m || m.source !== "explicit" || typeof m.value !== "string" || !m.value.trim() || !this.reusable(f, m)) continue;
      const q = questionOf(f);
      delete learned[q]; // re-insert so the oldest entry is the one dropped
      learned[q] = m.value;
      changed = true;
    }
    if (changed) await this.store.set(KEY, Object.fromEntries(Object.entries(learned).slice(-MAX_ENTRIES)));
  }

  /** Fill empty or unsure rows with your earlier answer; it is still marked for review. */
  async apply(fields: FieldDescriptor[], mappings: Mapping[]): Promise<Mapping[]> {
    const learned = (await this.store.get<Learned>(KEY)) ?? {};
    const byId = new Map(fields.map((f) => [f.field_id, f]));
    return mappings.map((m) => {
      const f = byId.get(m.field_id);
      if (!f || !this.reusable(f, m) || (m.value !== null && m.value !== "" && !m.needs_review)) return m;
      const value = learned[questionOf(f)];
      if (value === undefined || (f.options.length && !f.options.includes(value))) return m;
      return { ...m, value, source: "explicit", confidence: 0.9, needs_review: true, reason: "your earlier answer: check it" };
    });
  }

  clear(): Promise<void> { return this.store.remove(KEY); }
}
