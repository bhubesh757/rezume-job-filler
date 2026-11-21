import { useEffect, useState } from "react";
import { api, errorText, StaleError } from "../api";
import type { ResumeFull, ResumeSummary, TailoringSuggestion } from "../types";
import { blankEducation, blankExperience, fromForm, toForm, type ProfileForm } from "../profileForm";
import { go, Notice, useLoad } from "../ui";

interface TailorRun { runId: string; suggestions: TailoringSuggestion[]; limitations: string[] }

function Tailor({ resume, jobId }: { resume: ResumeFull; jobId?: string }) {
  const [description, setDescription] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [url, setUrl] = useState("");
  const [run, setRun] = useState<TailorRun>();
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: "error" | "ok" | "info" }>();

  useEffect(() => {
    if (!jobId) return;
    void api<{ job: { title: string; company: string; url: string; description: string } }>(`/api/me/jobs/${encodeURIComponent(jobId)}`)
      .then(({ job }) => { setDescription(job.description); setTitle(job.title); setCompany(job.company); setUrl(job.url); })
      .catch((e) => setMsg({ text: errorText(e), tone: "error" }));
  }, [jobId]);

  const safe = (s: TailoringSuggestion) => s.status !== "blocked" && s.validationIssues.length === 0;
  return (
    <section className="card" id="tailor">
      <h2>Tailor a copy for a job</h2>
      <p className="muted">Suggestions only reword or reorder what's already on this résumé. Anything that adds a claim is blocked. Nothing changes until you save a copy.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setBusy(true); setMsg(undefined); setRun(undefined);
        void api<TailorRun>(`/api/me/resumes/${resume.id}/tailor`, { method: "POST", body: { jobDescription: description, jobTitle: title || undefined }, timeoutMs: 60_000 })
          .then((r) => { setRun(r); setAccepted(new Set(r.suggestions.filter(safe).map((s) => s.id))); })
          .catch((err) => setMsg({ text: errorText(err), tone: "error" })).finally(() => setBusy(false)); }}>
        <div className="row"><input aria-label="Job title" placeholder="Job title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} /><input aria-label="Company" placeholder="Company" value={company} onChange={(e) => setCompany(e.currentTarget.value)} /></div>
        <input aria-label="Posting link (optional)" placeholder="Posting link (optional)" type="url" value={url} onChange={(e) => setUrl(e.currentTarget.value)} />
        <textarea aria-label="Job description" required minLength={20} rows={8} placeholder="Paste the job description" value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        <button className="btn btn--primary" disabled={busy}>{busy ? "Tailoring…" : "Suggest changes"}</button>
      </form>
      <Notice text={msg?.text} tone={msg?.tone} onClose={() => setMsg(undefined)} />
      {run && (
        <div className="suggestions">
          {run.suggestions.length === 0 && <p className="state state--empty">No faithful improvements found for this job.</p>}
          {run.suggestions.map((s) => (
            <label key={s.id} className={`suggestion ${safe(s) ? "" : "is-blocked"}`}>
              <input type="checkbox" disabled={!safe(s)} checked={accepted.has(s.id)} onChange={(e) => { const next = new Set(accepted); if (e.currentTarget.checked) next.add(s.id); else next.delete(s.id); setAccepted(next); }} />
              <div>
                <small className="eyebrow">{s.section}{s.matchedRequirements.length ? ` · matches: ${s.matchedRequirements.slice(0, 3).join(", ")}` : ""}</small>
                <p className="diff"><del>{s.originalText}</del><ins>{s.proposedText}</ins></p>
                <small className="muted">{s.rationale}</small>
                {!safe(s) && <ul className="issues">{s.validationIssues.map((i) => <li key={i}>{i}</li>)}</ul>}
              </div>
            </label>
          ))}
          <ul className="muted small">{run.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          {run.suggestions.some(safe) && (
            <button className="btn btn--primary" disabled={!accepted.size || busy} onClick={() => { setBusy(true);
              void api<{ resume: ResumeSummary }>(`/api/me/resumes/${resume.id}/tailored`, { method: "POST", body: { runId: run.runId, acceptedIds: [...accepted], jobCompany: company || undefined, jobUrl: url || undefined } })
                .then((r) => go(`/resumes/${r.resume.id}`)).catch((err) => setMsg({ text: errorText(err), tone: "error" })).finally(() => setBusy(false)); }}>
              Save a tailored copy with {accepted.size} change{accepted.size === 1 ? "" : "s"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export default function ResumeEditor({ id, jobId }: { id: string; jobId?: string }) {
  const { data, setData, error, loading, reload } = useLoad(async () => (await api<{ resume: ResumeFull }>(`/api/me/resumes/${encodeURIComponent(id)}`)).resume, [id]);
  const [form, setForm] = useState<ProfileForm>();
  const [label, setLabel] = useState("");
  const [msg, setMsg] = useState<{ text: string; tone: "error" | "ok" }>();
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data) { setForm(toForm(data.profile)); setLabel(data.label); setStale(false); } }, [data]);
  useEffect(() => { if (jobId && data) document.getElementById("tailor")?.scrollIntoView({ behavior: "smooth" }); }, [jobId, data]);

  if (loading && !data) return <p className="state" role="status">Loading…</p>;
  if (error || !data || !form) return <div className="state state--error" role="alert"><p>{error ?? "Not found."}</p><a href="#/resumes">Back to résumés</a></div>;
  const set = (patch: Partial<ProfileForm>) => setForm({ ...form, ...patch });

  async function save() {
    if (!data || !form) return;
    setSaving(true); setMsg(undefined);
    try {
      const r = await api<{ resume: ResumeFull }>(`/api/me/resumes/${data.id}`, { method: "PUT", body: { version: data.version, label: label.trim() || data.label, profile: fromForm(form, data.profile) } });
      setData(r.resume); setMsg({ text: `Saved as version ${r.resume.version}.`, tone: "ok" });
    } catch (e) {
      if (e instanceof StaleError) setStale(true);
      setMsg({ text: errorText(e), tone: "error" });
    } finally { setSaving(false); }
  }

  return (
    <>
      <div className="page-head">
        <div><p className="eyebrow"><a href="#/resumes">RÉSUMÉS</a> / v{data.version}</p>
          <input className="title-input" aria-label="Résumé name" value={label} maxLength={120} onChange={(e) => setLabel(e.currentTarget.value)} />
          {data.jobTitle && <p className="muted">Tailored for {[data.jobTitle, data.jobCompany].filter(Boolean).join(" at ")}{data.jobUrl && <> · <a href={data.jobUrl} target="_blank" rel="noreferrer">posting ↗</a></>}</p>}
        </div>
        <div className="page-actions">
          {stale && <button className="btn btn--quiet" onClick={() => void reload()}>Reload latest</button>}
          <button className="btn btn--primary" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>
      <Notice text={msg?.text} tone={msg?.tone} onClose={() => setMsg(undefined)} />
      <div className="two-col">
        <div className="col-main">
          <section className="card stack">
            <h2>Contact</h2>
            <div className="row"><label>Full name<input value={form.fullName} onChange={(e) => set({ fullName: e.currentTarget.value })} /></label><label>Email<input type="email" value={form.email} onChange={(e) => set({ email: e.currentTarget.value })} /></label></div>
            <div className="row"><label>Phone<input value={form.phone} onChange={(e) => set({ phone: e.currentTarget.value })} /></label><label>Location<input value={form.location} onChange={(e) => set({ location: e.currentTarget.value })} /></label></div>
            <label>Website<input value={form.website} onChange={(e) => set({ website: e.currentTarget.value })} /></label>
          </section>
          <section className="card stack">
            <h2>Summary</h2>
            <label>Headline<input value={form.headline} onChange={(e) => set({ headline: e.currentTarget.value })} /></label>
            <label>Summary<textarea rows={4} value={form.summary} onChange={(e) => set({ summary: e.currentTarget.value })} /></label>
            <label>Skills (comma separated)<textarea rows={2} value={form.skills} onChange={(e) => set({ skills: e.currentTarget.value })} /></label>
          </section>
          <section className="card stack">
            <h2>Experience</h2>
            {form.experience.map((x, i) => {
              const upd = (patch: Partial<typeof x>) => set({ experience: form.experience.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
              return (
                <fieldset key={x.id} className="entry">
                  <div className="row"><label>Title<input value={x.title} onChange={(e) => upd({ title: e.currentTarget.value })} /></label><label>Employer<input value={x.employer} onChange={(e) => upd({ employer: e.currentTarget.value })} /></label></div>
                  <div className="row"><label>Start<input placeholder="2022-03" value={x.startDate} onChange={(e) => upd({ startDate: e.currentTarget.value })} /></label><label>End<input placeholder="2024-01" disabled={x.current} value={x.endDate} onChange={(e) => upd({ endDate: e.currentTarget.value })} /></label><label className="check"><input type="checkbox" checked={x.current} onChange={(e) => upd({ current: e.currentTarget.checked })} /> Current</label></div>
                  <label>Achievements (one per line)<textarea rows={4} value={x.bullets} onChange={(e) => upd({ bullets: e.currentTarget.value })} /></label>
                  <button type="button" className="link danger" onClick={() => set({ experience: form.experience.filter((_, j) => j !== i) })}>Remove this role</button>
                </fieldset>
              );
            })}
            <button type="button" className="btn btn--quiet" onClick={() => set({ experience: [...form.experience, blankExperience()] })}>Add a role</button>
          </section>
          <section className="card stack">
            <h2>Education</h2>
            {form.education.map((x, i) => {
              const upd = (patch: Partial<typeof x>) => set({ education: form.education.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
              return (
                <fieldset key={x.id} className="entry">
                  <div className="row"><label>Institution<input value={x.institution} onChange={(e) => upd({ institution: e.currentTarget.value })} /></label><label>Degree<input value={x.degree} onChange={(e) => upd({ degree: e.currentTarget.value })} /></label></div>
                  <div className="row"><label>Field<input value={x.field} onChange={(e) => upd({ field: e.currentTarget.value })} /></label><label>Finished<input value={x.endDate} onChange={(e) => upd({ endDate: e.currentTarget.value })} /></label></div>
                  <button type="button" className="link danger" onClick={() => set({ education: form.education.filter((_, j) => j !== i) })}>Remove</button>
                </fieldset>
              );
            })}
            <button type="button" className="btn btn--quiet" onClick={() => set({ education: [...form.education, blankEducation()] })}>Add education</button>
          </section>
        </div>
        <aside className="col-side"><Tailor resume={data} jobId={jobId} /></aside>
      </div>
    </>
  );
}
