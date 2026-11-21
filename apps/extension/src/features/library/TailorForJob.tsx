// Option 1: create or tailor a résumé for this job. With tailoring off, no AI is used at all.
import { useEffect, useMemo, useState } from "react";
import type { AtsReport, ResumeProfile, TailoringResponse, TailoringSuggestion } from "@rezume/contracts";
import { apiPost } from "../connection/apiConfig";
import { buildDocxFile, buildPdfFile } from "../resume/exporter";
import SuggestionDiff from "../tailoring/SuggestionDiff";
import DocumentDiff from "../tailoring/DocumentDiff";
import { applySuggestion, factText, needsEvidence, profileToText, unsupportedClaims } from "../tailoring/applySuggestion";
import AtsFindings from "./AtsFindings";
import { approveVersion, createDraftVersion, discardDraft, fileKind, listChoices, updateDraft } from "./library";
import { importIntoLibrary, profileOfVersion, readActivePageText, requestAts, SEND_WARNING, type useLibrary } from "./useLibrary";
import type { ResumeVersion } from "./types";

type Lib = ReturnType<typeof useLibrary>;
interface Session { base: ResumeProfile; suggestions: TailoringSuggestion[]; limitations: string[]; initial: Record<string, TailoringSuggestion["status"]> }
interface Snapshot { suggestions: TailoringSuggestion[]; evidence: Record<string, string> }
type AtsResult = { checkedAt: string; report: AtsReport };

export interface TailorForJobProps {
  lib: Lib;
  /** Reviewed facts from the Resume tab. */
  profile: ResumeProfile;
  jobDescription?: string;
  /** Uses an attachable version for this application. */
  onUse(version: ResumeVersion): Promise<void> | void;
  onNotice(text: string): void;
}

export default function TailorForJob({ lib, profile, jobDescription, onUse, onNotice }: TailorForJobProps) {
  const { library, commit } = lib;
  const sources = listChoices(library, "tailor-for-job");
  const [sourceId, setSourceId] = useState<string>();
  const source = sources.find((item) => item.id === sourceId);
  const [jobTitle, setJobTitle] = useState("");
  const [company, setCompany] = useState("");
  const [jd, setJd] = useState(jobDescription ?? "");
  const [tailorOn, setTailorOn] = useState(false);
  const [factsFrom, setFactsFrom] = useState<"resume-tab" | "source-file">("resume-tab");
  const [session, setSession] = useState<Session>();
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [undoStack, setUndoStack] = useState<Snapshot[]>([]);
  const [ats, setAts] = useState<AtsResult>();
  const [name, setName] = useState("");
  const [format, setFormat] = useState<"pdf" | "docx">("pdf");
  const [savedId, setSavedId] = useState<string>();
  const [busy, setBusy] = useState<string>();

  useEffect(() => { if (!jd && jobDescription) setJd(jobDescription); }, [jobDescription]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!sourceId && sources[0]) setSourceId(sources[0].id); }, [sourceId, sources]);

  const draft = useMemo(() => session && session.suggestions.filter((s) => s.status === "accepted")
    .reduce((acc, s) => applySuggestion(acc, s, evidence[s.id]), session.base), [session, evidence]);
  const claims = session ? unsupportedClaims(session.suggestions, evidence) : [];
  const saved = library.versions.find((item) => item.id === savedId);

  function resetResults() { setSession(undefined); setEvidence({}); setUndoStack([]); setAts(undefined); setSavedId(undefined); }

  async function run(label: string, task: () => Promise<void>) {
    setBusy(label);
    try { await task(); } catch (error) { onNotice(error instanceof Error ? error.message : "That did not work. Try again."); } finally { setBusy(undefined); }
  }

  const readPage = () => run("page", async () => {
    const text = (await readActivePageText()).trim();
    if (!text) { onNotice("No readable text was found on this page. Paste the job description instead."); return; }
    setJd(text);
    onNotice("Job description read from the current page. Trim anything that is not part of the role before continuing.");
  });

  const importSource = (file?: File) => file && run("import", async () => {
    const { version, duplicate } = await importIntoLibrary(commit, file);
    setSourceId(version.id); resetResults();
    onNotice(duplicate ? `That file is already in your library as “${version.name}”. It was selected; nothing was duplicated.` : `“${version.name}” was added to your library exactly as uploaded.`);
  });

  async function factsForTailoring(): Promise<ResumeProfile> {
    if (factsFrom === "resume-tab" || !source) return structuredClone(profile);
    const parsed = await profileOfVersion(source);
    if (!parsed) throw new Error("Text could not be read from this file. Use your Resume tab facts instead.");
    return structuredClone(parsed);
  }

  const generate = () => run("tailor", async () => {
    if (!source) throw new Error("Choose a source résumé first.");
    if (!jd.trim()) throw new Error("Add the job description before tailoring.");
    if (!window.confirm(SEND_WARNING)) return;
    const base = await factsForTailoring();
    resetResults();
    const result = await apiPost<TailoringResponse>("/api/tailor", { profile: base, jobDescription: jd, jobTitle: jobTitle.trim() });
    const suggestions = result.suggestions.map((s) => ({ ...s, status: s.status === "blocked" || s.validationIssues.length ? "blocked" as const : "needs_review" as const }));
    setSession({ base, suggestions, limitations: result.limitations, initial: Object.fromEntries(suggestions.map((s) => [s.id, s.status])) });
    setName(`${source.name} – ${[jobTitle.trim(), company.trim()].filter(Boolean).join(" at ") || "tailored"}`);
    setFormat(fileKind(source.file) === "DOCX" ? "docx" : "pdf");
    onNotice(result.suggestions.length ? "Suggestions are drafts. Check each one against its source facts before accepting." : "No safe, evidence-backed changes were returned.");
  });

  function decide(id: string, status: TailoringSuggestion["status"]) {
    if (!session) return;
    const target = session.suggestions.find((s) => s.id === id);
    if (!target) return;
    if (status === "accepted" && needsEvidence(target) && !evidence[id]?.trim()) { onNotice("Add evidence from your own records before accepting this change."); return; }
    setUndoStack((stack) => [...stack, { suggestions: session.suggestions, evidence }]);
    setSession({ ...session, suggestions: session.suggestions.map((s) => s.id === id ? { ...s, status } : s) });
    setAts(undefined);
  }

  function undo() {
    const last = undoStack[undoStack.length - 1];
    if (!last || !session) return;
    setSession({ ...session, suggestions: last.suggestions });
    setEvidence(last.evidence);
    setUndoStack((stack) => stack.slice(0, -1));
    setAts(undefined);
  }

  function edit(id: string, proposedText: string) {
    if (!session) return;
    setSession({ ...session, suggestions: session.suggestions.map((s) => s.id === id ? { ...s, proposedText } : s) });
    setAts(undefined);
  }

  const checkAts = (target: "draft" | "source") => run("ats", async () => {
    if (!window.confirm(SEND_WARNING)) return;
    const facts = target === "draft" ? draft : source && await profileOfVersion(source);
    if (!facts) throw new Error("Text could not be read from this file, so it cannot be checked.");
    setAts({ checkedAt: new Date().toISOString(), report: await requestAts(facts, jd) });
    onNotice("ATS findings are explainable estimates, not an employer’s result.");
  });

  const saveDraft = () => run("save", async () => {
    if (!source || !draft) return;
    if (!name.trim()) throw new Error("Name this version before saving it.");
    const file = format === "pdf" ? await buildPdfFile(draft, "clear", undefined, name) : await buildDocxFile(draft, "clear", undefined, name);
    let created: ResumeVersion | undefined;
    await commit((current) => {
      const result = createDraftVersion(current, {
        parentVersionId: source.id, name, origin: "tailored", file, profile: draft,
        job: { title: jobTitle.trim() || undefined, company: company.trim() || undefined, description: jd },
        ...(ats ? { ats } : {}), unsupportedClaims: claims,
      });
      created = result.version;
      return result.library;
    });
    setSavedId(created!.id);
    onNotice(`Saved “${created!.name}” as a draft. The source résumé was not changed. Approve the draft to use it.`);
  });

  const approveAndUse = () => run("approve", async () => {
    if (!saved) return;
    const next = await commit((current) => approveVersion(current, saved.id));
    const approved = next.versions.find((v) => v.id === saved.id)!;
    await onUse(approved);
    onNotice(`“${approved.name}” is approved and selected for this application.`);
  });

  const discardSaved = () => run("discard", async () => {
    if (!saved || !window.confirm(`Discard the draft “${saved.name}”? The source résumé is kept.`)) return;
    await commit((current) => discardDraft(current, saved.id));
    setSavedId(undefined);
    onNotice("Draft discarded. Your review is still open if you want to save it again.");
  });

  const resolveSavedClaim = (claim: string) => run("claim", async () => {
    if (!saved) return;
    const note = window.prompt("Where can this be verified? (for example: offer letter, performance review). The note stays on this device.");
    if (!note?.trim()) return;
    await commit((current) => updateDraft(current, saved.id, { unsupportedClaims: (saved.unsupportedClaims ?? []).filter((c) => c !== claim) }));
  });

  return <div className="lib-flow">
    <fieldset className="lib-step">
      <legend>1 · Source résumé</legend>
      {sources.length === 0 && <p className="lib-fine">No uploaded résumé yet. Import one below; it is stored exactly as uploaded.</p>}
      <div role="radiogroup" aria-label="Source résumé to start from" className="lib-versions">
        {sources.map((v) => <label key={v.id} className={`lib-version ${sourceId === v.id ? "selected" : ""}`}>
          <input type="radio" name="tailor-source" data-testid={`version-${v.id}`} checked={sourceId === v.id} onChange={() => { setSourceId(v.id); resetResults(); }} />
          <span className="lib-version-main"><strong>{v.name}</strong><small>{v.file.fileName} · {fileKind(v.file)} · uploaded {new Date(v.createdAt).toLocaleDateString()}</small></span>
        </label>)}
      </div>
      <label className="button button-quiet button-small lib-upload">Import a new résumé<input type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" disabled={Boolean(busy)} onChange={(e) => { void importSource(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} /></label>
    </fieldset>

    <fieldset className="lib-step">
      <legend>2 · The job</legend>
      <div className="field-grid two">
        <label className="field">Job title<input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="e.g. Backend Engineer" /></label>
        <label className="field">Company<input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Optional" /></label>
      </div>
      <label className="field field-spaced">Job description<textarea rows={6} value={jd} onChange={(e) => setJd(e.target.value)} placeholder="Paste the role description, or read it from the page." /></label>
      <div className="inline-add"><button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} onClick={() => void readPage()}>{busy === "page" ? "Reading…" : "Read job description from this page"}</button></div>
      <p className="lib-fine">The page is read only when you click. Page text is treated as untrusted and can be edited before use.</p>
    </fieldset>

    <fieldset className="lib-step">
      <legend>3 · Tailor it?</legend>
      <label className="lib-switch"><input type="checkbox" role="switch" aria-checked={tailorOn} checked={tailorOn} onChange={(e) => { setTailorOn(e.target.checked); resetResults(); }} /><span>Tailor it with AI suggestions</span></label>
      {!tailorOn && <>
        <p className="lib-fine">Off: no AI is used. The source file is attached exactly as uploaded.</p>
        <div className="inline-add">
          <button type="button" className="button button-primary button-small" disabled={!source || Boolean(busy)} onClick={() => source && void onUse(source)}>Use this résumé as-is</button>
          <button type="button" className="button button-quiet button-small" disabled={!source || !jd.trim() || Boolean(busy)} onClick={() => void checkAts("source")}>{busy === "ats" ? "Checking…" : "Optional: ATS check against this job"}</button>
        </div>
      </>}
      {tailorOn && <>
        <label className="field">Facts to tailor from<select value={factsFrom} onChange={(e) => { setFactsFrom(e.target.value as typeof factsFrom); resetResults(); }}>
          <option value="resume-tab">My reviewed Resume tab facts</option>
          <option value="source-file">Text read from the source file</option>
        </select></label>
        <div className="privacy-inline"><span>◎</span><p>Nothing is sent until you click. Your configured API receives the chosen facts and the job description. Suggestions may only rephrase or reorder your facts; they cannot add employers, roles, dates, skills, certifications or numbers.</p></div>
        <button type="button" className="button button-primary button-small" disabled={!source || !jd.trim() || Boolean(busy)} onClick={() => void generate()}>{busy === "tailor" ? "Working…" : "Generate reviewable suggestions"}</button>
      </>}
      {ats && !session && <AtsFindings report={ats.report} checkedAt={ats.checkedAt} />}
    </fieldset>

    {tailorOn && session && draft && <fieldset className="lib-step">
      <legend>4 · Review suggestions</legend>
      {session.limitations.map((text, i) => <p className="lib-fine" key={i}>{text}</p>)}
      <div className="inline-add"><button type="button" className="button button-quiet button-small" disabled={!undoStack.length} onClick={undo}>Undo last decision</button></div>
      {session.suggestions.map((s) => {
        const blocked = needsEvidence(s);
        return <article className="suggestion-card" key={s.id} aria-label={`${s.section} suggestion`}>
          <div className="suggestion-head"><span className="suggestion-kind">{s.section}</span><span className={`confidence ${s.confidence}`}>{s.confidence} confidence</span><span className={`suggestion-status ${s.status}`}>{s.status.replaceAll("_", " ")}</span></div>
          <div className="diff-grid">
            <div><small>BEFORE</small><p>{s.originalText || "—"}</p>{s.originalText && <><small>WHAT CHANGES</small><SuggestionDiff originalText={s.originalText} proposedText={s.proposedText} /></>}</div>
            <div><small>PROPOSED · EDITABLE</small><textarea className="suggestion-edit" aria-label="Edit proposed résumé text" value={s.proposedText} onChange={(e) => edit(s.id, e.currentTarget.value)} /></div>
          </div>
          <p className="suggestion-rationale">{s.rationale}</p>
          <div className="evidence-label">SOURCE FACTS</div>
          {s.sourceFactIds.length ? <ul className="lib-facts">{s.sourceFactIds.map((id) => <li key={id}>{factText(session.base, id) ?? `Fact ${id.slice(0, 8)} (not found in these facts)`}</li>)}</ul> : <p className="lib-fine">No source facts cited.</p>}
          {s.matchedRequirements.length > 0 && <div className="evidence-label suggestion-matches">JOB REQUIREMENTS: {s.matchedRequirements.join(" · ")}</div>}
          {s.validationIssues.length > 0 && <div className="validation-warning">Flagged: {s.validationIssues.join("; ")}</div>}
          {blocked && <label className="field">Your evidence (required to include this change)<input value={evidence[s.id] ?? ""} onChange={(e) => { const value = e.target.value; setEvidence((cur) => ({ ...cur, [s.id]: value })); }} placeholder="Where this is documented, e.g. 2024 performance review" /></label>}
          <p className="edit-caveat">Manual edits are not re-checked. Accept only wording you can verify against the source facts.</p>
          <div className="suggestion-buttons">
            {s.status === "accepted" || s.status === "rejected"
              ? <button type="button" className="button button-quiet button-small" onClick={() => decide(s.id, session.initial[s.id] ?? "needs_review")}>Reconsider</button>
              : <button type="button" className="button button-quiet button-small" onClick={() => decide(s.id, "rejected")}>Reject</button>}
            <button type="button" className="button button-primary button-small" disabled={s.status === "accepted" || (blocked && !evidence[s.id]?.trim())} onClick={() => decide(s.id, "accepted")}>Accept change</button>
          </div>
        </article>;
      })}
      <details className="lib-details"><summary>Whole résumé: before and after</summary><DocumentDiff before={profileToText(session.base)} after={profileToText(draft)} /></details>
      <div className="inline-add"><button type="button" className="button button-quiet button-small" disabled={!jd.trim() || Boolean(busy)} onClick={() => void checkAts("draft")}>{busy === "ats" ? "Checking…" : "Run ATS check on this draft"}</button></div>
      {ats && <AtsFindings report={ats.report} checkedAt={ats.checkedAt} />}
      {claims.length > 0 && <div className="validation-warning">Unsupported statements are included: {claims.join(" · ")}. Add evidence or reconsider them; the draft cannot be approved until they are resolved.</div>}
    </fieldset>}

    {tailorOn && session && draft && <fieldset className="lib-step">
      <legend>5 · Save as a new version</legend>
      <div className="field-grid two">
        <label className="field">Version name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field">File type<select value={format} onChange={(e) => setFormat(e.target.value as "pdf" | "docx")}><option value="pdf">PDF</option><option value="docx">DOCX</option></select></label>
      </div>
      <p className="lib-fine">Saved as a draft linked to “{source?.name}” and this job. The source file is never changed.</p>
      <button type="button" className="button button-primary button-small" disabled={Boolean(busy) || !name.trim()} onClick={() => void saveDraft()}>{busy === "save" ? "Saving…" : "Save as new draft"}</button>
      {saved && <div className="lib-saved" data-testid={`version-${saved.id}`}>
        <strong>{saved.name}</strong> <span className={`lib-status ${saved.status}`}>{saved.status}</span>
        <small>{saved.file.fileName} · {fileKind(saved.file)}</small>
        {(saved.unsupportedClaims ?? []).map((claim) => <div className="validation-warning" key={claim}>Unsupported: {claim} <button type="button" className="text-button" onClick={() => void resolveSavedClaim(claim)}>I have evidence</button></div>)}
        {saved.status === "draft" && <div className="inline-add">
          <button type="button" className="button button-primary button-small" disabled={Boolean(busy) || Boolean(saved.unsupportedClaims?.length)} onClick={() => void approveAndUse()}>Approve and use for this application</button>
          <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} onClick={() => void discardSaved()}>Discard draft</button>
        </div>}
      </div>}
    </fieldset>}
  </div>;
}
