// Résumé library section for the Resume tab: every stored version, grouped by original upload.
// Originals and approved versions can never be removed here; only drafts can be discarded.
import { useState } from "react";
import type { ResumeProfile } from "@rezume/contracts";
import { buildDocxFile, buildPdfFile } from "../resume/exporter";
import { downloadStoredFile } from "./files";
import { approveVersion, createDraftVersion, discardDraft, fileKind, renameVersion, restoreVersion, updateDraft, versionHistory } from "./library";
import { useLibrary } from "./useLibrary";
import type { ResumeVersion } from "./types";
import "./library.css";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function LibraryPanel({ profile, onNotice }: { profile: ResumeProfile; onNotice(text: string): void }) {
  const { library, loaded, commit } = useLibrary();
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [openHistory, setOpenHistory] = useState<string>();
  const [busy, setBusy] = useState(false);
  const roots = library.versions.filter((v) => v.origin === "uploaded").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [editParent, setEditParent] = useState("");

  async function act(task: () => Promise<void>) {
    setBusy(true);
    try { await task(); } catch (error) { onNotice(error instanceof Error ? error.message : "That did not work. Try again."); } finally { setBusy(false); }
  }

  const saveRename = () => renaming && act(async () => {
    await commit((lib) => renameVersion(lib, renaming.id, renaming.name));
    setRenaming(undefined);
  });

  const restore = (v: ResumeVersion) => act(async () => {
    await commit((lib) => restoreVersion(lib, v.id).library);
    onNotice(`A new draft was made from “${v.name}”. The earlier version is unchanged.`);
  });

  const discard = (v: ResumeVersion) => act(async () => {
    if (!window.confirm(`Discard the draft “${v.name}”? This cannot be undone.`)) return;
    await commit((lib) => discardDraft(lib, v.id));
    onNotice("Draft discarded.");
  });

  const approve = (v: ResumeVersion) => act(async () => {
    await commit((lib) => approveVersion(lib, v.id));
    onNotice(`“${v.name}” approved. It can now be attached to applications and will be kept.`);
  });

  const resolveClaim = (v: ResumeVersion, claim: string) => act(async () => {
    const note = window.prompt("Where can this statement be verified? (for example: offer letter, performance review). Leave blank to cancel.");
    if (!note?.trim()) return;
    await commit((lib) => updateDraft(lib, v.id, { unsupportedClaims: (v.unsupportedClaims ?? []).filter((c) => c !== claim) }));
  });

  const saveEdited = (format: "pdf" | "docx") => act(async () => {
    const parent = roots.find((v) => v.id === editParent) ?? roots[0];
    if (!parent) throw new Error("Import a résumé first; edited versions are linked to an original upload.");
    const name = `${profile.contact.fullName || "Resume"} – edited ${new Date().toLocaleDateString()}`;
    const file = format === "pdf" ? await buildPdfFile(profile, "clear", undefined, name) : await buildDocxFile(profile, "clear", undefined, name);
    await commit((lib) => createDraftVersion(lib, { parentVersionId: parent.id, name, origin: "edited", file, profile }).library);
    onNotice(`Saved your Resume tab content as a draft version of “${parent.name}”. Approve it to attach it to applications.`);
  });

  function row(v: ResumeVersion, nested: boolean) {
    const job = [v.job?.title, v.job?.company].filter(Boolean).join(" at ");
    const isRenaming = renaming?.id === v.id;
    return <li key={v.id} className={`lib-row ${nested ? "nested" : ""}`} data-testid={`library-row-${v.id}`}>
      <div className="lib-row-main">
        {isRenaming
          ? <form className="lib-rename" onSubmit={(e) => { e.preventDefault(); void saveRename(); }}>
            <label className="sr-only" htmlFor={`rename-${v.id}`}>New name for {v.name}</label>
            <input id={`rename-${v.id}`} value={renaming.name} autoFocus onChange={(e) => setRenaming({ id: v.id, name: e.target.value })} />
            <button type="submit" className="button button-primary button-small" disabled={busy || !renaming.name.trim()}>Save</button>
            <button type="button" className="text-button" onClick={() => setRenaming(undefined)}>Cancel</button>
          </form>
          : <strong>{v.name}</strong>}
        <small>{v.origin} · {fileKind(v.file)} · {v.file.fileName} · {when(v.createdAt)}{job ? ` · ${job}` : ""}</small>
        {(v.unsupportedClaims ?? []).map((claim) => <div className="validation-warning" key={claim}>Unsupported: {claim} {v.status === "draft" && <button type="button" className="text-button" onClick={() => void resolveClaim(v, claim)}>I have evidence</button>}</div>)}
      </div>
      <span className={`lib-status ${v.status}`}>{v.origin === "uploaded" ? "original" : v.status}</span>
      <div className="lib-row-actions">
        {!isRenaming && <button type="button" className="text-button" onClick={() => setRenaming({ id: v.id, name: v.name })} aria-label={`Rename ${v.name}`}>Rename</button>}
        <button type="button" className="text-button" onClick={() => downloadStoredFile(v.file)} aria-label={`Download ${v.name}`}>Download</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => void restore(v)} aria-label={`Restore ${v.name} as a new draft`}>Restore as draft</button>
        {v.status === "draft" && <button type="button" className="text-button" disabled={busy || Boolean(v.unsupportedClaims?.length)} onClick={() => void approve(v)}>Approve</button>}
        {v.status === "draft" && <button type="button" className="text-button danger" disabled={busy} onClick={() => void discard(v)}>Discard draft</button>}
      </div>
    </li>;
  }

  return <section className="form-card lib-panel" aria-labelledby="library-title">
    <div className="section-heading"><div><h2 id="library-title">Résumé library <span className="count-pill">{library.versions.length}</span></h2><p>Original uploads are kept exactly as uploaded. Tailored and edited versions are saved separately; approved versions are never overwritten.</p></div></div>
    {loaded && !roots.length && <p className="lib-fine">Import a résumé to start your library. The original file is stored on this device only.</p>}
    <ul className="lib-tree">
      {roots.map((root) => {
        const history = versionHistory(library, root.rootId);
        const derived = history.filter((v) => v.id !== root.id);
        const open = openHistory === root.rootId;
        return <li key={root.id} className="lib-group">
          <ul className="lib-tree">{row(root, false)}</ul>
          {derived.length > 0 && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpenHistory(open ? undefined : root.rootId)}>{open ? "Hide" : "Show"} history ({derived.length} version{derived.length === 1 ? "" : "s"})</button>}
          {open && <ol className="lib-tree lib-history" aria-label={`History of ${root.name}, oldest first`}>{derived.map((v) => row(v, true))}</ol>}
        </li>;
      })}
    </ul>
    {roots.length > 0 && <div className="lib-edited">
      <label className="field">Save the Resume tab as an edited version of<select value={editParent || roots[0].id} onChange={(e) => setEditParent(e.target.value)}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <div className="inline-add"><button type="button" className="button button-quiet button-small" disabled={busy} onClick={() => void saveEdited("pdf")}>Save as PDF draft</button><button type="button" className="button button-quiet button-small" disabled={busy} onClick={() => void saveEdited("docx")}>Save as DOCX draft</button></div>
    </div>}
  </section>;
}
