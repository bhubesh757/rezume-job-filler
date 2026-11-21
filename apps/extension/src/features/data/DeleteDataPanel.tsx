import { useRef, useState } from "react";
import { deleteAllLocalData } from "../resume/storage";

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

  return (
    <div className="data-card" aria-labelledby="delete-data-title">
      <strong id="delete-data-title">Delete my data</strong>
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
