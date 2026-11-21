import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import type { Feed, FeedJob, JobPrefs, JobSource, ResumeSummary } from "../types";
import { fmtDate, go, ListState, Notice, splitList, useLoad } from "../ui";

const KINDS: Array<{ id: JobSource["kind"]; label: string; example: string }> = [
  { id: "greenhouse", label: "Greenhouse", example: "boards.greenhouse.io/<name>" },
  { id: "lever", label: "Lever", example: "jobs.lever.co/<name>" },
  { id: "ashby", label: "Ashby", example: "jobs.ashbyhq.com/<name>" },
];

/** Accepts a board name or a pasted board URL and returns kind + name. */
export function parseBoardInput(kind: JobSource["kind"], input: string): { kind: JobSource["kind"]; slug: string } {
  const text = input.trim();
  const m = text.match(/(?:boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?|job-boards\.greenhouse\.io\/)([a-z0-9._-]+)/i)
    ?? null;
  if (m) return { kind: "greenhouse", slug: m[1] };
  const l = text.match(/jobs\.lever\.co\/([a-z0-9._-]+)/i);
  if (l) return { kind: "lever", slug: l[1] };
  const a = text.match(/jobs\.ashbyhq\.com\/([a-z0-9._-]+)/i);
  if (a) return { kind: "ashby", slug: a[1] };
  return { kind, slug: text.replace(/^\/+|\/+$/g, "") };
}

function Sources({ sources, onChange }: { sources: JobSource[]; onChange(list: JobSource[]): void }) {
  const [kind, setKind] = useState<JobSource["kind"]>("greenhouse");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  return (
    <section className="card">
      <h2>Company job boards</h2>
      <p className="muted">Follow the public job board of each company you're interested in. Paste the board link or type its name.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setBusy(true); setMsg(undefined);
        const parsed = parseBoardInput(kind, slug);
        void api<{ sources: JobSource[] }>("/api/me/job-sources", { method: "POST", body: parsed, timeoutMs: 30_000 })
          .then((r) => { onChange(r.sources); setSlug(""); }).catch((err) => setMsg(errorText(err))).finally(() => setBusy(false)); }}>
        <select aria-label="Board type" value={kind} onChange={(e) => setKind(e.currentTarget.value as JobSource["kind"])}>{KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select>
        <input aria-label="Board name or link" required placeholder={KINDS.find((k) => k.id === kind)!.example} value={slug} onChange={(e) => setSlug(e.currentTarget.value)} />
        <button className="btn" disabled={busy}>{busy ? "Checking…" : "Follow"}</button>
      </form>
      <Notice text={msg} tone="error" onClose={() => setMsg(undefined)} />
      {sources.length === 0 ? <p className="state state--empty">No boards yet.</p> : (
        <ul className="sources">
          {sources.map((s) => (
            <li key={`${s.kind}/${s.slug}`}>
              <span><strong>{s.slug}</strong> <small>{s.kind}</small></span>
              <small className={s.ok === false ? "bad" : ""}>{s.refreshing ? "Refreshing…" : s.message ?? "Not checked yet"}{s.fetchedAt ? ` · ${fmtDate(s.fetchedAt)}` : ""}</small>
              <button className="link" onClick={() => void api<{ sources: JobSource[] }>(`/api/me/job-sources/${s.kind}/${encodeURIComponent(s.slug)}`, { method: "DELETE" }).then((r) => onChange(r.sources)).catch((err) => setMsg(errorText(err)))}>Unfollow</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Preferences({ prefs, resumes, onSaved }: { prefs: JobPrefs; resumes: ResumeSummary[]; onSaved(p: JobPrefs): void }) {
  const [roles, setRoles] = useState(prefs.roles.join(", "));
  const [locations, setLocations] = useState(prefs.locations.join(", "));
  const [remoteOk, setRemoteOk] = useState(prefs.remoteOk);
  const [feedResumeId, setFeedResumeId] = useState(prefs.feedResumeId ?? "");
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "error" }>();
  return (
    <section className="card">
      <h2>What you're looking for</h2>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setMsg(undefined);
        void api<{ preferences: JobPrefs }>("/api/me/job-preferences", { method: "PUT", body: { roles: splitList(roles), locations: splitList(locations), remoteOk, feedResumeId: feedResumeId || null } })
          .then((r) => { onSaved(r.preferences); setMsg({ text: "Saved.", tone: "ok" }); }).catch((err) => setMsg({ text: errorText(err), tone: "error" })); }}>
        <label>Roles (comma separated)<input value={roles} placeholder="Backend Engineer, Platform Engineer" onChange={(e) => setRoles(e.currentTarget.value)} /></label>
        <label>Locations (comma separated)<input value={locations} placeholder="Bengaluru, London" onChange={(e) => setLocations(e.currentTarget.value)} /></label>
        <label className="check"><input type="checkbox" checked={remoteOk} onChange={(e) => setRemoteOk(e.currentTarget.checked)} /> Remote roles are fine</label>
        <label>Match the feed against<select value={feedResumeId} onChange={(e) => setFeedResumeId(e.currentTarget.value)}>
          <option value="">No résumé (rank by roles, location and date only)</option>
          {resumes.filter((r) => !r.archivedAt).map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select></label>
        <button className="btn">Save preferences</button>
        <Notice text={msg?.text} tone={msg?.tone} />
      </form>
    </section>
  );
}

function JobCard({ job, onMark, onTrack, feedResumeId }: { job: FeedJob; onMark(mark: "saved" | "hidden" | "none"): void; onTrack(): void; feedResumeId: string | null }) {
  return (
    <article className="job">
      <div className="job__head">
        <div>
          <h3><a href={job.url} target="_blank" rel="noreferrer">{job.title}</a></h3>
          <p>{job.company}{job.location ? ` · ${job.location}` : ""}{job.postedAt ? ` · ${fmtDate(job.postedAt)}` : ""}</p>
        </div>
        <span className="score" title="Skills found ×3, role +6, location +3, remote +2, recency up to +3">{Math.round(job.score)}</span>
      </div>
      {job.matched.length > 0 && <ul className="chips" aria-label="Your skills in this posting">{job.matched.slice(0, 8).map((s) => <li key={s}>{s}</li>)}</ul>}
      {job.snippet && <p className="job__snippet">{job.snippet}…</p>}
      <div className="job__actions">
        <a className="btn btn--small" href={job.url} target="_blank" rel="noreferrer">Open posting ↗</a>
        {feedResumeId && <button className="btn btn--small btn--quiet" onClick={() => go(`/resumes/${feedResumeId}?job=${encodeURIComponent(job.id)}`)}>Tailor for this</button>}
        <button className="btn btn--small btn--quiet" onClick={onTrack}>Track</button>
        <button className="link" onClick={() => onMark(job.mark === "saved" ? "none" : "saved")}>{job.mark === "saved" ? "Unsave" : "Save"}</button>
        <button className="link" onClick={() => onMark(job.mark === "hidden" ? "none" : "hidden")}>{job.mark === "hidden" ? "Unhide" : "Hide"}</button>
      </div>
    </article>
  );
}

export default function Jobs() {
  const [view, setView] = useState<"all" | "saved" | "hidden">("all");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "error" }>();
  const setup = useLoad(async () => {
    const [p, r] = await Promise.all([api<{ preferences: JobPrefs }>("/api/me/job-preferences"), api<{ resumes: ResumeSummary[] }>("/api/me/resumes")]);
    return { prefs: p.preferences, resumes: r.resumes };
  });
  const feed = useLoad(() => api<Feed>(`/api/me/jobs?view=${view}${query ? `&q=${encodeURIComponent(query)}` : ""}`), [view, query]);
  const anyRefreshing = feed.data?.sources.some((s) => s.refreshing || !s.fetchedAt);
  useEffect(() => {
    if (!anyRefreshing) return;
    const t = setTimeout(() => void feed.reload(), 4000);
    return () => clearTimeout(t);
  }, [anyRefreshing, feed.data]); // eslint-disable-line react-hooks/exhaustive-deps

  async function mark(job: FeedJob, m: "saved" | "hidden" | "none") {
    try {
      await api(`/api/me/jobs/${encodeURIComponent(job.id)}/mark`, { method: "POST", body: { mark: m } });
      feed.setData((d) => d && { ...d, jobs: d.jobs.map((j) => (j.id === job.id ? { ...j, mark: m === "none" ? null : m } : j)).filter((j) => view === "all" ? j.mark !== "hidden" : view === "saved" ? j.mark === "saved" : j.mark === "hidden") });
    } catch (e) { setMsg({ text: errorText(e), tone: "error" }); }
  }
  async function track(job: FeedJob) {
    try {
      await api("/api/me/applications", { method: "POST", body: { url: job.url, title: job.title, company: job.company } });
      setMsg({ text: `Tracking “${job.title}”. Open the posting and use the extension to fill the form.`, tone: "ok" });
    } catch (e) { setMsg({ text: errorText(e), tone: "error" }); }
  }

  return (
    <>
      <div className="page-head">
        <div><p className="eyebrow">JOBS</p><h1>Your job feed</h1><p className="muted">Open roles from the boards you follow, ranked by how well they match you.</p></div>
        <div className="page-actions"><button className="btn btn--quiet" onClick={() => void api("/api/me/jobs/refresh", { method: "POST" }).then(() => feed.reload())}>Refresh boards</button></div>
      </div>
      <Notice text={msg?.text} tone={msg?.tone} onClose={() => setMsg(undefined)} />
      <div className="two-col">
        <div className="col-main">
          <form className="row toolbar" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
            <input aria-label="Search title, company or location" placeholder="Search title, company or location" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
            <button className="btn btn--quiet">Search</button>
            <div className="tabs" role="tablist">
              {(["all", "saved", "hidden"] as const).map((v) => <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v === "all" ? "All" : v === "saved" ? "Saved" : "Hidden"}</button>)}
            </div>
          </form>
          {feed.data && !feed.data.usingResume && view === "all" && feed.data.jobs.length > 0 && <p className="hint">Tip: pick a résumé under “What you're looking for” to rank jobs by your skills.</p>}
          <ListState loading={feed.loading} error={feed.error} empty={!feed.data?.jobs.length} onRetry={() => void feed.reload()}
            emptyText={feed.data?.sources.length ? (anyRefreshing ? "Fetching open roles from your boards…" : view === "all" ? "No matching open roles right now." : `Nothing ${view} yet.`) : "Follow a company's job board to see its open roles here."}>
            <p className="muted">{feed.data?.total} role{feed.data?.total === 1 ? "" : "s"}{feed.data && feed.data.total > feed.data.jobs.length ? ` (showing the top ${feed.data.jobs.length})` : ""}</p>
            <div className="jobs">{feed.data?.jobs.map((j) => <JobCard key={j.id} job={j} feedResumeId={setup.data?.prefs.feedResumeId ?? null} onMark={(m) => void mark(j, m)} onTrack={() => void track(j)} />)}</div>
          </ListState>
        </div>
        <aside className="col-side">
          {setup.data && <Preferences prefs={setup.data.prefs} resumes={setup.data.resumes} onSaved={(p) => { setup.setData((d) => d && { ...d, prefs: p }); void feed.reload(); }} />}
          {setup.error && <Notice text={setup.error} tone="error" />}
          <Sources sources={feed.data?.sources ?? []} onChange={(sources) => { feed.setData((d) => d ? { ...d, sources } : d); void feed.reload(); }} />
        </aside>
      </div>
    </>
  );
}
