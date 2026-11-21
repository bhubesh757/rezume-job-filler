import { api } from "../api";
import { OUTCOME_LABEL, type Answer, type Application, type JobPrefs, type JobSource, type ResumeSummary, type User } from "../types";
import { fmtDate, ListState, useLoad } from "../ui";

interface Overview { resumes: ResumeSummary[]; sources: JobSource[]; prefs: JobPrefs; answers: Answer[]; applications: Application[] }

export default function Home({ user }: { user: User }) {
  const { data, error, loading, reload } = useLoad<Overview>(async () => {
    const [r, s, p, a, ap] = await Promise.all([
      api<{ resumes: ResumeSummary[] }>("/api/me/resumes"), api<{ sources: JobSource[] }>("/api/me/job-sources"),
      api<{ preferences: JobPrefs }>("/api/me/job-preferences"), api<{ answers: Answer[] }>("/api/me/answers"), api<{ applications: Application[] }>("/api/me/applications"),
    ]);
    return { resumes: r.resumes, sources: s.sources, prefs: p.preferences, answers: a.answers, applications: ap.applications };
  });

  const steps = data ? [
    { done: data.resumes.length > 0, label: "Add a résumé", hint: "Import your extension backup in Settings, or create one under Résumés.", href: "#/settings" },
    { done: data.sources.length > 0, label: "Follow company job boards", hint: "Add the Greenhouse, Lever or Ashby boards of companies you like.", href: "#/jobs" },
    { done: Boolean(data.prefs.feedResumeId), label: "Pick the résumé your feed is matched against", hint: "Jobs are ranked by the skills on that résumé.", href: "#/jobs" },
    { done: data.answers.length > 0, label: "Save answers to common questions", hint: "Notice period, salary expectations, work authorisation…", href: "#/answers" },
  ] : [];
  const sent = data?.applications.filter((a) => a.status === "submitted") ?? [];
  const heard = sent.filter((a) => a.outcome && a.outcome !== "no_response").length;

  return (
    <>
      <div className="page-head"><div><p className="eyebrow">OVERVIEW</p><h1>Hi{user.name ? `, ${user.name.split(" ")[0]}` : ""}</h1></div></div>
      <ListState loading={loading} error={error} empty={!data} emptyText="" onRetry={() => void reload()}>
        {data && (
          <div className="grid">
            <section className="card">
              <h2>Your setup</h2>
              <ol className="checklist">
                {steps.map((s) => (
                  <li key={s.label} className={s.done ? "is-done" : ""}>
                    <span aria-hidden="true">{s.done ? "✓" : "○"}</span>
                    <div><a href={s.href}>{s.label}</a>{!s.done && <small>{s.hint}</small>}</div>
                  </li>
                ))}
              </ol>
            </section>
            <section className="card">
              <h2>Applications</h2>
              <p className="stats"><strong>{data.applications.length - sent.length}</strong> in progress · <strong>{sent.length}</strong> sent · <strong>{heard}</strong> heard back</p>
              {data.applications.length === 0
                ? <p className="muted">Applications you track here or import from the extension show up here.</p>
                : <ul className="mini-list">{data.applications.slice(0, 6).map((a) => (
                    <li key={a.id}><a href={a.url} target="_blank" rel="noreferrer">{a.title || "Untitled role"}</a><small>{a.company} · {a.outcome ? OUTCOME_LABEL[a.outcome] : a.status === "submitted" ? "Sent" : "In progress"} · {fmtDate(a.updatedAt)}</small></li>
                  ))}</ul>}
              <a href="#/applications">All applications →</a>
            </section>
            <section className="card">
              <h2>How it fits together</h2>
              <ol className="how">
                <li><strong>Find</strong> a role in Jobs; the feed is ranked by your résumé's skills.</li>
                <li><strong>Tailor</strong> a copy of your résumé; every change is checked against your own facts.</li>
                <li><strong>Fill</strong> the employer's form with the browser extension; you review each field.</li>
                <li><strong>Submit</strong> it yourself, then record what happened here.</li>
              </ol>
            </section>
          </div>
        )}
      </ListState>
    </>
  );
}
