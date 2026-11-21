import { useRef, useState } from "react";
import { deleteAllLocalData, exportLocalData } from "../resume/storage";

export interface DeleteDataPanelProps {
  /** Called after storage is cleared so the app can reset to an empty profile. */
  onDeleted: () => void;
}

export default function DeleteDataPanel({ onDeleted }: DeleteDataPanelProps) {
  const [step, setStep] = useState<"idle" | "confirm">("idle");
  const [message, setMessage] = useState("");
  const openRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const ask = () => { setStep("confirm"); setMessage(""); setTimeout(() => confirmRef.current?.focus(), 0); };
  const cancel = () => { setStep("idle"); setTimeout(() => openRef.current?.focus(), 0); };
  const confirm = async () => {
    const ok = await deleteAllLocalData();
    setStep("idle");
    setMessage(ok ? "Local data deleted. You now have an empty profile." : "Some data could not be removed. Try again or clear extension data in browser settings.");
    onDeleted();
    setTimeout(() => openRef.current?.focus(), 0);
  };

  const backup = async () => {
    try {
      const data = await exportLocalData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `rezume-job-filler-backup-${data.exportedAt.slice(0, 10)}.json`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Backup downloaded. It contains your résumé and answers (not your API access token); keep it somewhere private.");
    } catch { setMessage("The backup could not be created. Try again."); }
  };

  return (
    <div className="data-card" aria-labelledby="delete-data-title">
      <strong id="delete-data-title">My data</strong>
      <button type="button" className="text-button" onClick={() => void backup()}>Download a backup (JSON)</button>
      {step === "idle" ? (
        <button ref={openRef} type="button" className="text-button" onClick={ask}>Delete all local data…</button>
      ) : (
        <div role="alertdialog" aria-labelledby="delete-data-q" aria-describedby="delete-data-d" onKeyDown={(e) => { if (e.key === "Escape") cancel(); }}>
          <p id="delete-data-q"><strong>Delete everything stored in this browser?</strong></p>
          <p id="delete-data-d">This removes your profile and saved tailored copies. It cannot be undone.</p>
          <button ref={confirmRef} type="button" className="button button-small" onClick={() => void confirm()}>Yes, delete everything</button>{" "}
          <button type="button" className="button button-quiet button-small" onClick={cancel}>Keep my data</button>
        </div>
      )}
      <p role="status" aria-live="polite">{message}</p>
    </div>
  );
}
