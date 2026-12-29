/** Shown while the resume is being tailored. */
export function Writing({ skills, onCancel }: { skills: string[]; onCancel: () => void }) {
  return (
    <div className="card writing" data-testid="writing">
      <div className="page-art" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <i key={i} />)}<b /></div>
      <p className="writing-label">Rewording with your own facts…</p>
      {skills.length ? <ul className="chips" aria-label="Matching skills">{skills.slice(0, 8).map((k) => <li key={k} className="chip chip-have">{k}</li>)}</ul> : null}
      <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
    </div>
  );
}
