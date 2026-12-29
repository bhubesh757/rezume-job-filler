import { useEffect } from "react";
import { useAppStore } from "../context";

export function TrackerScreen() {
  const useStore = useAppStore();
  const applications = useStore((s) => s.applications);
  const load = useStore((s) => s.loadApplications);
  useEffect(() => { void load(); }, [load]);
  return (
    <section aria-labelledby="tracker-h">
      <h2 id="tracker-h">Applications</h2>
      {applications.length ? (
        <table className="tracker">
          <thead><tr><th>Job</th><th>Company</th><th>Status</th><th>Approved</th></tr></thead>
          <tbody>{applications.map((a) => (
            <tr key={a.id} data-testid="application-row"><td>{a.title || a.job_url}</td><td>{a.company}</td><td><span className={`status status-${a.status}`}>{a.status}</span></td><td>{a.approved_at ? new Date(a.approved_at).toLocaleDateString() : "—"}</td></tr>
          ))}</tbody>
        </table>
      ) : <p className="muted">No applications yet.</p>}
    </section>
  );
}
