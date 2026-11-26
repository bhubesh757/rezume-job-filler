// Page engine — Shared engine state, types and tiny helpers. The state lives on the page window so a re-injected copy of the
// same build keeps the fields it scanned and the values it can undo.
import type { ChoiceKey } from "../features/autofill/option-pick";
import type { DeclarationKind, QuestionClass } from "../features/bot/contracts";
import type { DatePart } from "./dates";

export type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox";

export type Descriptor = {
  id: string;
  label: string;
  question: string;
  context: string;
  inputType: string;
  kind: FieldKind;
  required: boolean;
  autocomplete?: string;
  name?: string;
  placeholder?: string;
  options?: string[];
  maxLength?: number;
  hasValue: boolean;
  /** Autopilot safety class of the question (engine/questions.ts). */
  qclass?: QuestionClass;
  /** For checkboxes (and yes/no statements) that are declarations or opt-ins: which standing consent covers it. */
  declaration?: DeclarationKind;
  /** Segmented date inputs (inputType "date"): the segment order, e.g. "MM/YYYY". Fill with "YYYY-MM[-DD]". */
  dateFormat?: string;
  /** Multi-select prompt (Workday "How did you hear about us"): several values may be chosen, separated by ";". */
  multi?: boolean;
};

export type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** A field element: a native control, or an element-based combobox (e.g. div role="combobox"). */
export type FieldEl = Control | HTMLElement;
export type Segment = { part: DatePart; el: HTMLInputElement };
export type Field = {
  kind: FieldKind; element: FieldEl; group?: HTMLInputElement[];
  /** Segmented date: the wrapper is `element`, these are its boxes in page order. */
  segments?: Segment[];
  /** Workday-style multi-select prompt: `element` is the search input, this is the widget container. */
  prompt?: HTMLElement;
  /** ARIA radio group (role=radiogroup of role=radio buttons, e.g. Ashby yes/no): `element` is the group. */
  aria?: HTMLElement[];
};
export type StyleSnapshot = { outline: string; outlineOffset: string; boxShadow: string };
export type OriginalValue = { value: string; filledValue: string; checkedId?: string; selectIndex?: number; checked?: boolean[] };
/** A file the extension attached, remembered so undo clears only what we set. */
export type AttachedFile = { name: string; size: number; lastModified: number; previous: File[] };
export type ContentState = {
  fields: Map<string, Field>;
  ids: WeakMap<Element, string>;
  originals: Map<string, OriginalValue>;
  highlights: Map<string, StyleSnapshot>;
  fileInputs?: Map<string, HTMLInputElement>;
  attached?: Map<string, AttachedFile>;
  nextId: number;
  installed: boolean;
  /** Build that created this state; a different build starts fresh. */
  build?: string;
};

export interface ChromeContentApi {
  runtime: {
    onMessage: { addListener(listener: (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => boolean | void): void };
  };
}
export const chromeApi = (globalThis as typeof globalThis & { chrome?: ChromeContentApi }).chrome;
export const BUILD = typeof __RJF_BUILD__ === "string" ? __RJF_BUILD__ : "dev";
export const pageWindow = window as Window & { __rezumeAutofillState?: ContentState };
// State is shared across re-injections of the same build only. A copy left by an older build (or by a
// copy whose extension was reloaded, which the background clears) is replaced so a live listener exists.
export const prior = pageWindow.__rezumeAutofillState;
export const state: ContentState = prior && prior.build === BUILD ? prior : (pageWindow.__rezumeAutofillState = {
  fields: new Map(), ids: new WeakMap(), originals: new Map(), highlights: new Map(), nextId: 0, installed: false, build: BUILD,
});

// Sensitive, legal, demographic and consent questions are never scanned or filled. One-time / verification codes
// (OTP, 2FA/MFA, PIN, security codes) are never read, sent, saved or filled either.
export const EXCLUDED = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number)|passport|government.?id|tax.?id|credit.?card|card.?number|cvv|payment|bank.?account|routing.?number|iban|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|recaptcha|hcaptcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|current.?(salary|compensation)|previous.?(salary|compensation)/i;
export const BUTTONISH = new Set(["submit", "button", "reset", "image", "file", "hidden", "password", "range", "color"]);

export const tag = (el: Element | null | undefined) => el?.tagName ?? "";
export const isSelect = (el: Element | null | undefined): el is HTMLSelectElement => tag(el) === "SELECT";
export const isTextarea = (el: Element | null | undefined): el is HTMLTextAreaElement => tag(el) === "TEXTAREA";
export const isInput = (el: Element | null | undefined): el is HTMLInputElement => tag(el) === "INPUT";
export const isControl = (el: Element | null | undefined): el is Control => isInput(el) || isSelect(el) || isTextarea(el);

export const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

export function excluded(signal: string): boolean { return EXCLUDED.test(signal); }

export const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
export const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
export const CHOICE_KEYS: ChoiceKey[] = ["country", "region", "degree", "yearsExperience"];
export type Realm = Window & typeof globalThis;
export const OUR_UI = "[data-rjf-pill], [data-rjf-guide], [data-rjf-badges]";
