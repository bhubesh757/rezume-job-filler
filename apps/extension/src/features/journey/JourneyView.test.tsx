// Component tests without a DOM: render to static markup and check text, roles and labels.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuestionCell, QuestionState } from "./contracts";
import { completionStats } from "./completion";
import { INITIAL_JOURNEY, type JourneyState } from "./journeyState";
import {
  CompletionCard, JourneyJobCard, QuestionGrid, ResumeFallback, ReviewQueueCard, SentMyselfBar, StatusCard, StepIndicator, TailorGateCard,
} from "./JourneyView";

const noop = () => undefined;
const cell = (fieldId: string, state: QuestionState, extra: Partial<QuestionCell> = {}): QuestionCell => ({ fieldId, question: `Q ${fieldId}`, state, ...extra });
const at = (stage: JourneyState["stage"], extra: Partial<JourneyState> = {}): JourneyState => ({ ...INITIAL_JOURNEY, stage, ...extra });
const html = (node: React.ReactElement) => renderToStaticMarkup(node).replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("StepIndicator", () => {
  it("shows the step counter and an accessible progress bar", () => {
    const out = html(<StepIndicator stage="fill" />);
    expect(out).toContain("Step 6 of 9");
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="67"');
    expect(out).toContain("width:67%");
  });
  it("idle has no step", () => { expect(html(<StepIndicator stage="idle" />)).toContain("No application yet"); });
});

describe("JourneyJobCard", () => {
  const job = { title: "Site Reliability Engineer", company: "Acme", url: "https://jobs.acme.com/1" };
  it("shows title, company, fit, résumé and country", () => {
    const out = html(<JourneyJobCard job={job} fit={{ matched: ["Go", "K8s"], missing: ["Rust"], total: 3, level: "strong" }} resumeName="Acme SRE v2" countryLine="Filling for India (+91)" />);
    for (const text of ["Site Reliability Engineer", "Acme", "Strong fit · 2/3", "Acme SRE v2", "Filling for India (+91)"]) expect(out).toContain(text);
  });
  it("falls back to the host and placeholders", () => {
    const out = html(<JourneyJobCard job={{ ...job, company: "" }} />);
    expect(out).toContain("jobs.acme.com");
    expect(out).toContain("Not chosen yet");
  });
  it("renders nothing without a job", () => { expect(html(<JourneyJobCard />)).toBe(""); });
});

describe("StatusCard", () => {
  it("shows the stage title, line and one primary action", () => {
    const out = html(<StatusCard state={at("read")} readyToFill={4} line="16 questions read" onAction={noop} />);
    expect(out).toContain("Reading questions");
    expect(out).toContain("16 questions read");
    expect(out).toContain("Fill 4 answers");
    expect(out.match(/class="jr-primary/g)).toHaveLength(1);
  });
  it("can hand the next action to a child card", () => {
    expect(html(<StatusCard state={at("review")} hidePrimary onAction={noop} />)).not.toContain("jr-primary");
    expect(html(<StatusCard state={at("review")} onAction={noop} />)).toContain("Go to field");
  });
  it("uses stage copy when no line is given", () => { expect(html(<StatusCard state={at("your_move")} onAction={noop} />)).toContain("I never press Submit for you"); });
  it("Stop stays enabled while busy", () => { expect(html(<StatusCard state={at("fill")} busy onAction={noop} />)).not.toMatch(/<button[^>]*disabled[^>]*>Stop/); });
  it("other actions are disabled while busy", () => { expect(html(<StatusCard state={at("idle")} busy onAction={noop} />)).toMatch(/<button[^>]*disabled[^>]*>Check this page/); });
});

describe("TailorGateCard", () => {
  it("fits: one line, no buttons", () => {
    const out = html(<TailorGateCard decision={{ tailor: false, reason: "fits" }} onTailor={noop} onSkip={noop} />);
    expect(out).toContain("Your résumé already covers this job");
    expect(out).not.toContain("<button");
  });
  it("gaps: count and both choices", () => {
    const out = html(<TailorGateCard decision={{ tailor: true, reason: "gaps", missing: ["Go", "Kafka", "Rust"] }} onTailor={noop} onSkip={noop} />);
    expect(out).toContain("3 gaps — tailor a copy?");
    expect(out).toContain("Tailor a copy");
    expect(out).toContain("Use my résumé as is");
  });
});

describe("QuestionGrid", () => {
  const cells = [cell("a", "filled", { question: "Email", source: "profile" }), cell("b", "required", { question: "Notice period" }), cell("c", "ai"), cell("d", "filling")];
  it("one labelled cell per question", () => {
    const out = html(<QuestionGrid cells={cells} elapsedMs={9400} />);
    expect(out.match(/<li class="jr-cell/g)).toHaveLength(4);
    expect(out).toContain('aria-label="Question 1: Email. Filled, from your profile."');
    expect(out).toContain('aria-label="Question 2: Notice period. Needs your answer."');
  });
  it("shows counts and a text summary", () => {
    const out = html(<QuestionGrid cells={cells} elapsedMs={9400} />);
    expect(out).toContain("2 of 4 filled · 9.4 s");
    expect(out).toContain("1 for you · 1 to check");
    expect(out).toContain("1 filling now, 1 needs your answer, 1 to check.");
  });
  it("colours by state class", () => { expect(html(<QuestionGrid cells={cells} />)).toContain("jr-cell is-required tone-you"); });
  it("renders nothing with no questions", () => { expect(html(<QuestionGrid cells={[]} />)).toBe(""); });
});

describe("ReviewQueueCard", () => {
  it("shows count, next question, reason and the three actions", () => {
    const out = html(<ReviewQueueCard cells={[cell("a", "ai"), cell("b", "required", { question: "Notice period" })]} skipped={[]} onGoTo={noop} onSkip={noop} onStop={noop} />);
    for (const text of ["2 left", "Notice period", "Required, and there is no saved answer", "Go to field", "Skip", "Stop here"]) expect(out).toContain(text);
    expect(out.replace(/<[^>]+>/g, "")).toContain("2 left · Next: Notice period · Required, and there is no saved answer");
  });
  it("respects skips", () => {
    expect(html(<ReviewQueueCard cells={[cell("a", "ai", { question: "Why us" }), cell("b", "required")]} skipped={["b"]} onGoTo={noop} onSkip={noop} onStop={noop} />)).toContain("Why us");
  });
  it("renders nothing when all are resolved", () => {
    expect(html(<ReviewQueueCard cells={[cell("a", "done")]} skipped={[]} onGoTo={noop} onSkip={noop} onStop={noop} />)).toBe("");
  });
});

describe("ResumeFallback / SentMyselfBar", () => {
  it("offers the exact PDF", () => {
    const out = html(<ResumeFallback file={{ fileName: "Jordan_Acme.pdf", mimeType: "application/pdf" }} onDownload={noop} />);
    expect(out).toContain("Jordan_Acme.pdf");
    expect(out).toContain("Download PDF");
  });
  it("labels a DOCX honestly", () => { expect(html(<ResumeFallback file={{ fileName: "cv.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }} onDownload={noop} />)).toContain("Download DOCX"); });
  it("offers 'I sent it myself' while watching", () => {
    const out = html(<SentMyselfBar onSent={noop} onStop={noop} />);
    expect(out).toContain("I sent it myself");
    expect(out).toContain("Stop watching");
  });
});

describe("CompletionCard", () => {
  const now = new Date(2026, 10, 26, 12);
  const apps = [
    { id: "1", url: "https://a.com/1", title: "Platform Eng", company: "A", status: "in_progress" as const, startedAt: "x", updatedAt: "2026-11-25T00:00:00.000Z", filledCount: 1 },
    { id: "2", url: "https://b.com/2", title: "SRE", company: "B", status: "submitted" as const, startedAt: "x", updatedAt: "x", submittedAt: new Date(2026, 10, 26, 10).toISOString(), filledCount: 5 },
  ];
  const stats = completionStats({ filled: 14, saved: 1, resumeName: "Acme SRE", applications: apps, currentUrl: "https://b.com/2", method: "manual", now });
  const recap = [{ fieldId: "x", question: "Notice period", value: "30 days", source: "answer" as const, answerQuestion: "Notice period" }, { fieldId: "y", question: "Why us", value: "…", source: "ai" as const }];
  const render = (celebrate: boolean) => html(<CompletionCard stats={stats} recap={recap} resumeFile={{ fileName: "a.pdf", mimeType: "application/pdf" }} celebrate={celebrate} onDownload={noop} onEditAnswer={noop} onOpenApplications={noop} onNext={noop} />);
  it("shows the stats, today count and résumé download", () => {
    const out = render(false);
    for (const text of ["Logged as sent", "1 applied today", "14</strong> answers filled", "1</strong> answer saved", "Acme SRE", "Download PDF"]) expect(out).toContain(text);
  });
  it("recaps answers with Edit, except AI values", () => {
    const out = render(false);
    expect(out).toContain('aria-label="Edit answer for Notice period"');
    expect(out).not.toContain('aria-label="Edit answer for Why us"');
  });
  it("lists still-open applications and links to all", () => {
    const out = render(false);
    expect(out).toContain("Still open (1 application)");
    expect(out).toContain("Platform Eng");
    expect(out).toContain("See all applications");
  });
  it("celebrates only when asked", () => {
    expect(render(true)).toContain("is-celebrating");
    expect(render(false)).not.toContain("is-celebrating");
    expect(render(false)).not.toContain("jr-done__burst");
  });
});
