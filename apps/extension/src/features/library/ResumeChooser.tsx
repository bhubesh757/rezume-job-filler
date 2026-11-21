// Chooses which résumé file is used for an application. Works standalone: it loads and saves the library itself.
// Only attachable versions (uploads, or approved versions) are ever passed to onSelect.
import { useEffect, useId, useState } from "react";
import type { AtsReport } from "@rezume/contracts";
import AtsFindings from "./AtsFindings";
import TailorForJob from "./TailorForJob";
import { approveVersion, discardDraft, fileKind, isAttachable, listChoices, selectForAutofill } from "./library";
import { importIntoLibrary, profileOfVersion, readActivePageText, requestAts, SEND_WARNING, useLibrary } from "./useLibrary";
import type { ResumeChoiceKind, ResumeChooserProps, ResumeVersion } from "./types";
import "./library.css";

const OPTIONS: Array<{ kind: ResumeChoiceKind; title: string; description: string }> = [
  { kind: "tailor-for-job", title: "Create or tailor a résumé for this job", description: "Start from a résumé you uploaded. Optionally get AI suggestions for this job, review each change, and save the result as a new version. With tailoring off, no AI is used." },
  { kind: "use-uploaded", title: "Use a résumé I already uploaded", description: "Attach an original file exactly as you uploaded it. Nothing is copied or changed." },
  { kind: "use-app-version", title: "Use a résumé changed or tailored in this app", description: "Pick an exact saved version. It is used as-is and never re-tailored unless you start a new tailoring." },
];

const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function ResumeChooser({ profile, jobDescription, onSelect, selectedId }: ResumeChooserProps) {
  const lib = useLibrary();
  const { library, loaded, commit } = lib;
  const groupId = useId();
  const selected = library.versions.find((v) => v.id === selectedId);
  const initialKind: ResumeChoiceKind | undefined = selected ? (selected.origin === "uploaded" ? "use-uploaded" : "use-app-version") : undefined;
  const [kind, setKind] = useState<ResumeChoiceKind | undefined>(initialKind);
  const [notice, setNotice] = useState("");
  useEffect(() => { if (!kind && initialKind) setKind(initialKind); }, [kind, initialKind]);
  const [busy, setBusy] = useState(false);
  const lastUsed = !selectedId && library.selectedForAutofillId ? library.versions.find((v) => v.id === library.selectedForAutofillId && isAttachable(v)) : undefined;

  async function act(task: () => Promise<void>) {
    setBusy(true);
    try { await task(); } catch (error) { setNotice(error instanceof Error ? error.message : "That did not work. Try again."); } finally { setBusy(false); }
  }

  async function use(version: ResumeVersion) {
    if (!isAttachable(version)) { setNotice("Approve this draft before using it in an application."); return; }
    await commit((current) => selectForAutofill(current, version.id));
    onSelect(version);
    setNotice(`Using “${version.name}” (${version.file.fileName}) for this application.`);
  }

  const clear = () => act(async () => { await commit((current) => selectForAutofill(current, undefined)); onSelect(undefined); setNotice("No résumé selected."); });

  const importUpload = (file?: File) => file && act(async () => {
    const { version, duplicate } = await importIntoLibrary(commit, file);
    setNotice(duplicate ? `That file is already in your library as “${version.name}”; nothing was duplicated.` : `“${version.name}” was added exactly as uploaded.`);
  });

  const list = kind && kind !== "tailor-for-job" ? listChoices(library, kind) : [];

  return <section className="lib-chooser" aria-labelledby={`${groupId}-title`}>
    <div className="lib-chooser-head">
      <h3 id={`${groupId}-title`}>Résumé for this application</h3>
      {selected && <p className="lib-current">Selected: <strong>{selected.name}</strong> · {selected.file.fileName} <button type="button" className="text-button" onClick={() => void clear()}>Clear</button></p>}
      {lastUsed && <p className="lib-current">Last used: <strong>{lastUsed.name}</strong> <button type="button" className="text-button" onClick={() => void act(() => use(lastUsed))}>Use it again</button></p>}
    </div>

    <div role="radiogroup" aria-label="How do you want to choose a résumé?" className="lib-options">
      {OPTIONS.map((option) => <label key={option.kind} className={`lib-option ${kind === option.kind ? "selected" : ""}`}>
        <input type="radio" name={`${groupId}-kind`} value={option.kind} data-testid={`choice-${option.kind}`} checked={kind === option.kind} onChange={() => setKind(option.kind)} aria-describedby={`${groupId}-${option.kind}-desc`} />
        <span><strong>{option.title}</strong><small id={`${groupId}-${option.kind}-desc`}>{option.description}</small></span>
      </label>)}
    </div>

    {notice && <p className="lib-notice" role="status">{notice}</p>}
    {!loaded && <p className="lib-fine">Loading your résumé library…</p>}

    {kind === "tailor-for-job" && <TailorForJob lib={lib} profile={profile} jobDescription={jobDescription} onUse={(v) => act(() => use(v))} onNotice={setNotice} />}

    {kind === "use-uploaded" && <div className="lib-flow">
      {loaded && !list.length && <p className="lib-fine">No uploaded résumés yet. Import one: it is kept exactly as uploaded.</p>}
      <div role="radiogroup" aria-label="Uploaded résumés" className="lib-versions">
        {list.map((v) => <label key={v.id} className={`lib-version ${selectedId === v.id ? "selected" : ""}`}>
          <input type="radio" name={`${groupId}-uploaded`} data-testid={`version-${v.id}`} checked={selectedId === v.id} disabled={busy} onChange={() => void act(() => use(v))} />
          <span className="lib-version-main"><strong>{v.name}</strong><small>{v.file.fileName} · {fileKind(v.file)} · uploaded {date(v.createdAt)}</small></span>
          <span className={`lib-status ${v.status}`}>{v.status === "approved" ? "original" : v.status}</span>
        </label>)}
      </div>
      <label className="button button-quiet button-small lib-upload">Import a résumé file<input type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" disabled={busy} onChange={(e) => { void importUpload(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} /></label>
      {selected?.origin === "uploaded" && <OptionalAts version={selected} jobDescription={jobDescription} onNotice={setNotice} />}
    </div>}

    {kind === "use-app-version" && <div className="lib-flow">
      {loaded && !list.length && <p className="lib-fine">No tailored or edited versions yet. Use “Create or tailor a résumé for this job” to make one.</p>}
      <div role="radiogroup" aria-label="Versions made in this app" className="lib-versions">
        {list.map((v) => {
          const attachable = isAttachable(v);
          const job = [v.job?.title, v.job?.company].filter(Boolean).join(" at ");
          return <div key={v.id} className={`lib-version ${selectedId === v.id ? "selected" : ""}`}>
            <label className="lib-version-pick">
              <input type="radio" name={`${groupId}-app`} data-testid={`version-${v.id}`} checked={selectedId === v.id} disabled={!attachable || busy} onChange={() => void act(() => use(v))} aria-describedby={attachable ? undefined : `${groupId}-${v.id}-why`} />
              <span className="lib-version-main"><strong>{v.name}</strong><small>{v.origin} · {date(v.createdAt)}{job ? ` · ${job}` : ""} · {fileKind(v.file)}</small></span>
              <span className={`lib-status ${v.status}`}>{v.status}</span>
            </label>
            {!attachable && v.status === "draft" && <div className="lib-version-actions">
              <small id={`${groupId}-${v.id}-why`}>{v.unsupportedClaims?.length ? `Has ${v.unsupportedClaims.length} unsupported statement(s); resolve them in the Resume tab library.` : "Drafts must be approved before they can be attached."}</small>
              <button type="button" className="button button-quiet button-small" disabled={busy || Boolean(v.unsupportedClaims?.length)} onClick={() => void act(async () => { await commit((c) => approveVersion(c, v.id)); setNotice(`“${v.name}” approved. Select it to use it.`); })}>Approve</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => void act(async () => { if (!window.confirm(`Discard the draft “${v.name}”?`)) return; await commit((c) => discardDraft(c, v.id)); setNotice("Draft discarded."); })}>Discard draft</button>
            </div>}
          </div>;
        })}
      </div>
      {selected && selected.origin !== "uploaded" && <OptionalAts version={selected} jobDescription={jobDescription ?? selected.job?.description} onNotice={setNotice} />}
    </div>}
  </section>;
}

/** Optional ATS check for a version used as-is. The version itself is never modified. */
function OptionalAts({ version, jobDescription, onNotice }: { version: ResumeVersion; jobDescription?: string; onNotice(text: string): void }) {
  const [jd, setJd] = useState(jobDescription ?? "");
  const [result, setResult] = useState<{ id: string; checkedAt: string; report: AtsReport }>();
  const [busy, setBusy] = useState(false);
  const shown = result?.id === version.id ? result : version.ats ? { id: version.id, ...version.ats } : undefined;
  async function run(task: () => Promise<void>) {
    setBusy(true);
    try { await task(); } catch (error) { onNotice(error instanceof Error ? error.message : "The check could not run."); } finally { setBusy(false); }
  }
  return <details className="lib-details">
    <summary>Optional: ATS check for “{version.name}”</summary>
    <label className="field">Job description<textarea rows={4} value={jd} onChange={(e) => setJd(e.target.value)} placeholder="Paste the role, or read it from the page." /></label>
    <div className="inline-add">
      <button type="button" className="button button-quiet button-small" disabled={busy} onClick={() => void run(async () => setJd(await readActivePageText()))}>Read from this page</button>
      <button type="button" className="button button-quiet button-small" disabled={busy || !jd.trim()} onClick={() => void run(async () => {
        if (!window.confirm(SEND_WARNING)) return;
        const facts = await profileOfVersion(version);
        if (!facts) throw new Error("Text could not be read from this file, so it cannot be checked.");
        setResult({ id: version.id, checkedAt: new Date().toISOString(), report: await requestAts(facts, jd) });
      })}>{busy ? "Checking…" : "Run ATS check"}</button>
    </div>
    {shown && <AtsFindings report={shown.report} checkedAt={shown.checkedAt} />}
  </details>;
}

export default ResumeChooser;
