// Page engine — Page-level actions and reading: Next/Continue, opening the application, job details, the submission watch,
// page moments and the gated submit press.
import type { ContinueResult, OpenApplicationResult } from "../features/autofill/contracts";
import { classifyApplyEntry, classifyNavButton, pickApplyEntry } from "../features/autofill/page-nav";
import type { ApplyControl } from "../features/autofill/page-nav";
import type { AtsSystem, MomentResult, SubmitResult } from "../features/bot/contracts";
import { atsMarkers, detectAts } from "./ats";
import { extractJobCapture, portalFor } from "./portals/extract";
import { activeRules } from "./rules/active";
import { judgeSubmit } from "./judge";
import type { PageSnapshot } from "./judge";
import { classifyMoment, parseStep } from "./moment";
import type { PageFeatures } from "./moment";
import { state, tag, isSelect, isInput, isControl, squash, pause, normalize, OUR_UI, type Control } from "./core";
import { roots, scannedByParent, isVisible, byIdIn, labelFor, groupQuestion, ariaChecked, fieldId, isPromptText, shownValue, boxVisible, controlText } from "./dom";
import { fileFront, fileLabel } from "./files";
import { anchorElement, fieldShown } from "./fill";
import { ariaRadios, labelledByRequired } from "./scan";
import { currentValue, promptContainer, selectedTexts } from "./write";

/**
 * Presses this page's single Next/Continue control, only when every field we filled on this page still holds
 * the value that was filled and checked. Never presses a submit-like control; refuses when unsure.
 */
export function continuePage(): ContinueResult {
  // Only fields of the step on screen count: earlier steps' fields are hidden or gone once the wizard moves on.
  const changed = [...state.originals.entries()].filter(([id, original]) => {
    const field = state.fields.get(id);
    if (!field || !anchorElement(field).isConnected || !fieldShown(field)) return false;
    return normalize(currentValue(field)) !== normalize(original.filledValue);
  });
  if (changed.length) {
    return { ok: false, reason: `${changed.length} filled field${changed.length === 1 ? " no longer holds" : "s no longer hold"} the value that was filled and checked. Review the page, then click Next yourself.` };
  }
  const nexts: Array<{ el: HTMLElement; text: string }> = [];
  const submits: string[] = [];
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("button, input[type=submit], input[type=button], [role=button]"))) {
      if (el.closest(OUR_UI) || !isVisible(el)) continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      const text = controlText(el);
      const kind = classifyNavButton(text);
      if (kind === "submit") submits.push(text);
      else if (kind === "next") nexts.push({ el, text });
    }
  }
  if (nexts.length > 1) return { ok: false, reason: `More than one Next-style button is on this page (${[...new Set(nexts.map((n) => `“${n.text}”`))].slice(0, 3).join(", ")}). Click the right one yourself.` };
  if (!nexts.length) {
    return { ok: false, reason: submits.length
      ? `This looks like the last page: the only way on is “${submits[0]}”. Review everything and submit it yourself.`
      : "No Next or Continue button was found on this page. Move on yourself, then scan again." };
  }
  const { el, text } = nexts[0];
  el.scrollIntoView({ block: "center", behavior: "auto" });
  el.click();
  return { ok: true, clicked: text };
}

/** True when the page already shows an application form (3+ visible fields including a contact field). */
export function applicationFormVisible(): boolean {
  let count = 0; let contact = false;
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("input, select, textarea"))) {
      const type = (el as HTMLInputElement).type?.toLowerCase();
      if (["hidden", "submit", "button", "reset", "image", "search"].includes(type) || !isVisible(el) || el.closest(OUR_UI)) continue;
      count += 1;
      if (/e-?mail|first.?name|last.?name|full.?name|phone/i.test(`${el.getAttribute("name")} ${el.id} ${el.getAttribute("autocomplete")} ${el.getAttribute("aria-label")} ${el.getAttribute("placeholder")} ${(el as HTMLInputElement).type}`)) contact = true;
    }
  }
  return count >= 3 && contact;
}

/**
 * On a job posting, presses the single Apply control that opens the application form. Never presses a control
 * that would send a form, apply in one click, or share a profile from another site; refuses when unsure.
 * A link to another page is followed in this tab (no pop-ups); in-page buttons are clicked.
 */
export function openApplication(): OpenApplicationResult {
  if (applicationFormVisible()) return { ok: false, alreadyOpen: true, reason: "The application form is already open." };
  const found = clickables().filter((c) => !c.el.closest(BANNER_UI));
  const els = found.map((c) => c.el);
  const controls: ApplyControl[] = found.map((c) => ({ text: c.text, href: c.href, submitsForm: c.submitsForm }));
  const pick = pickApplyEntry(controls);
  if (!pick.ok) return { ok: false, reason: pick.reason };
  const el = els[pick.index];
  const text = controls[pick.index].text;
  const href = controls[pick.index].href;
  if (href && href.replace(/#.*$/, "") !== location.href.replace(/#.*$/, "")) {
    // Follow the link in this tab: a new tab would leave the panel on the old page, and pop-ups get blocked.
    location.assign(href);
    return { ok: true, clicked: text, navigating: true };
  }
  el.scrollIntoView({ block: "center", behavior: "auto" });
  el.click();
  return { ok: true, clicked: text, navigating: false };
}

// ---------- application journey: job details, on-page status, field badges, confirmation ----------

const JOB_WORDS = /responsibilit|qualification|requirement|what you('|’)ll do|about the role|experience with|nice to have|you will/gi;

/** The block that looks most like a job posting (wording and length), if any. */
export function descriptionBlock(): HTMLElement | undefined {
  let best: { el: HTMLElement; score: number } | undefined;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("main, article, section, [class*=description i], [id*=description i], [class*=job i]"))) {
    if (el.closest(OUR_UI)) continue;
    const text = el.innerText ?? "";
    if (text.length < 400) continue;
    const score = (text.match(JOB_WORDS)?.length ?? 0) * 1000 - Math.abs(text.length - 6000) / 10;
    if (!best || score > best.score) best = { el, score };
  }
  return best?.el;
}

/** Title, company and description of the job on this page. Read only when the panel asks (user action or opt-in detection). */
export function jobInfo() {
  const meta = (sel: string) => document.querySelector<HTMLMetaElement>(sel)?.content?.trim() ?? "";
  let posting: Record<string, unknown> | undefined;
  for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(s.textContent ?? "") as unknown;
      const list = (Array.isArray(data) ? data : [data]) as Array<Record<string, unknown>>;
      posting = list.flatMap((d) => (Array.isArray(d["@graph"]) ? d["@graph"] as Array<Record<string, unknown>> : [d])).find((d) => d["@type"] === "JobPosting");
      if (posting) break;
    } catch { /* not JSON */ }
  }
  const org = posting?.hiringOrganization as Record<string, unknown> | undefined;
  const heading = squash(document.querySelector("h1")?.textContent);
  const title = squash(String(posting?.title ?? "")) || heading || meta('meta[property="og:title"]') || document.title;
  const host = location.hostname.replace(/^(www|careers|jobs|apply|boards)\./, "").split(".")[0] ?? "";
  const company = squash(String(org?.name ?? "")) || meta('meta[property="og:site_name"]') || (host ? host[0].toUpperCase() + host.slice(1) : "");
  const fromLd = posting?.description ? squash(String(posting.description).replace(/<[^>]+>/g, " ")) : "";
  const description = (fromLd || squash(descriptionBlock()?.innerText ?? document.body?.innerText ?? "")).slice(0, 8000);
  const base = { title: title.slice(0, 160), company: company.slice(0, 120), url: location.href.split("#")[0], description };
  // v0.12 (#21): job portals (Naukri, foundit, Instahyre…) and JSON-LD give location/salary; portal selectors win.
  try {
    const rules = activeRules();
    const cap = extractJobCapture(document, location.href, rules);
    const onPortal = !!portalFor(location.href, rules);
    return {
      title: (onPortal && cap.title) || base.title,
      company: (onPortal && cap.company) || base.company,
      url: base.url,
      description: (onPortal && cap.description) || base.description,
      ...(cap.location ? { location: cap.location } : {}),
      ...(cap.salary ? { salary: cap.salary } : {}),
      ...(cap.portal !== "other" ? { portal: cap.portal } : {}),
    };
  } catch {
    return base;
  }
}

// Submission: the user submits; we only notice it. A trusted submit/click on a submit control sets a flag on the
// page, and a confirmation message ("thank you for applying") on this or the next page counts as confirmed.
export const CONFIRMED = /thank(s| you) for (applying|your (application|interest|submission)|submitting)|application (has been |was )?(received|submitted|sent|complete)|we('ve| have) received your application|successfully (applied|submitted)|your application is (in|on its way)/i;
export let submitSeen = false;
export function watchSubmission() {
  if ((window as Window & { __rjfWatching?: boolean }).__rjfWatching) return;
  (window as Window & { __rjfWatching?: boolean }).__rjfWatching = true;
  document.addEventListener("submit", (event) => { if (event.isTrusted) submitSeen = true; }, true);
  document.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    const target = (event.target as Element | null)?.closest("button, input[type=submit], [role=button]");
    if (target && !target.closest(OUR_UI) && /submit|apply|send/i.test(`${target.textContent ?? ""} ${(target as HTMLInputElement).value ?? ""} ${target.getAttribute("aria-label") ?? ""}`)) submitSeen = true;
  }, true);
}
export function submissionState() {
  const text = squash(document.body?.innerText ?? "").slice(0, 20000);
  const match = text.match(CONFIRMED);
  return { submitSeen, confirmed: Boolean(match), evidence: match ? match[0].slice(0, 80) : "", host: location.hostname };
}

// ---------- Autopilot: page moments, the submit press, repeating sections ----------

/** Cookie / consent banners: their "Confirm my choices" buttons are never a page's submit control. */
export const BANNER_UI = "#onetrust-consent-sdk, #onetrust-banner-sdk, #CybotCookiebotDialog, .truste_box_overlay, [id*='cookie' i], [class*='cookie' i], [aria-label*='cookie' i], [id*='consent-banner' i], [class*='consent-banner' i]";
/** Labels that classifyNavButton calls "submit" but that do not send this application. */
export const NOT_A_SUBMIT = /\b(one|1)[ -]?click\b|\b(quick|instant|express|easy) apply\b|\bapply (with|using|via)\b|\bsign (in|up)\b|\blog ?in\b|\bregister\b|\bcreate (an |your )?account\b|\bsubscribe\b|\bupload\b|\battach\b|\bsearch\b|\bfilters?\b|\bcoupon\b|\bpromo\b/i;

export type Clickable = { el: HTMLElement; text: string; href?: string; submitsForm: boolean; isLink: boolean };

/** Visible, enabled clickable controls on the page (links with a real URL, buttons, role=button / role=link). */
export function clickables(): Clickable[] {
  const out: Clickable[] = [];
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("a[href], button, input[type=button], input[type=submit], [role=button], [role=link]"))) {
      if (el.closest(OUR_UI) || !isVisible(el)) continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      let href: string | undefined;
      if (tag(el) === "A") {
        const raw = el.getAttribute("href") ?? "";
        if (/^\s*(javascript:|mailto:|tel:)/i.test(raw)) continue;
        if (!/^\s*#/.test(raw)) {
          try { const url = new URL(raw, location.href); if (!/^https?:$/.test(url.protocol)) continue; href = url.href; } catch { continue; }
        }
      }
      const form = (el as HTMLButtonElement).form ?? el.closest("form");
      const submitType = tag(el) === "INPUT" ? (el as HTMLInputElement).type === "submit" : tag(el) === "BUTTON" ? (el as HTMLButtonElement).type === "submit" : false;
      const formHasInputs = Boolean(form && Array.from(form.querySelectorAll<HTMLElement>("input, select, textarea")).some((f) => !["hidden", "submit", "button", "reset", "image"].includes((f as HTMLInputElement).type?.toLowerCase()) && isVisible(f)));
      out.push({ el, text: controlText(el), href, submitsForm: submitType && formHasInputs, isLink: tag(el) === "A" && el.getAttribute("role") !== "button" });
    }
  }
  return out;
}

export function isSearchBox(el: Element): boolean {
  return (isInput(el) && el.type.toLowerCase() === "search") || el.getAttribute("role") === "searchbox" || Boolean(el.closest("[role=search]"));
}

export function isOtpInput(el: HTMLInputElement, label: string): boolean {
  const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
  if (ac.includes("one-time-code")) return true;
  return /\botp\b|one.?time|verification.?code|security.?code|sms.?code|access.?code|passcode|enter (the )?code|\d.?digit code|confirmation.?code/i.test(`${label} ${el.getAttribute("name") ?? ""} ${el.id}`);
}

/** Required by markup or by a trailing "*" on its question. */
export function isRequiredControl(el: Element, question: () => string): boolean {
  if ((el as HTMLInputElement).required || el.getAttribute("aria-required") === "true") return true;
  if (el.closest("[role=radiogroup][aria-required='true'], [role=group][aria-required='true']")) return true;
  return /\*\s*$/.test(question());
}

/** Validation errors the page shows now (first few, trimmed). */
export function visibleErrors(): string[] {
  const found: string[] = [];
  const add = (text: string) => {
    const t = squash(text).slice(0, 160);
    if (t.length < 3 || /indicates (a )?required|required fields? (are )?marked|^\*$/i.test(t) || found.includes(t)) return;
    found.push(t);
  };
  const SEL = "[role=alert], [aria-live=assertive], [data-automation-id='errorMessage'], [data-automation-id='inputAlert'], [data-automation-id*='errorBanner' i], .error-message, .field-error, .invalid-feedback, .help-block.error, .error-text, [class*='errorMessage'], [class*='error-message' i], [class*='field-error' i], [class*='fieldError'], [class*='validation-error' i], [id*='error' i][aria-live]";
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(SEL))) {
      if (found.length >= 6) break;
      if (el.closest(OUR_UI) || el.closest(BANNER_UI) || !isVisible(el)) continue;
      add(el.innerText ?? el.textContent ?? "");
    }
    // Controls marked invalid: their described-by / error-message text.
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[aria-invalid=true]"))) {
      if (found.length >= 6 || !isVisible(el)) continue;
      for (const id of `${el.getAttribute("aria-errormessage") ?? ""} ${el.getAttribute("aria-describedby") ?? ""}`.split(/\s+/).filter(Boolean)) {
        const node = byIdIn(el, id) as HTMLElement | null;
        if (node && isVisible(node) && /requir|invalid|enter|must|please|error|valid/i.test(node.textContent ?? "")) add(node.innerText ?? node.textContent ?? "");
      }
    }
  }
  return found.slice(0, 5);
}

export const CAPTCHA_FRAME = /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs|funcaptcha|captcha-delivery|geo\.captcha|perimeterx|px-captcha/i;

/** A CAPTCHA / bot challenge a person has to solve is on screen. An invisible-CAPTCHA badge alone is not one. */
export function captchaVisible(): boolean {
  for (const root of roots()) {
    for (const frame of Array.from(root.querySelectorAll<HTMLIFrameElement>("iframe"))) {
      const src = frame.getAttribute("src") ?? "";
      const title = frame.getAttribute("title") ?? "";
      if (!(CAPTCHA_FRAME.test(src) || /captcha|security challenge|bot check/i.test(title)) || /size=invisible/i.test(src) || frame.closest(".grecaptcha-badge")) continue;
      if (!isVisible(frame)) continue;
      const r = frame.getBoundingClientRect();
      if (r.width >= 60 && r.height >= 50 && r.bottom > 0 && r.right > 0) return true;
    }
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(".g-recaptcha:not([data-size=invisible]), .h-captcha:not([data-size=invisible]), .cf-turnstile, #px-captcha, [id^='captcha' i]:not(input), img[src*='captcha' i], input[name*='captcha' i]:not([type=hidden])"))) {
      if (el.closest(".grecaptcha-badge") || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 20 && r.height >= 20) return true;
    }
  }
  return false;
}

export function visibleText(): string {
  const parts: string[] = [];
  for (const root of roots()) {
    if ((root as Document).body !== undefined) parts.push(((root as Document).body?.innerText ?? ""));
    else for (const child of Array.from(root.children)) parts.push((child as HTMLElement).innerText ?? "");
    if (parts.join(" ").length > 30000) break;
  }
  return squash(parts.join(" ")).slice(0, 20000);
}

export function visibleHeadings(): string[] {
  const out: string[] = [];
  for (const root of roots()) {
    for (const h of Array.from(root.querySelectorAll<HTMLElement>("h1, h2, h3, [role=heading], legend, [data-automation-id='pageHeaderText']"))) {
      if (out.length >= 14) break;
      if (h.closest(OUR_UI) || !isVisible(h)) continue;
      const t = squash(h.innerText ?? h.textContent).slice(0, 120);
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

export type PageRead = {
  features: PageFeatures;
  counts: MomentResult["counts"];
  submits: Clickable[];
  nexts: Clickable[];
  errors: string[];
  fieldKeys: string[];
  emptyRequired: string[];
  headings: string[];
  step?: MomentResult["step"];
  ats: AtsSystem;
  atsVia: string;
};

/** Reads everything the moment classifier and the submit check need, in one pass over the page. */
export function readPage(): PageRead {
  let inputs = 0, textInputs = 0, passwordInputs = 0, otpInputs = 0, required = 0, requiredEmpty = 0, fileInputs = 0;
  let confirmPassword = false;
  const fieldKeys: string[] = [];
  const emptyRequired: string[] = [];
  const radios = new Map<string, HTMLInputElement[]>();
  const singleChar: HTMLInputElement[] = [];
  const need = (empty: boolean, label: () => string) => {
    required += 1;
    if (empty) { requiredEmpty += 1; if (emptyRequired.length < 8) emptyRequired.push(label().replace(/\s*\*\s*$/, "").slice(0, 80) || "an unlabeled field"); }
  };
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<Control>("input, select, textarea"))) {
      if (el.closest(OUR_UI) || el.disabled) continue;
      const type = isInput(el) ? el.type.toLowerCase() : isSelect(el) ? "select" : "textarea";
      if (["hidden", "submit", "button", "reset", "image", "range", "color"].includes(type)) continue;
      if (type === "file") {
        const input = el as HTMLInputElement;
        const front = fileFront(input);
        if (!front) continue;
        fileInputs += 1; inputs += 1; fieldKeys.push(fieldId(input));
        if (isRequiredControl(input, () => fileLabel(input, front))) need(!input.files?.length && !previewShowsAny(input), () => fileLabel(input, front));
        continue;
      }
      const box = type === "checkbox" || type === "radio";
      if (!(box ? boxVisible(el as HTMLInputElement) : isVisible(el))) continue;
      const question = () => labelFor(el).question;
      if (type === "password") {
        passwordInputs += 1;
        if (/confirm|verify|re-?enter|repeat|again|retype/i.test(labelFor(el).label)) confirmPassword = true;
        continue;
      }
      if (isSearchBox(el)) continue;
      if (isInput(el) && !box && isOtpInput(el, labelFor(el).label)) { otpInputs += 1; continue; }
      if (isInput(el) && el.maxLength === 1 && ["text", "tel", "number"].includes(type)) { singleChar.push(el); continue; }
      if (type === "radio") {
        const key = `${el.form ? fieldId(el.form) : "page"}:${(el as HTMLInputElement).name || fieldId(el)}`;
        radios.set(key, [...(radios.get(key) ?? []), el as HTMLInputElement]);
        continue;
      }
      inputs += 1;
      if (!box && !isSelect(el)) textInputs += 1;
      fieldKeys.push(fieldId(el));
      const prompt = promptContainer(el);
      if (isRequiredControl(el, question)) {
        const empty = type === "checkbox" ? !(el as HTMLInputElement).checked
          : prompt ? !selectedTexts(prompt).length
          : isSelect(el) ? !(el.value && !(el.selectedIndex === 0 && isPromptText(el.options[0]?.text ?? "")))
          : el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" ? !shownValue(el).trim()
          : !el.value.trim();
        need(empty, question);
      }
    }
    for (const box of Array.from(root.querySelectorAll<HTMLElement>("[role=combobox], button[aria-haspopup=listbox], [role=button][aria-haspopup=listbox]"))) {
      if (isControl(box) || box.querySelector("input, select, textarea") || box.closest(OUR_UI) || !isVisible(box) || box.getAttribute("aria-disabled") === "true") continue;
      if (box.parentElement?.closest("[role=combobox]")) continue;
      inputs += 1; fieldKeys.push(fieldId(box));
      if (isRequiredControl(box, () => labelFor(box).question)) need(!shownValue(box), () => labelFor(box).question);
    }
  }
  for (const root of roots()) {
    for (const holder of Array.from(root.querySelectorAll<HTMLElement>("[role=radiogroup]"))) {
      const options = ariaRadios(holder);
      if (!options.length || holder.closest(OUR_UI) || !isVisible(holder)) continue;
      inputs += 1; fieldKeys.push(fieldId(holder));
      if (holder.getAttribute("aria-required") === "true" || labelledByRequired(holder)) need(!options.some(ariaChecked), () => labelFor(holder).question);
    }
  }
  if (singleChar.length >= 4) otpInputs += singleChar.length;
  else for (const el of singleChar) { inputs += 1; textInputs += 1; fieldKeys.push(fieldId(el)); if (isRequiredControl(el, () => labelFor(el).question)) need(!el.value.trim(), () => labelFor(el).question); }
  for (const group of radios.values()) {
    inputs += 1; fieldKeys.push(fieldId(group[0]));
    if (group.some((g) => isRequiredControl(g, () => groupQuestion(group)))) need(!group.some((g) => g.checked), () => groupQuestion(group));
  }

  const controls = clickables().filter((c) => !c.el.closest(BANNER_UI));
  const applyEntries: string[] = [];
  const riskyApply: string[] = [];
  const submits: Clickable[] = [];
  const nexts: Clickable[] = [];
  const buttons: string[] = [];
  for (const c of controls) {
    if (!c.text) continue;
    if (buttons.length < 60) buttons.push(c.text);
    const entry = classifyApplyEntry(c.text);
    if (entry === "open" && !c.submitsForm) { applyEntries.push(c.text); continue; }
    if (entry === "risky" && !c.submitsForm && /\b(one|1)[ -]?click\b|\b(quick|instant|express) apply\b|\bapply (with|using|via)\b/i.test(c.text)) { riskyApply.push(c.text); continue; }
    if (c.isLink) continue;
    const nav = classifyNavButton(c.text);
    if (nav === "submit" && !NOT_A_SUBMIT.test(c.text)) {
      if (!submits.some((s) => s.el.contains(c.el) || c.el.contains(s.el))) submits.push(c);
    } else if (nav === "next") nexts.push(c);
  }

  const headings = visibleHeadings();
  const text = visibleText();
  let mailto = 0;
  const embedHosts = new Set<string>();
  const markers: AtsSystem[] = [];
  for (const root of roots()) {
    mailto += Array.from(root.querySelectorAll("a[href^='mailto:' i]")).filter(isVisible).length;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("iframe[src], script[src]"))) {
      try { embedHosts.add(new URL(el.getAttribute("src")!, location.href).hostname); } catch { /* bad URL */ }
    }
    for (const [ats, selector] of atsMarkers()) {
      if (markers.includes(ats)) continue;
      try { if (root.querySelector(selector)) markers.push(ats); } catch { /* selector unsupported */ }
    }
  }
  const { ats, via } = detectAts({ host: location.hostname, path: `${location.pathname}${location.search}`, embedHosts: [...embedHosts].filter((h) => h !== location.hostname), markers });
  const features: PageFeatures = {
    url: location.href, title: document.title, headings, text, inputs, textInputs, passwordInputs, confirmPassword, otpInputs,
    captcha: captchaVisible(), buttons, applyEntries, riskyApplyEntries: riskyApply, submitLabels: submits.map((s) => s.text), nextLabels: nexts.map((n) => n.text),
    mailtoLinks: mailto, fileInputs,
  };
  return {
    features, counts: { inputs, required, requiredEmpty, buttons: controls.filter((c) => !c.isLink).length },
    submits, nexts, errors: visibleErrors(), fieldKeys, emptyRequired, headings,
    step: parseStep(`${headings.join(" · ")} ${text.slice(0, 4000)}`, headings), ats, atsVia: via,
  };
}

/** Whether an upload widget lists a file next to this input (the site keeps the file itself). */
export function previewShowsAny(input: HTMLInputElement): boolean {
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 4 && !node.matches("body, form"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && /\.(pdf|docx?|rtf|txt|odt)\b/i.test(node.innerText ?? "")) return true;
  }
  return false;
}

/** Submit permission armed by RJF_PAGE_MOMENT {gateToken}: one press, same URL, within 60 s. */
export let armed: { token: string; url: string; at: number } | undefined;
export const ARM_MS = 60_000;
/** Arms one submit press for this page (RJF_PAGE_MOMENT with a gateToken). */
export function armSubmit(token: string) { armed = { token, url: location.href, at: Date.now() }; }

export type MomentResponse = { ok: true; moment: MomentResult; frame: "top" | "child"; url: string; scannedByParent?: boolean };

export function pageMoment(): MomentResponse {
  const m = readMoment();
  return { ok: true, moment: m.result, frame: m.frame, url: location.href, ...(m.scannedByParent ? { scannedByParent: true } : {}) };
}

export function readMoment(): { result: MomentResult; frame: "top" | "child"; scannedByParent?: boolean } {
  const frame = window === window.top ? "top" : "child";
  if (scannedByParent()) {
    return { frame, scannedByParent: true, result: { moment: "unknown", ats: "generic", confidence: "low", signals: ["same-origin frame: read by the parent page"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] } };
  }
  const read = readPage();
  const verdict = classifyMoment(read.features);
  const submitLabel = read.submits.length === 1 ? read.submits[0].text : undefined;
  const signals = [...verdict.signals, `ats ${read.ats} (${read.atsVia})`];
  if (read.submits.length > 1) signals.push(`${read.submits.length} submit-like controls`);
  return { frame, result: {
    moment: verdict.moment, ats: read.ats, confidence: verdict.confidence, signals: signals.slice(0, 14),
    ...(read.step ? { step: read.step } : {}),
    counts: read.counts,
    ...(submitLabel ? { submitLabel } : {}),
    errors: read.errors,
  } };
}

// ----- the submit press (RJF_SUBMIT_PAGE only) -----

export function snapshotPage(read?: PageRead): PageSnapshot {
  const r = read ?? readPage();
  return {
    url: location.href, text: r.features.text, headings: r.headings, errors: r.errors, captcha: r.features.captcha, fieldKeys: r.fieldKeys,
    ...(r.submits.length === 1 ? { submitLabel: r.submits[0].text } : {}), ...(r.step ? { step: r.step } : {}),
  };
}

export const normLabel = (s: string) => s.normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Presses this page's single Submit control after re-checking everything on its own, then watches the page for
 * up to ~15 s and reports what happened. The only code path that presses a submit control.
 */
export async function submitPage(request: { gateToken?: unknown; expectLabel?: unknown }): Promise<SubmitResult & { gateToken?: string; checks?: string[] }> {
  const refuse = (reason: string, errors?: string[]): SubmitResult => ({ ok: false, outcome: "refused", reason, ...(errors?.length ? { errors } : {}) });
  const token = typeof request.gateToken === "string" ? request.gateToken.trim() : "";
  if (!token) return refuse("No submit permission token was given.");
  const arm = armed;
  if (!arm || arm.token !== token) return refuse("The submit permission token doesn't match the one armed for this page. Read the page moment again.");
  if (Date.now() - arm.at > ARM_MS) { armed = undefined; return refuse("The submit permission expired (older than 60 s). Read the page moment again."); }
  if (arm.url !== location.href) { armed = undefined; return refuse("The page address changed since the submit permission was armed."); }
  armed = undefined; // one press per arm
  if (scannedByParent()) return refuse("This frame is part of its parent page; send the request to the page that shows the form.");
  const read = readPage();
  const checks: string[] = [];
  const verdict = classifyMoment(read.features);
  if (verdict.moment !== "form" && verdict.moment !== "review") {
    if (!read.submits.length && read.features.inputs === 0 && Array.from(document.querySelectorAll("iframe")).some((f) => isVisible(f) && f.getBoundingClientRect().height > 200)) {
      return refuse("The form is inside an embedded frame. Send the submit request to that frame.");
    }
    return refuse(`This page isn't an application step (it looks like: ${verdict.moment}).`);
  }
  checks.push(`moment ${verdict.moment}`);
  if (read.features.captcha) return { ok: false, outcome: "refused", reason: "A robot check is showing. Complete it on the page; it is never solved automatically." };
  checks.push("no visible challenge");
  if (read.submits.length === 0) return refuse("No submit button was found on this page.");
  if (read.submits.length > 1) return refuse(`More than one submit-like button is on this page (${read.submits.slice(0, 3).map((s) => `“${s.text}”`).join(", ")}). Press the right one yourself.`);
  const target = read.submits[0];
  checks.push(`single submit “${target.text}”`);
  const expect = typeof request.expectLabel === "string" ? request.expectLabel : "";
  if (expect && normLabel(expect) !== normLabel(target.text)) return refuse(`The submit button now reads “${target.text}”, not “${expect}”. Check the page.`);
  if (!isVisible(target.el) || (target.el as HTMLButtonElement).disabled || target.el.getAttribute("aria-disabled") === "true") return refuse("The submit button is hidden or switched off.");
  if (read.counts.requiredEmpty > 0) return refuse(`${read.counts.requiredEmpty} required field(s) are still empty: ${read.emptyRequired.slice(0, 5).join(", ")}.`);
  checks.push("required fields filled");
  if (read.errors.length) return refuse("The page shows validation errors.", read.errors);
  checks.push("no validation errors");

  const before = snapshotPage(read);
  let unloading = false;
  const onUnload = () => { unloading = true; };
  window.addEventListener("pagehide", onUnload);
  window.addEventListener("beforeunload", onUnload);
  submitSeen = true;
  target.el.scrollIntoView({ block: "center", behavior: "auto" });
  target.el.click();
  const pressed = target.text;
  const start = Date.now();
  try {
    for (;;) {
      await pause(300);
      const elapsed = Date.now() - start;
      if (unloading) return { ok: true, outcome: "navigated_unconfirmed", pressed, reason: "The page is loading a new document; read its moment to confirm.", gateToken: token, checks };
      // Answer well within the caller's own timeout (the background waits ~12 s).
      const final = elapsed >= 9500;
      const judged = judgeSubmit(before, snapshotPage(), elapsed, final);
      if (judged) {
        const ok = judged.outcome === "confirmed" || judged.outcome === "step_advanced" || judged.outcome === "navigated_unconfirmed";
        const errors = judged.outcome === "validation_error" ? visibleErrors() : undefined;
        return { ok, outcome: judged.outcome, pressed, reason: judged.detail, ...(errors?.length ? { errors } : {}), gateToken: token, checks };
      }
    }
  } finally {
    window.removeEventListener("pagehide", onUnload);
    window.removeEventListener("beforeunload", onUnload);
  }
}
