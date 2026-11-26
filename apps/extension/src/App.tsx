import { useEffect, useMemo, useState } from "react";
import type { AtsReport, ResumeProfile, TailoringResponse, TailoringSuggestion } from "@rezume/contracts";
import AutofillPanel from "./features/autofill/AutofillPanel";
import { createEmptyProfile, createSampleProfile, loadProfile, loadTailoredResume, saveProfile, saveTailoredResume, type SavedTailoredResume } from "./features/resume/storage";
import { extractResumeText, profileDraftFromText } from "./features/resume/importer";
import { DEFAULT_SECTION_ORDER, exportDocx, exportPdf, type ResumeSectionKey } from "./features/resume/exporter";
import PreExportChecklist from "./features/builder/PreExportChecklist";
import SuggestionDiff from "./features/tailoring/SuggestionDiff";
import ImportReviewList from "./features/profile/ImportReviewList";
import DeleteDataPanel from "./features/data/DeleteDataPanel";
import ConnectionSettings from "./features/connection/ConnectionSettings";
import { apiPost, DEFAULT_BASE_URL, loadConnection } from "./features/connection/apiConfig";
import { applySuggestion } from "./features/tailoring/applySuggestion";
import LibraryPanel from "./features/library/LibraryPanel";
import { encodeFile } from "./features/library/files";
import { addUploadedVersion, emptyLibrary } from "./features/library/library";
import { loadLibrary, notifyLibraryChanged, saveLibrary } from "./features/library/persist";

/** Home tools. The application journey is its own view, shown first whenever the active tab has a job or form. */
type Tab = "resume" | "tailor" | "ats";
type View = "home" | "journey";
type Template = "clear" | "editorial" | "compact";

const initialProfile = createSampleProfile();

export default function App() {
  const [profile, setProfile] = useState<ResumeProfile>(initialProfile);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [tailoredVersion, setTailoredVersion] = useState<SavedTailoredResume>();
  const [tab, setTab] = useState<Tab>("resume");
  const [view, setView] = useState<View>("home");
  const openHome = (next: Tab) => { setTab(next); setView("home"); };
  const [template, setTemplate] = useState<Template>("clear");
  const [sectionOrder, setSectionOrder] = useState<ResumeSectionKey[]>(DEFAULT_SECTION_ORDER);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("Sample content is synthetic. Replace it with your confirmed facts.");
  const [jobDescription, setJobDescription] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [tailoring, setTailoring] = useState<TailoringResponse>();
  const [report, setReport] = useState<AtsReport>();
  const [busy, setBusy] = useState(false);
  const [importPreview, setImportPreview] = useState("");
  const [pendingExport, setPendingExport] = useState<"pdf" | "docx">();
  const [apiBase, setApiBase] = useState(DEFAULT_BASE_URL);
  useEffect(() => { void loadConnection().then((connection) => setApiBase(connection.baseUrl)); }, []);
  const [pendingTailoredExport, setPendingTailoredExport] = useState<"pdf" | "docx">();

  // Journey-first: when the active tab shows an application form, or Autopilot starts / pauses / finishes there, show the journey.
  useEffect(() => {
    type Rt = { onMessage?: { addListener(l: (m: Record<string, unknown>) => void): void; removeListener(l: (m: Record<string, unknown>) => void): void } };
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: Rt } }).chrome?.runtime;
    const listener = (m: Record<string, unknown>) => {
      if (m.active !== true) return;
      if (m.type === "RJF_FORM_DETECTED" && typeof m.count === "number" && m.count > 0) setView("journey");
      const state = (m.run as { state?: string } | undefined)?.state;
      if (m.type === "RJF_AUTOPILOT_UPDATE" && (state === "detecting" || state === "paused" || state === "done")) setView("journey");
    };
    runtime?.onMessage?.addListener(listener);
    return () => runtime?.onMessage?.removeListener(listener);
  }, []);

  useEffect(() => {
    void loadProfile().then((saved) => {
      if (saved) { setProfile(saved); setNotice("Saved profile loaded from this browser."); }
      void loadTailoredResume().then(setTailoredVersion);
      setProfileLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!profileLoaded) return;
    setSaving(true);
    const timer = window.setTimeout(() => {
      void saveProfile({ ...profile, updatedAt: new Date().toISOString() }).finally(() => setSaving(false));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [profile, profileLoaded]);

  useEffect(() => {
    if (!profileLoaded || !tailoredVersion) return;
    const timer = window.setTimeout(() => void saveTailoredResume({ ...tailoredVersion, updatedAt: new Date().toISOString() }), 400);
    return () => window.clearTimeout(timer);
  }, [tailoredVersion, profileLoaded]);

  const factsCount = useMemo(() => profile.skills.length + profile.experience.length + profile.education.length + profile.projects.length + profile.certifications.length + Number(Boolean(profile.summary?.text)), [profile]);

  async function importFile(file?: File) {
    if (!file) return;
    setNotice("Reading this file locally…");
    try {
      const text = await extractResumeText(file);
      const draft = profileDraftFromText(text);
      setProfile(draft);
      setImportPreview(text);
      // Keep the original file, byte for byte, as an "uploaded" library version (no duplicates).
      let stored = "";
      try {
        const added = addUploadedVersion(await loadLibrary(), { name: file.name.replace(/\.[^.]+$/, ""), file: await encodeFile(file), profile: draft });
        if (!added.duplicate) await saveLibrary(added.library);
        stored = added.duplicate ? " This file was already in your résumé library." : " The original file was saved to your résumé library.";
      } catch (error) {
        stored = ` ${error instanceof Error ? error.message : "The original file could not be saved to the library."}`;
      }
      setNotice(`Imported draft created locally. Review every field before treating it as a confirmed fact.${stored}`);
      openHome("resume");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "That file could not be read.");
    }
  }

  async function requestTailoring() {
    if (!jobDescription.trim()) { setNotice("Add a job description before tailoring."); return; }
    if (!window.confirm("Send this resume profile and job description to the API configured for this extension? Continue only if you trust that API.")) return;
    setBusy(true); setTailoring(undefined); setNotice("Requesting source-linked suggestions…");
    try {
      const result = await apiPost<TailoringResponse>("/api/tailor", { profile, jobDescription, jobTitle });
      setTailoring(result);
      const now = new Date().toISOString();
      setTailoredVersion((current) => ({
        id: current?.id ?? crypto.randomUUID(), createdAt: current?.createdAt ?? now, updatedAt: now,
        sourceProfileId: profile.id, jobTitle: jobTitle.trim(), jobDescription,
        profile: structuredClone(profile),
      }));
      setNotice(result.suggestions.length ? "Suggestions are drafts. Review evidence and accept or reject each one." : "No safe, evidence-backed changes were returned.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `Tailoring API unavailable at ${apiBase}. Check the API connection; profile text was not logged.`);
    } finally { setBusy(false); }
  }

  async function requestAts() {
    if (!window.confirm("Send this resume profile and optional job description to the API configured for this extension? Continue only if you trust that API.")) return;
    setBusy(true); setReport(undefined); setNotice("Checking content and job alignment…");
    try {
      setReport(await apiPost<AtsReport>("/api/ats", { profile, jobDescription }));
      setNotice("Scores are explainable estimates, not an employer's ATS result.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `ATS API unavailable at ${apiBase}. Check the API connection; the score is not available yet.`);
    } finally { setBusy(false); }
  }

  function updateSuggestion(suggestion: TailoringSuggestion, status: "accepted" | "rejected") {
    if (status === "accepted" && suggestion.validationIssues.length) return;
    setTailoring((current) => current && ({ ...current, suggestions: current.suggestions.map((item) => item.id === suggestion.id ? { ...item, status } : item) }));
    if (status !== "accepted") return;
    if (!tailoredVersion) return;
    setTailoredVersion((v) => v && ({ ...v, profile: applySuggestion(v.profile, suggestion) }));
  }

  function addExperience() {
    setProfile((p) => ({ ...p, experience: [...p.experience, { id: crypto.randomUUID(), title: "", employer: "", bullets: [] }] }));
  }
  function addEducation() {
    setProfile((p) => ({ ...p, education: [...p.education, { id: crypto.randomUUID(), institution: "" }] }));
  }
  function moveSection(index: number, direction: -1 | 1) {
    const next = index + direction;
    if (next < 0 || next >= sectionOrder.length) return;
    setSectionOrder((current) => {
      const updated = [...current];
      [updated[index], updated[next]] = [updated[next], updated[index]];
      return updated;
    });
  }
  function previewSection(key: ResumeSectionKey) {
    if (key === "summary" && (profile.headline || profile.summary?.text)) return <section key={key}><h4>PROFILE</h4>{profile.headline && <p className="paper-headline">{profile.headline}</p>}{profile.summary?.text && <p>{profile.summary.text}</p>}</section>;
    if (key === "experience" && profile.experience.length) return <section key={key}><h4>EXPERIENCE</h4>{profile.experience.map((entry) => <div className="paper-entry" key={entry.id}><div className="paper-entry-head"><strong>{entry.title || "Role title"}</strong><span>{entry.startDate || ""}{entry.endDate ? ` — ${entry.endDate}` : entry.current ? " — Present" : ""}</span></div><div className="paper-employer">{entry.employer || "Organization"}</div>{entry.bullets.slice(0, 3).map((bullet) => <p key={bullet.id} className="paper-bullet">• {bullet.text}</p>)}</div>)}</section>;
    if (key === "education" && profile.education.length) return <section key={key}><h4>EDUCATION</h4>{profile.education.map((entry) => <p key={entry.id}><strong>{entry.degree} {entry.field}</strong><br />{entry.institution} {entry.endDate && `· ${entry.endDate}`}</p>)}</section>;
    if (key === "skills" && profile.skills.length) return <section key={key}><h4>SKILLS</h4><p>{profile.skills.map((skill) => skill.name).join(" · ")}</p></section>;
    if (key === "projects" && profile.projects.length) return <section key={key}><h4>PROJECTS</h4>{profile.projects.map((item) => <p key={item.id}><strong>{item.name}</strong>{item.details && ` — ${item.details}`}</p>)}</section>;
    if (key === "certifications" && profile.certifications.length) return <section key={key}><h4>CERTIFICATIONS</h4>{profile.certifications.map((item) => <p key={item.id}><strong>{item.name}</strong>{item.issuer && ` · ${item.issuer}`}</p>)}</section>;
    return null;
  }

  const tabs: Array<{ id: Tab; label: string; icon: string }> = [
    { id: "resume", label: "Resume", icon: "01" }, { id: "tailor", label: "Tailor", icon: "02" },
    { id: "ats", label: "ATS check", icon: "03" },
  ];

  const focusEditor = (targetId: string) => {
    // Targets may be an entry id or a bullet id; resolve bullets to the role that holds them.
    const owner = profile.experience.find((e) => e.bullets.some((b) => b.id === targetId))?.id ?? targetId;
    const card = targetId === profile.summary?.id ? document.getElementById("entry-summary") : document.getElementById(`entry-${owner}`);
    if (!card) return;
    card.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    card.querySelector<HTMLElement>("input, textarea, select")?.focus({ preventScroll: true });
  };

  return <main className={`workspace ${view === "journey" ? "is-journey" : "is-home"}`}>
    <header className="topbar">
      <a className="brand" href="#resume" onClick={(event) => { event.preventDefault(); openHome("resume"); }} aria-label="Rezume home">
        <span className="brand-mark">r.</span><span>rezume<span className="brand-light">/workbench</span></span>
      </a>
      <div className="topbar-right">{view === "journey"
        ? <button type="button" className="view-toggle" onClick={() => setView("home")} aria-label="Home: résumé, tailoring, ATS check and library">⌂ Home</button>
        : <button type="button" className="view-toggle is-apply" onClick={() => setView("journey")} aria-label="Back to the application on this tab">Application ›</button>}<span className="local-indicator"><i /> LOCAL PROFILE</span><span className="save-state">{saving ? "Saving…" : "Saved on this device"}</span><button className="avatar" title="Personal workspace">R</button></div>
    </header>

    <div className="app-layout">
      <aside className="sidebar" hidden={view !== "home"}>
        <div className="side-label">WORKSPACE</div>
        <nav className="main-nav" aria-label="Workspace sections">
          {tabs.map((item) => <button key={item.id} className={`nav-item ${tab === item.id ? "active" : ""}`} onClick={() => setTab(item.id)}>
            <span className="nav-index">{item.icon}</span><span>{item.label}</span>{item.id === "resume" && <span className="nav-dot" />}
          </button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="data-card"><div className="data-icon">◌</div><strong>Your data stays yours</strong><p>Resume edits stay in this browser. AI requests are sent only after you choose to run them.</p></div>
          <DeleteDataPanel onDeleted={() => { setProfile(createEmptyProfile()); setTailoredVersion(undefined); setImportPreview(""); setPendingExport(undefined); notifyLibraryChanged(emptyLibrary()); setNotice("Local data deleted. Add only facts you can verify."); }} />
          <div className="side-foot">PERSONAL EDITION <span>v0.8</span></div>
        </div>
      </aside>

      <section className="content-area">
        {view === "home" && <>
        <div className="page-head"><div><div className="eyebrow">{tab === "resume" ? "HOME · YOUR MATERIALS" : "HOME · TOOLS"}</div><h1>{tab === "resume" ? "Resume workspace" : tab === "tailor" ? "Tailor for a role" : "Readiness check"}</h1><p>{tab === "resume" ? "Build a clear, fact-based resume that sounds like you." : tab === "tailor" ? "Make a targeted draft and review every source-linked change." : "See what is easy to parse and where the evidence can improve."}</p></div>
          <div className="page-actions">{tab === "resume" && <><label className="button button-quiet upload-button">↑ Import resume<input type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={(event) => void importFile(event.currentTarget.files?.[0])} /></label><button className="button button-primary" onClick={() => { setTab("resume"); setPendingExport("pdf"); }}>Export PDF <span>↗</span></button></>}</div>
        </div>

        <div className={`notice ${notice.includes("synthetic") ? "notice-sample" : ""}`} role="status"><span className="notice-icon">{notice.includes("unavailable") ? "!" : "i"}</span><span>{notice}</span></div>

        {tab === "resume" && <div className="resume-grid">
          <div className="editor-column">
            {pendingExport && <PreExportChecklist profile={profile} format={pendingExport} sectionOrder={sectionOrder} onEdit={focusEditor}
              onCancel={() => setPendingExport(undefined)}
              onExport={() => {
                const format = pendingExport;
                setPendingExport(undefined);
                if (format === "pdf") { void exportPdf(profile, template, sectionOrder); setNotice("PDF exported. Check page breaks before sending it."); }
                else { void exportDocx(profile, template, sectionOrder); setNotice("DOCX exported. Open it once to check the layout before sending it."); }
              }} />}
            <LibraryPanel profile={profile} onNotice={setNotice} />
            <ImportReviewList profile={profile} onChange={setProfile} onEdit={focusEditor} />
            <div className="section-heading"><div><h2>Profile details</h2><p>These are the facts your drafts are built from.</p></div><button className="text-button" onClick={() => { setProfile(createEmptyProfile()); setImportPreview(""); setTailoredVersion(undefined); void saveTailoredResume(undefined); setNotice("Blank profile created. Add only facts you can verify."); }}>Start fresh</button></div>
            <div className="form-card">
              <div className="form-section-title"><span className="section-symbol">✳</span><div><strong>Basics</strong><small>Name and ways to reach you</small></div></div>
              <div className="field-grid two">
                <label className="field">Full name<input value={profile.contact.fullName} onChange={(e) => setProfile((p) => ({ ...p, contact: { ...p.contact, fullName: e.target.value } }))} placeholder="Your full name" /></label>
                <label className="field">Professional headline<input value={profile.headline ?? ""} onChange={(e) => setProfile((p) => ({ ...p, headline: e.target.value }))} placeholder="e.g. Product designer" /></label>
                <label className="field">Email<input type="email" value={profile.contact.email ?? ""} onChange={(e) => setProfile((p) => ({ ...p, contact: { ...p.contact, email: e.target.value } }))} placeholder="name@example.com" /></label>
                <label className="field">Phone<input value={profile.contact.phone ?? ""} onChange={(e) => setProfile((p) => ({ ...p, contact: { ...p.contact, phone: e.target.value } }))} placeholder="Optional" /></label>
                <label className="field">Location<input value={profile.contact.location ?? ""} onChange={(e) => setProfile((p) => ({ ...p, contact: { ...p.contact, location: e.target.value } }))} placeholder="City, region" /></label>
                <label className="field">Website or portfolio<input value={profile.contact.website ?? ""} onChange={(e) => setProfile((p) => ({ ...p, contact: { ...p.contact, website: e.target.value } }))} placeholder="https://" /></label>
                {(["LinkedIn", "GitHub"] as const).map((site) => <label className="field" key={site}>{site} URL<input type="url" value={profile.contact.links.find((link) => link.label === site)?.url ?? ""} onChange={(e) => { const url = e.target.value; setProfile((p) => ({ ...p, contact: { ...p.contact, links: [...p.contact.links.filter((link) => link.label !== site), ...(url.trim() ? [{ label: site, url }] : [])] } })); }} placeholder={site === "LinkedIn" ? "https://linkedin.com/in/…" : "https://github.com/…"} /></label>)}
              </div>
              <label className="field field-spaced" id="entry-summary">Summary<textarea rows={4} value={profile.summary?.text ?? ""} onChange={(e) => setProfile((p) => ({ ...p, summary: e.target.value ? { id: p.summary?.id ?? crypto.randomUUID(), text: e.target.value, sourceType: "user", confidence: "high", sourceFactIds: p.summary?.sourceFactIds ?? [] } : undefined }))} placeholder="A short introduction based on your experience and strengths." /></label>
              <div className="field-foot">Keep it specific and verifiable. You can edit AI suggestions before saving them.</div>
            </div>

            <div className="form-card">
              <div className="form-section-title"><span className="section-symbol">⌘</span><div><strong>Skills</strong><small>Separate each skill with a comma</small></div></div>
              <label className="field"><span className="sr-only">Skills</span><textarea rows={2} value={profile.skills.map((s) => s.name).join(", ")} onChange={(e) => setProfile((p) => ({ ...p, skills: e.target.value.split(",").map((name) => name.trim()).filter(Boolean).map((name) => p.skills.find((skill) => skill.name.toLowerCase() === name.toLowerCase()) ?? ({ id: crypto.randomUUID(), name, sourceType: "user" as const, confidence: "high" as const })) }))} placeholder="Research, Figma, prototyping…" /></label>
              <div className="chip-row">{profile.skills.slice(0, 8).map((skill) => <span className="skill-chip" key={skill.id}>{skill.name}</span>)}{profile.skills.length > 8 && <span className="skill-chip more">+{profile.skills.length - 8}</span>}</div>
            </div>

            <div className="section-heading section-heading-tight"><div><h2>Experience <span className="count-pill">{profile.experience.length}</span></h2><p>Use bullets to describe what you did. Metrics should come from your records.</p></div><button className="button button-quiet button-small" onClick={addExperience}>＋ Add role</button></div>
            {profile.experience.map((entry) => <div className="form-card entry-card" id={`entry-${entry.id}`} key={entry.id}>
              <button className="remove-button" aria-label="Remove role" onClick={() => setProfile((p) => ({ ...p, experience: p.experience.filter((item) => item.id !== entry.id) }))}>×</button>
              <div className="field-grid two">
                <label className="field">Role title<input value={entry.title} onChange={(e) => setProfile((p) => ({ ...p, experience: p.experience.map((item) => item.id === entry.id ? { ...item, title: e.target.value } : item) }))} placeholder="Role title" /></label>
                <label className="field">Employer<input value={entry.employer} onChange={(e) => setProfile((p) => ({ ...p, experience: p.experience.map((item) => item.id === entry.id ? { ...item, employer: e.target.value } : item) }))} placeholder="Organization" /></label>
                <label className="field">Start date<input value={entry.startDate ?? ""} onChange={(e) => setProfile((p) => ({ ...p, experience: p.experience.map((item) => item.id === entry.id ? { ...item, startDate: e.target.value } : item) }))} placeholder="YYYY-MM" /></label>
                <label className="field">End date<input value={entry.current ? "Present" : entry.endDate ?? ""} onChange={(e) => setProfile((p) => ({ ...p, experience: p.experience.map((item) => item.id === entry.id ? { ...item, endDate: e.target.value, current: e.target.value.toLowerCase() === "present" } : item) }))} placeholder="YYYY-MM or Present" /></label>
              </div>
              <label className="field field-spaced">Accomplishments<textarea rows={3} value={entry.bullets.map((b) => b.text).join("\n")} onChange={(e) => setProfile((p) => ({ ...p, experience: p.experience.map((item) => item.id === entry.id ? { ...item, bullets: e.target.value.split("\n").map((text, index) => ({ id: item.bullets[index]?.id ?? crypto.randomUUID(), text, sourceFactIds: item.bullets[index]?.sourceFactIds ?? [], sourceType: item.bullets[index]?.sourceType ?? "user", confidence: item.bullets[index]?.confidence ?? "high" })).filter((b) => b.text.trim()) } : item) }))} placeholder="One accomplishment per line" /></label>
            </div>)}

            <div className="section-heading section-heading-tight"><div><h2>Education <span className="count-pill">{profile.education.length}</span></h2><p>List relevant qualifications and study.</p></div><button className="button button-quiet button-small" onClick={addEducation}>＋ Add education</button></div>
            {profile.education.map((entry) => <div className="form-card education-row" id={`entry-${entry.id}`} key={entry.id}>
              <button className="remove-button" aria-label="Remove education" onClick={() => setProfile((p) => ({ ...p, education: p.education.filter((item) => item.id !== entry.id) }))}>×</button>
              <div className="field-grid two"><label className="field">Institution<input value={entry.institution} onChange={(e) => setProfile((p) => ({ ...p, education: p.education.map((item) => item.id === entry.id ? { ...item, institution: e.target.value } : item) }))} /></label><label className="field">Degree<input value={entry.degree ?? ""} onChange={(e) => setProfile((p) => ({ ...p, education: p.education.map((item) => item.id === entry.id ? { ...item, degree: e.target.value } : item) }))} /></label><label className="field">Field of study<input value={entry.field ?? ""} onChange={(e) => setProfile((p) => ({ ...p, education: p.education.map((item) => item.id === entry.id ? { ...item, field: e.target.value } : item) }))} /></label><label className="field">End year<input value={entry.endDate ?? ""} onChange={(e) => setProfile((p) => ({ ...p, education: p.education.map((item) => item.id === entry.id ? { ...item, endDate: e.target.value } : item) }))} /></label></div>
            </div>)}

            <div className="section-heading section-heading-tight"><div><h2>Projects & certifications</h2><p>Add only items you can substantiate.</p></div><div className="inline-add"><button className="button button-quiet button-small" onClick={() => setProfile((p) => ({ ...p, projects: [...p.projects, { id: crypto.randomUUID(), name: "", sourceType: "user", confidence: "high" }] }))}>＋ Project</button><button className="button button-quiet button-small" onClick={() => setProfile((p) => ({ ...p, certifications: [...p.certifications, { id: crypto.randomUUID(), name: "", sourceType: "user", confidence: "high" }] }))}>＋ Certification</button></div></div>
            {profile.projects.map((project) => <div className="form-card education-row" id={`entry-${project.id}`} key={project.id}><button className="remove-button" aria-label="Remove project" onClick={() => setProfile((p) => ({ ...p, projects: p.projects.filter((item) => item.id !== project.id) }))}>×</button><div className="field-grid two"><label className="field">Project name<input value={project.name} onChange={(e) => setProfile((p) => ({ ...p, projects: p.projects.map((item) => item.id === project.id ? { ...item, name: e.target.value } : item) }))} /></label><label className="field">Link<input value={project.url ?? ""} onChange={(e) => setProfile((p) => ({ ...p, projects: p.projects.map((item) => item.id === project.id ? { ...item, url: e.target.value } : item) }))} /></label></div><label className="field field-spaced">Details<textarea rows={2} value={project.details ?? ""} onChange={(e) => setProfile((p) => ({ ...p, projects: p.projects.map((item) => item.id === project.id ? { ...item, details: e.target.value } : item) }))} /></label></div>)}
            {profile.certifications.map((cert) => <div className="form-card education-row" id={`entry-${cert.id}`} key={cert.id}><button className="remove-button" aria-label="Remove certification" onClick={() => setProfile((p) => ({ ...p, certifications: p.certifications.filter((item) => item.id !== cert.id) }))}>×</button><div className="field-grid two"><label className="field">Certification<input value={cert.name} onChange={(e) => setProfile((p) => ({ ...p, certifications: p.certifications.map((item) => item.id === cert.id ? { ...item, name: e.target.value } : item) }))} /></label><label className="field">Issuer<input value={cert.issuer ?? ""} onChange={(e) => setProfile((p) => ({ ...p, certifications: p.certifications.map((item) => item.id === cert.id ? { ...item, issuer: e.target.value } : item) }))} /></label></div></div>)}
            {importPreview && <details className="import-source"><summary>Imported text source (local preview)</summary><pre>{importPreview.slice(0, 18000)}{importPreview.length > 18000 ? "\n… text preview truncated" : ""}</pre></details>}
            <div className="bottom-actions"><button className="button button-quiet" onClick={() => setPendingExport("docx")}>↓ Export DOCX</button><button className="button button-primary" onClick={() => { setTab("resume"); setPendingExport("pdf"); }}>Export PDF <span>↗</span></button></div>
          </div>

          <aside className="preview-column">
            <div className="preview-head"><div><div className="eyebrow">LIVE PREVIEW</div><strong>Your resume</strong></div><span className="preview-status">● DRAFT</span></div>
            <div className="template-select" role="radiogroup" aria-label="Resume template">
              {[{ id: "clear" as const, label: "Clear" }, { id: "editorial" as const, label: "Editorial" }, { id: "compact" as const, label: "Compact" }].map((item) => <button key={item.id} role="radio" aria-checked={template === item.id} className={`template-option ${template === item.id ? "selected" : ""}`} onClick={() => setTemplate(item.id)}><span className={`template-thumb ${item.id}`}><i /><i /><i /><i /></span><span>{item.label}</span>{template === item.id && <b>✓</b>}</button>)}
            </div>
            <details className="order-control"><summary>Reorder resume sections</summary><div>{sectionOrder.map((key, index) => <div className="order-row" key={key}><span>{index + 1}. {key === "summary" ? "Profile" : key[0].toUpperCase() + key.slice(1)}</span><div><button aria-label={`Move ${key} up`} disabled={index === 0} onClick={() => moveSection(index, -1)}>↑</button><button aria-label={`Move ${key} down`} disabled={index === sectionOrder.length - 1} onClick={() => moveSection(index, 1)}>↓</button></div></div>)}</div></details>
            <div className={`resume-paper template-${template}`}>
              <h3>{profile.contact.fullName || "Your name"}</h3>
              <div className="paper-contact">{[profile.contact.location, profile.contact.email, profile.contact.phone].filter(Boolean).join(" · ")}</div>
              {sectionOrder.map((key) => previewSection(key))}
              {!factsCount && <p className="paper-empty">Add profile details to preview your resume.</p>}
              <div className="paper-foot">RESUME PREVIEW · REVIEW BEFORE EXPORT</div>
            </div>
            <div className="score-mini"><div className="mini-icon">✧</div><div><strong>{factsCount} profile sections</strong><small>Completeness and ATS checks are available in the next tab.</small></div><button onClick={() => setTab("ats")} aria-label="Open ATS check">↗</button></div>
          </aside>
        </div>}

        {tab === "tailor" && <section className="work-panel">
          <div className="work-intro"><span className="large-icon teal">✳</span><div><h2>A targeted version, still your facts</h2><p>Paste a job description. Suggestions should cite profile facts and stay in draft until you approve them.</p></div></div>
          {tailoredVersion && <div className="form-card tailored-copy-card"><div className="section-heading"><div><h2>Saved tailored copy</h2><p>Separate from your original profile · source profile {tailoredVersion.sourceProfileId.slice(0, 8)} · {tailoredVersion.jobTitle || "Untitled role"}</p></div><button className="text-button" onClick={() => { setTailoredVersion(undefined); void saveTailoredResume(undefined); setNotice("Saved tailored copy removed from this browser."); }}>Remove copy</button></div><p>Accepted suggestions update this local version only. It is linked to the job description saved on this device.</p><div className="inline-add"><button className="button button-quiet button-small" onClick={() => setPendingTailoredExport("docx")}>Export tailored DOCX</button><button className="button button-primary button-small" onClick={() => setPendingTailoredExport("pdf")}>Export tailored PDF</button></div>{pendingTailoredExport && <PreExportChecklist profile={tailoredVersion.profile} format={pendingTailoredExport} sectionOrder={sectionOrder} onCancel={() => setPendingTailoredExport(undefined)} onExport={() => { const format = pendingTailoredExport; setPendingTailoredExport(undefined); if (format === "pdf") void exportPdf(tailoredVersion.profile, template, sectionOrder); else void exportDocx(tailoredVersion.profile, template, sectionOrder); setNotice(`Tailored ${format.toUpperCase()} exported locally.`); }} />}</div>}
          <ConnectionSettings onSaved={(connection) => setApiBase(connection.baseUrl)} />
          <div className="form-card"><div className="field-grid two"><label className="field">Role title (optional)<input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="e.g. Senior Product Designer" /></label><label className="field">API address<output className="api-address">{apiBase}</output></label></div><label className="field field-spaced">Job description<textarea rows={11} value={jobDescription} onChange={(e) => setJobDescription(e.target.value)} placeholder="Paste the role description here. Page text is treated as untrusted input." /></label><div className="privacy-inline"><span>◎</span><p>Nothing is sent until you run this action. Your configured API receives the profile and job text; don’t continue unless you trust that service.</p></div><button className="button button-primary" disabled={busy} onClick={() => void requestTailoring()}>{busy ? "Working…" : "Generate reviewable suggestions"} <span>→</span></button></div>
          {tailoring && <div className="suggestion-list"><div className="section-heading"><div><h2>Draft suggestions <span className="count-pill">{tailoring.suggestions.length}</span></h2><p>Review the evidence and validation notes before accepting a change.</p></div></div>{tailoring.limitations.map((text, i) => <div className="notice" key={i}>{text}</div>)}{tailoring.suggestions.map((suggestion) => <article className="suggestion-card" key={suggestion.id}><div className="suggestion-head"><span className="suggestion-kind">{suggestion.section}</span><span className={`confidence ${suggestion.confidence}`}>{suggestion.confidence} confidence</span><span className={`suggestion-status ${suggestion.status}`}>{suggestion.status.replaceAll("_", " ")}</span></div><div className="diff-grid"><div><small>BEFORE</small><p>{suggestion.originalText || "—"}</p>{suggestion.originalText && <><small>WHAT CHANGES</small><SuggestionDiff originalText={suggestion.originalText} proposedText={suggestion.proposedText} /></>}</div><div><small>PROPOSED · EDITABLE</small><textarea className="suggestion-edit" aria-label="Edit proposed resume text" value={suggestion.proposedText} onChange={(event) => { const value = event.currentTarget.value; setTailoring((current) => current && ({ ...current, suggestions: current.suggestions.map((item) => item.id === suggestion.id ? { ...item, proposedText: value } : item) })); }} /></div></div><p className="suggestion-rationale">{suggestion.rationale}</p><div className="evidence-label">SOURCE FACTS: {suggestion.sourceFactIds.length ? suggestion.sourceFactIds.join(", ") : "No source facts cited"}</div>{suggestion.matchedRequirements.length > 0 && <div className="evidence-label suggestion-matches">JOB REQUIREMENTS: {suggestion.matchedRequirements.join(" · ")}</div>}{suggestion.validationIssues.length > 0 && <div className="validation-warning">Blocked by validation: {suggestion.validationIssues.join("; ")}</div>}<p className="edit-caveat">Manual edits are not revalidated. Accept only wording you can verify against the source facts.</p><div className="suggestion-buttons"><button className="button button-quiet button-small" onClick={() => updateSuggestion(suggestion, "rejected")}>Reject</button><button className="button button-primary button-small" disabled={suggestion.validationIssues.length > 0} onClick={() => updateSuggestion(suggestion, "accepted")}>Accept change</button></div></article>)}</div>}
        </section>}

        {tab === "ats" && <section className="work-panel">
          <div className="work-intro"><span className="large-icon amber">◉</span><div><h2>Check the document, not your worth</h2><p>An explainable compatibility estimate. It is not an employer’s ATS score or a hiring prediction.</p></div></div>
          <ConnectionSettings onSaved={(connection) => setApiBase(connection.baseUrl)} />
          <div className="form-card"><label className="field">Job description (optional for general checks)<textarea rows={8} value={jobDescription} onChange={(e) => setJobDescription(e.target.value)} placeholder="Add a target role to check keyword alignment." /></label><div className="privacy-inline"><span>◎</span><p>When you run the check, the profile and optional job text are sent to {apiBase}. Use only an API you trust.</p></div><button className="button button-primary" disabled={busy} onClick={() => void requestAts()}>{busy ? "Checking…" : "Run explainable check"} <span>→</span></button></div>
          {report && <div className="ats-report"><div className="ats-overview"><div className="score-ring"><strong>{report.overallScore ?? "—"}</strong><small>/100</small></div><div><div className="eyebrow">ESTIMATED READINESS</div><h2>{report.overallScore == null ? "Score withheld" : report.overallScore >= 75 ? "Strong document signals" : report.overallScore >= 50 ? "A few areas to refine" : "More evidence needed"}</h2><p>{report.caveats.join(" ") || `Confidence: ${report.confidence}. Scores are based on visible evidence.`}</p></div></div><div className="component-scores">{report.components.map((component) => <article className="component-card" key={component.id}><div className="component-title"><strong>{component.label}</strong><span>{component.score}/{component.maxScore}</span></div><div className="meter"><i style={{ width: `${component.maxScore ? Math.min(100, (component.score / component.maxScore) * 100) : 0}%` }} /></div><p>{component.explanation}</p><div className="evidence-chips">{component.evidence.map((line, index) => <span key={index}>{line}</span>)}</div>{component.fixes.length > 0 && <ul>{component.fixes.map((line, index) => <li key={index}>{line}</li>)}</ul>}</article>)}</div><div className="requirements-grid"><div><h3>Matched requirements</h3>{report.matchedRequirements.map((item) => <p className="requirement matched" key={item.phrase}>✓ {item.phrase} <small>{item.matchType}</small></p>)}</div><div><h3>Not found</h3>{report.missingRequirements.map((item) => <p className="requirement missing" key={item}>+ {item}</p>)}</div></div></div>}
        </section>}

        </>}
        {/* Always mounted so a fill in progress keeps its state while you look at Home. */}
        <div className="autofill-wrap" hidden={view !== "journey"}><AutofillPanel profile={profile} jobDescription={jobDescription} onOpenHome={openHome} onUseJob={(job) => { setJobDescription(job.description); if (job.title) setJobTitle(job.title); }} /></div>

        <footer className="page-footer"><span>Built around your verified experience.</span><span>Resume data stays in this browser unless you choose an API action.</span></footer>
      </section>
    </div>
  </main>;
}
