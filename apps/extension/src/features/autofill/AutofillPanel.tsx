import { useEffect, useMemo, useState } from "react";
import type { FieldCandidate, ResumeProfile } from "@rezume/contracts";
import { extensionRuntime, fieldLabel, isScanResponse, mapFields, MISSING_PREFIX, type ScannedField } from "./chrome-api";

/** Explains why scanned fields were not suggested, so the user knows what to add to the profile. */
function LeftOutDetails({ skipped, fields }: { skipped: Array<{ fieldId: string; reason: string }>; fields: ScannedField[] }) {
  const name = (fieldId: string) => {
    const field = fields.find((item) => item.id === fieldId);
    return field ? fieldLabel(field).split(" · ")[0].replace(/\s*\*$/, "") : "Field";
  };
  const missing = skipped.filter((item) => item.reason.startsWith(MISSING_PREFIX));
  const filled = skipped.filter((item) => /already contains a value/.test(item.reason));
  const excluded = skipped.filter((item) => /excluded/.test(item.reason));
  const other = skipped.filter((item) => !missing.includes(item) && !filled.includes(item) && !excluded.includes(item));
  const missingFacts = [...new Set(missing.map((item) => item.reason.slice(MISSING_PREFIX.length)))];
  return <details className="autofill-leftout" open={missing.length > 0}>
    <summary>Why {skipped.length} field{skipped.length === 1 ? " was" : "s were"} left out</summary>
    {missing.length > 0 && <div>
      <p><strong>Add to your profile</strong> (Resume tab), then scan again: {missingFacts.join(", ")}.</p>
      <ul>{missing.map((item) => <li key={item.fieldId}>{name(item.fieldId)}</li>)}</ul>
    </div>}
    {other.length > 0 && <div><p><strong>No matching profile fact</strong>. Fill these yourself:</p><ul>{other.map((item) => <li key={item.fieldId}>{name(item.fieldId)}</li>)}</ul></div>}
    {filled.length > 0 && <div><p><strong>Already filled on the page</strong>:</p><ul>{filled.map((item) => <li key={item.fieldId}>{name(item.fieldId)}</li>)}</ul></div>}
    {excluded.length > 0 && <p><strong>{excluded.length}</strong> sensitive or legal field{excluded.length === 1 ? " is" : "s are"} never filled automatically.</p>}
  </details>;
}
import "../../autofill.css";

interface AutofillPanelProps {
  profile: ResumeProfile;
}

type PanelStatus = "idle" | "scanning" | "filling" | "undoing";

export function AutofillPanel({ profile }: AutofillPanelProps) {
  const [status, setStatus] = useState<PanelStatus>("idle");
  const [fields, setFields] = useState<ScannedField[]>([]);
  const [candidates, setCandidates] = useState<FieldCandidate[]>([]);
  const [skipped, setSkipped] = useState<Array<{ fieldId: string; reason: string }>>([]);
  const skippedCount = skipped.length;
  const [pageTitle, setPageTitle] = useState("");
  const [notice, setNotice] = useState("Scan starts only when you ask. Values are matched on this device.");
  const [hasUndo, setHasUndo] = useState(false);
  const [filledCount, setFilledCount] = useState(0);

  const requiredCount = useMemo(() => candidates.filter((candidate) => candidate.required).length, [candidates]);

  useEffect(() => {
    if (fields.length > 0) void updateHighlights(candidates);
  }, [candidates, fields.length]);

  async function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
    const runtime = extensionRuntime();
    if (!runtime) throw new Error("Open this panel from the installed Chrome extension to scan the active tab.");
    const result = await runtime.sendMessage(message);
    if (!result || typeof result !== "object") throw new Error("The page did not return a usable response. Try refreshing it, then scan again.");
    const record = result as Record<string, unknown>;
    if (record.ok === false) throw new Error(typeof record.error === "string" ? record.error : "The page could not be scanned.");
    return record;
  }

  async function updateHighlights(items: FieldCandidate[]) {
    try {
      await send({
        type: "RJF_HIGHLIGHT_ACTIVE_TAB",
        fields: items.map((item) => ({ fieldId: item.fieldId, confidence: item.confidence, selected: item.selected })),
      });
    } catch {
      // Highlights are a convenience; review/fill remains usable if the page has changed.
    }
  }

  /**
   * The side panel stays open across tabs, so the one-time activeTab grant is not enough.
   * Ask Chrome (from this click) for optional website access; it resolves immediately when already granted.
   * Scanning still happens only when the user clicks Scan, and nothing is ever submitted.
   */
  async function ensureSiteAccess() {
    const permissions = (globalThis as typeof globalThis & { chrome?: { permissions?: { request(p: { origins: string[] }): Promise<boolean> } } }).chrome?.permissions;
    if (!permissions?.request) return;
    try {
      await permissions.request({ origins: ["https://*/*", "http://*/*"] });
    } catch {
      // Declined or unavailable: activeTab may still allow this tab; the scan reports a clear error otherwise.
    }
  }

  async function scan() {
    // Must be the first await after the click so Chrome can show its permission prompt.
    await ensureSiteAccess();
    setStatus("scanning");
    setNotice("Scrolling through the whole page and checking every form field…");
    try {
      const result = await send({ type: "RJF_SCAN_ACTIVE_TAB" });
      if (!isScanResponse(result)) throw new Error("This page does not expose a supported form. Open a job application page and try again.");
      setFields(result.fields);
      setPageTitle(typeof result.pageTitle === "string" ? result.pageTitle : "Current page");
      const mapping = mapFields(result.fields, profile);
      setCandidates(mapping.candidates);
      setSkipped(mapping.skipped);
      setNotice(mapping.candidates.length ? "Review every proposed value. Existing field values are left unchecked." : "No profile fields could be matched with enough confidence. You can continue the form manually.");
    } catch (error) {
      setFields([]);
      setCandidates([]);
      setSkipped([]);
      setNotice(error instanceof Error ? error.message : "Could not scan this page. Complete the form manually.");
    } finally {
      setStatus("idle");
    }
  }

  function updateCandidate(fieldId: string, patch: Partial<FieldCandidate>) {
    setCandidates((current) => current.map((candidate) => candidate.fieldId === fieldId ? { ...candidate, ...patch } : candidate));
  }

  async function fillSelected() {
    const chosen = candidates.filter((candidate) => candidate.selected && candidate.value.trim());
    if (!chosen.length) {
      setNotice("Select at least one reviewed field before filling.");
      return;
    }
    setStatus("filling");
    setNotice("Filling selected fields and checking the resulting values…");
    try {
      const result = await send({
        type: "RJF_FILL_ACTIVE_TAB",
        fields: chosen.map(({ fieldId, value }) => ({ fieldId, value })),
      });
      const outcomes = Array.isArray(result.results) ? result.results as Array<{ ok?: boolean; reason?: string }> : [];
      const successCount = outcomes.filter((entry) => entry.ok).length;
      const failedCount = outcomes.length - successCount;
      const undoAvailable = typeof result.undoAvailable === "number" ? result.undoAvailable : successCount;
      setFilledCount(undoAvailable);
      setHasUndo(undoAvailable > 0);
      const nextRequired = typeof result.nextRequiredLabel === "string" && result.nextRequiredLabel ? ` Next required field: “${result.nextRequiredLabel}” (scrolled into view).` : "";
      setNotice(`${successCount} field${successCount === 1 ? "" : "s"} verified${failedCount ? `; ${failedCount} could not be verified` : ""}.${nextRequired} Review the application yourself. It has not been submitted.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Filling stopped. Check the fields and continue manually.");
      setHasUndo(false);
    } finally {
      setStatus("idle");
    }
  }

  async function undo() {
    setStatus("undoing");
    try {
      const result = await send({ type: "RJF_UNDO_ACTIVE_TAB" });
      const outcomes = Array.isArray(result.results) ? result.results as Array<{ ok?: boolean }> : [];
      const reverted = outcomes.filter((entry) => entry.ok).length;
      setNotice(`${reverted} field${reverted === 1 ? "" : "s"} restored where the value had not changed since filling.`);
      setHasUndo(false);
      setFilledCount(0);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Undo was unavailable. Check the page before continuing.");
    } finally {
      setStatus("idle");
    }
  }

  async function clearHighlights() {
    try {
      await send({ type: "RJF_CLEAR_HIGHLIGHTS_ACTIVE_TAB" });
      setNotice("Page highlights cleared.");
    } catch {
      setNotice("The page may have changed; rescan it to refresh the review list.");
    }
  }

  return (
    <section className="autofill-panel" aria-labelledby="autofill-heading">
      <div className="autofill-panel__header">
        <div>
          <p className="autofill-eyebrow">Application assistant</p>
          <h2 id="autofill-heading">Review &amp; fill</h2>
          <p className="autofill-intro">Choose what to copy from your profile. Your application is never submitted here.</p>
        </div>
        <span className="autofill-shield" aria-label="You control every fill">You decide</span>
      </div>

      <div className="autofill-controls">
        <button type="button" className="autofill-button autofill-button--primary" onClick={scan} disabled={status !== "idle"}>
          {status === "scanning" ? "Scanning…" : fields.length ? "Rescan page" : "Scan this page"}
        </button>
        {fields.length > 0 && <button type="button" className="autofill-button autofill-button--quiet" onClick={clearHighlights} disabled={status !== "idle"}>Clear highlights</button>}
      </div>

      <p className="autofill-notice" role="status" aria-live="polite">{notice}</p>

      {fields.length > 0 && (
        <>
          <div className="autofill-summary">
            <span><strong>{candidates.length}</strong> suggestions</span>
            <span><strong>{requiredCount}</strong> required</span>
            <span><strong>{skippedCount}</strong> left out</span>
          </div>
          <p className="autofill-page-title">Review for <strong>{pageTitle || "current page"}</strong>. Only visible, enabled fields were inspected.</p>
          {skipped.length > 0 && <LeftOutDetails skipped={skipped} fields={fields} />}
        </>
      )}

      {candidates.length > 0 && (
        <div className="autofill-list" aria-label="Suggested application fields">
          {candidates.map((candidate) => {
            const scanned = fields.find((field) => field.id === candidate.fieldId);
            const confidenceLabel = candidate.confidence >= 0.9 ? "High" : candidate.confidence >= 0.65 ? "Review" : "Low";
            return (
              <article className={`autofill-field ${candidate.confidence >= 0.9 ? "autofill-field--high" : "autofill-field--review"}`} key={candidate.fieldId}>
                <div className="autofill-field__top">
                  <label className="autofill-field__select">
                    <input type="checkbox" checked={candidate.selected} onChange={(event) => updateCandidate(candidate.fieldId, { selected: event.currentTarget.checked })} />
                    <span>{fieldLabel(scanned ?? { ...candidate, id: candidate.fieldId, hasValue: false })}{candidate.required && <em>Required</em>}</span>
                  </label>
                  <span className={`autofill-confidence ${confidenceLabel === "High" ? "is-high" : "is-review"}`}>{confidenceLabel} · {Math.round(candidate.confidence * 100)}%</span>
                </div>
                <input
                  className="autofill-value"
                  aria-label={`Value for ${candidate.label || "application field"}`}
                  type="text"
                  value={candidate.value}
                  autoComplete="off"
                  onChange={(event) => updateCandidate(candidate.fieldId, { value: event.currentTarget.value })}
                />
                <p className="autofill-reason">{candidate.reason}</p>
              </article>
            );
          })}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="autofill-actions">
          <button type="button" className="autofill-button autofill-button--primary" onClick={fillSelected} disabled={status !== "idle" || !candidates.some((candidate) => candidate.selected && candidate.value.trim())}>
            {status === "filling" ? "Filling…" : "Fill selected fields"}
          </button>
          {hasUndo && <button type="button" className="autofill-button autofill-button--undo" onClick={undo} disabled={status !== "idle"}>{status === "undoing" ? "Restoring…" : `Undo ${filledCount} filled`}</button>}
        </div>
      )}

      {fields.length > 0 && candidates.length === 0 && <div className="autofill-empty">No confident profile matches. Nothing was changed.</div>}

      <ul className="autofill-safety">
        <li>Passwords, identity, payment, demographic, consent and CAPTCHA fields are excluded.</li>
        <li>Existing values stay unchecked and are never replaced without your choice.</li>
        <li>Review the employer form and submit it yourself.</li>
      </ul>
    </section>
  );
}

export default AutofillPanel;

