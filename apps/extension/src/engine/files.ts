// Page engine — Résumé attachment: finding upload fields, setting the chosen file the way a drop would, and undoing only our file.
import type { AttachResumeRequest, AttachResumeResult, FileFieldDescriptor } from "../features/library/types";
import { state, excluded, pause, type AttachedFile, type Realm } from "./core";
import { roots, scannedByParent, viewOf, isVisible, ownText, labelFor, fieldId } from "./dom";

// ---------- résumé file attachment ----------

export type AttachFile = AttachResumeRequest["file"];
export type AttachResult = AttachResumeResult;

export const UPLOAD_HINT = /upload|attach|browse|drop|drag|choose (a )?file|select (a )?file|resume|résumé|\bcv\b/i;

/** What the user sees for a (often hidden) file input: the input, its label, or an upload area/button around it. */
export function fileFront(input: HTMLInputElement): HTMLElement | undefined {
  if (isVisible(input)) return input;
  const label = Array.from(input.labels ?? []).find(isVisible);
  if (label) return label;
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 3 && !node.matches("form, body"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && UPLOAD_HINT.test(`${node.getAttribute("aria-label") ?? ""} ${ownText(node)}`.slice(0, 400))) return node;
  }
  return undefined;
}

export function fileLabel(input: HTMLInputElement, front: HTMLElement): string {
  const { question } = labelFor(input);
  if (question) return question;
  const text = front === input ? "" : ownText(front);
  return (text || input.getAttribute("name") || input.id || "File upload").slice(0, 120);
}

export function scanFiles(): FileFieldDescriptor[] {
  state.fileInputs = new Map();
  if (scannedByParent()) return [];
  const out: FileFieldDescriptor[] = [];
  for (const root of roots()) {
    for (const input of Array.from(root.querySelectorAll<HTMLInputElement>("input[type=file]"))) {
      if (input.disabled) continue;
      const front = fileFront(input);
      if (!front) continue;
      const label = fileLabel(input, front);
      const own = `${label} ${input.getAttribute("name") ?? ""} ${input.id} ${input.getAttribute("aria-label") ?? ""}`;
      if (excluded(own)) continue; // ID documents, passports, etc.
      const id = fieldId(input);
      state.fileInputs.set(id, input);
      const accept = input.getAttribute("accept") || undefined;
      out.push({
        id, label, accept, multiple: input.multiple,
        required: input.required || input.getAttribute("aria-required") === "true" || /\*\s*$/.test(label),
        looksLikeResume: /resume|résumé|\bcv\b|curriculum/i.test(`${own} ${accept ?? ""}`) && !/cover.?letter|transcript|portfolio|writing.?sample|reference/i.test(own),
        currentFiles: Array.from(input.files ?? []).map((f) => f.name.slice(0, 120)),
      });
    }
  }
  return out;
}

/** Whether a file fits an input's accept list (".pdf", "application/pdf", "application/*"). Empty accept takes anything. */
export function acceptAllows(accept: string, name: string, mime: string): boolean {
  const tokens = accept.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const lower = name.toLowerCase();
  const type = mime.toLowerCase();
  return tokens.some((t) => (t.startsWith(".") ? lower.endsWith(t) : t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : t === type));
}

/** Text near the input that shows the attached file's name (upload widgets often render their own preview). */
export function previewShows(input: HTMLInputElement, name: string): boolean {
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 5 && !node.matches("body"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && (node.innerText ?? "").includes(name)) return true;
    if (node.matches("form")) break;
  }
  return false;
}

export const sameFile = (file: File | undefined, mark: AttachedFile) => Boolean(file && file.name === mark.name && file.size === mark.size && file.lastModified === mark.lastModified);

/** Puts the chosen résumé into a file input the way a drop would (never opens the file picker), then checks the page kept it. */
export async function attachResume(fieldId: string, file: AttachFile): Promise<AttachResult> {
  const input = state.fileInputs?.get(fieldId);
  const manual = (reason: string): AttachResult => ({ ok: false, manual: true, reason });
  if (!input || !input.isConnected) return manual("The upload field is no longer on the page. Rescan, or attach the file yourself.");
  if (input.disabled) return manual("The upload field is disabled right now. Attach the file yourself when the site allows it.");
  if (!file?.fileName || !file.dataBase64) return manual("No résumé file was provided.");
  const accept = input.getAttribute("accept") ?? "";
  if (!acceptAllows(accept, file.fileName, file.mimeType)) {
    return manual(`This upload only takes ${accept.split(",").map((t) => t.trim()).join(", ")} files, and ${file.fileName} is not one. Attach a matching file yourself.`);
  }
  const view = viewOf(input) as Realm;
  if (typeof view.DataTransfer !== "function") return manual("This browser frame does not allow attaching files automatically. Attach the file yourself.");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(file.dataBase64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  } catch { return manual("The stored résumé file could not be read. Re-upload it in the library, or attach it yourself."); }
  const previous = Array.from(input.files ?? []);
  const blob = new view.File([bytes], file.fileName, { type: file.mimeType, lastModified: Date.now() });
  try {
    const transfer = new view.DataTransfer();
    transfer.items.add(blob);
    input.files = transfer.files;
  } catch { return manual("This site does not accept files set by an extension. Attach the file yourself."); }
  input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  input.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  await pause(500);
  const mark: AttachedFile = { name: blob.name, size: blob.size, lastModified: blob.lastModified, previous };
  const kept = input.isConnected && sameFile(input.files?.[0], mark);
  const preview = previewShows(input, file.fileName);
  if (!kept && !preview) {
    return manual(input.isConnected
      ? "The site cleared or rejected the file. Attach it yourself using the page's upload button."
      : "The upload field disappeared after the file was set. Check the page; if the file isn't listed, attach it yourself.");
  }
  if (kept) (state.attached ??= new Map()).set(fieldId, mark);
  const note = !kept ? "The site took the file and lists it; to remove it later, use the site's own remove button."
    : preview ? undefined : "The upload field holds the file; the site shows no preview, so check it before submitting.";
  return { ok: true, attachedName: file.fileName, ...(note ? { reason: note } : {}) };
}

/** Undo for attachments: only clears a file input that still holds exactly the file we set. */
export function undoAttachments() {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const [id, mark] of state.attached ?? []) {
    const input = state.fileInputs?.get(id);
    if (!input?.isConnected) { results.push({ fieldId: id, ok: false, reason: "Upload field is no longer available." }); continue; }
    if (!sameFile(input.files?.[0], mark)) { results.push({ fieldId: id, ok: false, reason: "File changed after attaching; left it untouched." }); continue; }
    try {
      const view = viewOf(input) as Realm;
      const transfer = new view.DataTransfer();
      for (const f of mark.previous) transfer.items.add(f);
      input.files = transfer.files;
      input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
      results.push({ fieldId: id, ok: true });
    } catch { results.push({ fieldId: id, ok: false, reason: "Could not remove the attached file; remove it yourself." }); }
  }
  state.attached?.clear();
  return results;
}

export const undoCount = () => state.originals.size + (state.attached?.size ?? 0);
