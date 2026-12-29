const NAMES = ["Read", "Tailor", "Fill", "Review"] as const;

/** Where you are with this application: done steps are solid, the current one pulses. */
export function Steps({ current }: { current: number }) {
  return (
    <ol className="steps" aria-label="Progress">
      {NAMES.map((n, i) => <li key={n} className={i < current ? "done" : i === current ? "now" : ""} aria-current={i === current ? "step" : undefined}>{n}</li>)}
    </ol>
  );
}
