import { describe, expect, it } from "vitest";
import { userValueVerdict, userValues, type UserValueInput } from "./uservalues";

const base = (over: Partial<UserValueInput>): UserValueInput => ({ fieldId: "rjf-1", question: "Notice period", kind: "text", inputType: "text", initial: "", current: "30 days", ...over });
const skip = (over: Partial<UserValueInput>) => { const v = userValueVerdict(base(over)); return "skip" in v ? v.skip : "value"; };

describe("sensitive fields are never reported (engine exclusion rules)", () => {
  const sensitive: Array<[string, Partial<UserValueInput>]> = [
    ["password question", { question: "Password" }],
    ["password input type", { question: "Choose a word", inputType: "password" }],
    ["new-password autocomplete", { question: "Secret", autocomplete: "new-password" }],
    ["one-time code autocomplete", { question: "Code", autocomplete: "one-time-code" }],
    ["OTP label", { question: "Enter OTP" }],
    ["verification code", { question: "Verification code" }],
    ["security PIN", { question: "Security PIN" }],
    ["SSN", { question: "SSN" }],
    ["social security number", { question: "Social Security Number" }],
    ["national ID", { question: "National ID number" }],
    ["Aadhaar", { question: "Aadhaar number" }],
    ["PAN card", { question: "PAN card number" }],
    ["passport", { question: "Passport number" }],
    ["credit card autocomplete", { question: "Number", autocomplete: "cc-number" }],
    ["card number label", { question: "Card number" }],
    ["CVV", { question: "CVV" }],
    ["bank account", { question: "Bank account number" }],
    ["IBAN", { question: "IBAN" }],
    ["gender", { question: "Gender", kind: "select" }],
    ["race / ethnicity", { question: "Race / Ethnicity", kind: "select" }],
    ["disability", { question: "Disability status", kind: "radio" }],
    ["veteran", { question: "Protected veteran status", kind: "radio" }],
    ["date of birth", { question: "Date of birth" }],
    ["birthday autocomplete", { question: "When", autocomplete: "bday" }],
    ["age", { question: "Your age" }],
    ["marital status", { question: "Marital status", kind: "select" }],
    ["religion", { question: "Religion" }],
    ["visa sponsorship", { question: "Will you require visa sponsorship?", kind: "radio" }],
    ["work authorisation", { question: "Are you legally authorized to work in the US?", kind: "radio" }],
    ["criminal record", { question: "Have you ever been convicted of a felony?", kind: "radio" }],
    ["consent", { question: "I consent to the processing of my data", kind: "checkbox" }],
    ["terms and conditions", { question: "Terms and conditions", kind: "checkbox", multi: true }],
    ["certification statement", { question: "I certify that the information is true", kind: "radio" }],
    ["current salary", { question: "Current salary" }],
    ["salary history", { question: "Salary history" }],
    ["sensitive word only in the name attribute", { question: "Number", name: "ssn" }],
    ["sensitive word only in the label", { question: "Number", label: "Number · passport_no" }],
    ["autopilot class sensitive", { question: "Anything", qclass: "sensitive" }],
    ["autopilot class eeo", { question: "Anything", qclass: "eeo" }],
    ["autopilot class declaration", { question: "Anything", qclass: "declaration" }],
    ["autopilot class secret", { question: "Anything", qclass: "secret" }],
    ["autopilot class marketing", { question: "Anything", qclass: "marketing" }],
    ["hidden input", { question: "Token", inputType: "hidden" }],
    ["file input", { question: "Résumé", inputType: "file" }],
  ];
  it.each(sensitive)("%s", (_n, over) => expect(skip(over)).toBe("sensitive"));
});

describe("which values are the user's own", () => {
  const cases: Array<[string, Partial<UserValueInput>, string]> = [
    ["typed into an empty field", {}, "value"],
    ["empty field stays empty", { current: "" }, "empty"],
    ["whitespace only", { current: "   " }, "empty"],
    ["unchanged prefilled value", { initial: "30 days", current: "30 days" }, "unchanged"],
    ["prefilled value, only case/space differs", { initial: "30  Days", current: "30 days" }, "unchanged"],
    ["user replaced a prefilled value", { initial: "60 days", current: "30 days" }, "value"],
    ["no baseline known: typed value counts", { initial: undefined, current: "Remote" }, "value"],
    ["extension filled it and it is unchanged", { filled: "30 days", current: "30 days" }, "ours"],
    ["extension filled it, user changed it", { filled: "60 days", current: "30 days" }, "value"],
    ["extension filled it, user cleared it", { filled: "60 days", current: "" }, "empty"],
    ["filled wins over the initial baseline", { initial: "30 days", filled: "60 days", current: "30 days" }, "value"],
    ["single tick box is a statement", { kind: "checkbox", question: "Keep me posted about roles", current: "checked" }, "statement"],
    ["multi-choice tick boxes count", { kind: "checkbox", multi: true, question: "Preferred locations", current: "Austin; Remote" }, "value"],
    ["autopilot class normal is fine", { qclass: "normal" }, "value"],
    ["no question and no label", { question: "", label: "" }, "no question"],
    ["label stands in for a missing question", { question: "", label: "Preferred name · pref" }, "value"],
    ["expected salary is not sensitive", { question: "Expected salary", current: "120000" }, "value"],
    ["email is not sensitive", { question: "Email", inputType: "email", current: "jordan@example.test" }, "value"],
  ];
  it.each(cases)("%s", (_n, over, want) => expect(skip(over)).toBe(want));
});

describe("reported value shape", () => {
  const value = (over: Partial<UserValueInput>) => { const v = userValueVerdict(base(over)); if (!("value" in v)) throw new Error(v.skip); return v.value; };
  it.each([["text", "text"], ["textarea", "text"], ["select", "choice"], ["radio", "choice"], ["combobox", "choice"]] as const)("%s → %s", (kind, want) => {
    expect(value({ kind }).kind).toBe(want);
  });
  it("trims the required star and the value", () => {
    expect(value({ question: "Notice period *", current: "  30 days " })).toEqual({ fieldId: "rjf-1", question: "Notice period", value: "30 days", kind: "text" });
  });
  it("uses the first label part when the question is empty", () => expect(value({ question: "", label: "Preferred name · pref" }).question).toBe("Preferred name"));
  it("caps question and value length", () => {
    const v = value({ question: "Q".repeat(400), current: "v".repeat(5000) });
    expect(v.question).toHaveLength(200);
    expect(v.value).toHaveLength(2000);
  });
  it("userValues keeps only the user's own values, in order", () => {
    const out = userValues([
      base({ fieldId: "a", current: "Remote" }),
      base({ fieldId: "b", question: "Password", current: "hunter2" }),
      base({ fieldId: "c", filled: "x", current: "x" }),
      base({ fieldId: "d", kind: "select", question: "Preferred office", current: "Austin" }),
    ]);
    expect(out.map((v) => [v.fieldId, v.kind])).toEqual([["a", "text"], ["d", "choice"]]);
  });
  it("never returns a sensitive value even if the user changed a filled one", () => {
    expect(userValues([base({ question: "Date of birth", filled: "", current: "1990-01-01" })])).toEqual([]);
  });
});
