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
  /** Last scan's descriptor per field id (question, class, type): read by RJF_USER_VALUES. */
  descriptors?: Map<string, Descriptor>;
  /** What each field showed the first time the engine saw it (kept across rescans): a user's own answer differs. */
  initials?: Map<string, string>;
  nextId: number;
  installed: boolean;
  /** Build that created this state; a different build starts fresh. */
  build?: string;
};

export interface ChromeContentApi {
  runtime: {
    onMessage: { addListener(listener: (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => boolean | void): void };
    /** Broadcast to the extension (progress events, Stop). Absent in test pages; may reject when nobody listens. */
    sendMessage?(message: Record<string, unknown>): Promise<unknown> | void;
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

export { EXCLUDED, excluded } from "./sensitive";
export const BUTTONISH = new Set(["submit", "button", "reset", "image", "file", "hidden", "password", "range", "color"]);

export const tag = (el: Element | null | undefined) => el?.tagName ?? "";
export const isSelect = (el: Element | null | undefined): el is HTMLSelectElement => tag(el) === "SELECT";
export const isTextarea = (el: Element | null | undefined): el is HTMLTextAreaElement => tag(el) === "TEXTAREA";
export const isInput = (el: Element | null | undefined): el is HTMLInputElement => tag(el) === "INPUT";
export const isControl = (el: Element | null | undefined): el is Control => isInput(el) || isSelect(el) || isTextarea(el);

export const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();


export const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
export const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
export const CHOICE_KEYS: ChoiceKey[] = ["country", "region", "degree", "yearsExperience"];
export type Realm = Window & typeof globalThis;
/** Everything the engine draws on the page; never read, counted or clicked as part of the site. */
export const OUR_UI = "[data-rjf-pill], [data-rjf-guide], [data-rjf-badges], [data-rjf-chip], [data-rjf-kw-style]";
