import { describe, expect, it } from "vitest";
import { classifyQuestion, isDeclineOption, pickDeclineOption } from "./questions";

describe("classifyQuestion", () => {
  it.each([
    ["Password", "text"], ["Confirm password", "text"], ["Enter the 6-digit verification code", "text"], ["One-time passcode", "text"],
    ["Social Security Number", "text"], ["Passport number", "text"], ["Aadhaar number", "text"], ["PAN card number", "text"],
    ["Credit card number", "text"], ["Bank account number", "text"], ["IBAN", "text"], ["g-recaptcha-response", "textarea"],
  ])("%s is secret", (text, kind) => expect(classifyQuestion(text, kind).qclass).toBe("secret"));

  it.each([
    "Are you legally authorized to work in the United States?", "Will you now or in the future require visa sponsorship?",
    "Have you ever been convicted of a felony?", "What is your current salary?", "Date of birth", "Are you at least 18 years of age?",
    "Citizenship", "Do you hold an active security clearance?", "Are you subject to a non-compete agreement?",
  ])("%s is sensitive", (text) => expect(classifyQuestion(text, "radio").qclass).toBe("sensitive"));

  it("a certification that claims eligibility is sensitive, not a declaration", () => {
    expect(classifyQuestion("I certify that I am legally authorized to work in the US", "checkbox").qclass).toBe("sensitive");
  });

  it.each(["Gender", "Race / Ethnicity", "Veteran status", "Disability status", "Sexual orientation", "Pronouns", "Are you Hispanic or Latino?"])(
    "%s is eeo", (text) => expect(classifyQuestion(text, "select").qclass).toBe("eeo"));

  it("declarations get a kind", () => {
    expect(classifyQuestion("I certify that the information provided is true and complete", "checkbox")).toEqual({ qclass: "declaration", declaration: "truthfulness" });
    expect(classifyQuestion("I have read and agree to the Privacy Policy", "checkbox")).toEqual({ qclass: "declaration", declaration: "dataProcessing" });
    expect(classifyQuestion("I consent to the processing of my voluntary self-identification information", "checkbox")).toEqual({ qclass: "declaration", declaration: "demographicProcessing" });
    expect(classifyQuestion("I acknowledge", "checkbox")).toEqual({ qclass: "declaration", declaration: "other" });
  });

  it("marketing opt-ins", () => {
    expect(classifyQuestion("Sign me up for job alerts", "checkbox")).toEqual({ qclass: "marketing", declaration: "marketing" });
    expect(classifyQuestion("I agree to receive emails about future opportunities", "checkbox")).toEqual({ qclass: "marketing", declaration: "marketing" });
    expect(classifyQuestion("Join our talent community", "checkbox").qclass).toBe("marketing");
    expect(classifyQuestion("Newsletter email", "text").qclass).toBe("normal");
  });

  it.each(["First name", "Email", "Expected salary", "Notice period", "How did you hear about us?", "LinkedIn profile", "Page title", "Language", "Why do you want to work here?", "Website"])(
    "%s is normal", (text) => expect(classifyQuestion(text, "text").qclass).toBe("normal"));
});

describe("decline options", () => {
  it("finds decline wording", () => {
    expect(pickDeclineOption(["Male", "Female", "Non-binary", "I don't wish to answer"])).toBe(3);
    expect(pickDeclineOption(["Yes", "No", "Decline to self-identify"])).toBe(2);
    expect(pickDeclineOption(["Asian", "White", "Prefer not to say"])).toBe(2);
    expect(pickDeclineOption(["I am not a protected veteran", "I identify as a protected veteran", "I choose not to self-identify"])).toBe(2);
    expect(pickDeclineOption(["Yes", "No"])).toBeUndefined();
  });
  it("does not treat a plain No as decline", () => {
    expect(isDeclineOption("No")).toBe(false);
    expect(isDeclineOption("No, I do not have a disability")).toBe(false);
  });
});
