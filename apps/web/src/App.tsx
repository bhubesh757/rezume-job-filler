// App shell: checks the session, shows sign-in when signed out, and routes between pages by URL hash.
import { useEffect, useState } from "react";
import { api, setSignedOutHandler } from "./api";
import type { AccountConfig, User } from "./types";
import { useHashRoute } from "./ui";
import SignIn from "./pages/SignIn";
import Home from "./pages/Home";
import Jobs from "./pages/Jobs";
import Resumes from "./pages/Resumes";
import ResumeEditor from "./pages/ResumeEditor";
import Answers from "./pages/Answers";
import Applications from "./pages/Applications";
import Settings from "./pages/Settings";

const NAV = [
  { path: "/", label: "Overview" },
  { path: "/jobs", label: "Jobs" },
  { path: "/resumes", label: "Résumés" },
  { path: "/applications", label: "Applications" },
  { path: "/answers", label: "Answers" },
  { path: "/settings", label: "Settings" },
];

export default function App() {
  const [config, setConfig] = useState<AccountConfig>();
  const [user, setUser] = useState<User | null>(null);
  const [bootError, setBootError] = useState<string>();
  const [path, params] = useHashRoute();

  async function boot() {
    setBootError(undefined);
    try {
      const c = await api<AccountConfig>("/api/account/config");
      setConfig(c); setUser(c.user);
    } catch (e) { setBootError(e instanceof Error ? e.message : "Could not load."); }
  }
  useEffect(() => { setSignedOutHandler(() => setUser(null)); void boot(); }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [path]);

  if (bootError) return <main className="centered"><div className="card"><h1>Rezume</h1><p role="alert">{bootError}</p><button className="btn" onClick={() => void boot()}>Try again</button></div></main>;
  if (!config) return <main className="centered"><p role="status">Loading…</p></main>;
  if (!user) return <SignIn config={config} onSignedIn={() => void boot()} />;

  const resumeMatch = path.match(/^\/resumes\/([^/]+)$/);
  let page;
  if (path === "/jobs") page = <Jobs />;
  else if (resumeMatch) page = <ResumeEditor key={resumeMatch[1]} id={decodeURIComponent(resumeMatch[1])} jobId={params.get("job") ?? undefined} />;
  else if (path === "/resumes") page = <Resumes />;
  else if (path === "/applications") page = <Applications />;
  else if (path === "/answers") page = <Answers />;
  else if (path === "/settings") page = <Settings user={user} onSignedOut={() => setUser(null)} />;
  else page = <Home user={user} />;
  const active = NAV.slice().reverse().find((n) => n.path === "/" ? path === "/" : path.startsWith(n.path))?.path;

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/"><span className="brand__mark" aria-hidden="true">R</span>Rezume</a>
        <nav aria-label="Main">
          {NAV.map((n) => <a key={n.path} href={`#${n.path}`} aria-current={active === n.path ? "page" : undefined}>{n.label}</a>)}
        </nav>
        <span className="topbar__user" title={user.email}>{user.email}</span>
      </header>
      <main className="page">{page}</main>
      <footer className="footer">Your data stays in your account. Autofill runs in the browser extension and never submits for you.</footer>
    </div>
  );
}
