// ValidationEngine: checks the current step before review: required fields, email / phone / URL / number / date formats,
// maxlength, native constraint validity and error messages the page itself shows (aria-invalid, role=alert).
import type { ValidationIssue, ValidationResult } from "../shared/types";
import { readValue, type AnalyzedField } from "./FormAnalyzer";
import { isInput, isTextarea, isVisible, squash } from "./dom";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
const URL_RE = /^https?:\/\/[^\s.]+\.[^\s]{2,}$/i;

export class ValidationEngine {
  validate(fields: AnalyzedField[]): ValidationResult {
    const issues: ValidationIssue[] = [];
    for (const f of fields) issues.push(...this.check(f));
    return { ok: !issues.some((i) => i.severity === "error"), issues };
  }

  check(field: AnalyzedField): ValidationIssue[] {
    const d = field.descriptor;
    const id = d.field_id;
    const out: ValidationIssue[] = [];
    const value = readValue(field).trim();
    const label = d.label || d.name || "This field";
    if (d.required && !value) {
      out.push({ field_id: id, code: "required", message: `${label} is required.`, severity: "error" });
      return out;
    }
    if (value) {
      if (d.html_type === "email" && !EMAIL.test(value)) out.push({ field_id: id, code: "invalid_email", message: `${label} is not a valid email address.`, severity: "error" });
      if (d.html_type === "tel" && !PHONE.test(value)) out.push({ field_id: id, code: "invalid_phone", message: `${label} is not a valid phone number.`, severity: "error" });
      if (d.html_type === "url" && !URL_RE.test(value)) out.push({ field_id: id, code: "invalid_url", message: `${label} should be a full link starting with https://.`, severity: "error" });
      if (d.html_type === "number" && !Number.isFinite(Number(value))) out.push({ field_id: id, code: "invalid_number", message: `${label} must be a number.`, severity: "error" });
      if (d.html_type === "date" && Number.isNaN(Date.parse(value))) out.push({ field_id: id, code: "invalid_date", message: `${label} is not a valid date.`, severity: "error" });
      if (d.maxlength && value.length > d.maxlength) out.push({ field_id: id, code: "too_long", message: `${label} is longer than ${d.maxlength} characters.`, severity: "error" });
      if (d.html_type === "text" && /e-?mail/i.test(label) && !EMAIL.test(value)) out.push({ field_id: id, code: "invalid_email", message: `${label} does not look like an email address.`, severity: "warning" });
    }
    const el = field.element;
    if ((isInput(el) || isTextarea(el)) && value && typeof el.checkValidity === "function" && !el.checkValidity() && !out.length) {
      out.push({ field_id: id, code: "constraint", message: squash(el.validationMessage) || `${label} is not accepted by the form.`, severity: "error" });
    }
    if (el.getAttribute("aria-invalid") === "true") {
      const describedBy = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((x) => el.ownerDocument.getElementById(x)).find((n) => n && isVisible(n));
      out.push({ field_id: id, code: "page_error", message: squash(describedBy?.textContent) || `The page marks ${label} as invalid.`, severity: "error" });
    }
    return out;
  }
}
