// File inputs: builds a File from base64 and sets it with DataTransfer (as a drop would; never opens the file picker),
// fires input + change, then checks the page kept it. Adapted from the owner's engine/files.ts attachResume().
import type { FileSpec, MappingValue } from "../../shared/types";
import type { AnalyzedField } from "../FormAnalyzer";
import { viewOf } from "../dom";
import type { FieldHandler, FillContext, HandlerOutcome } from "./FieldHandler";

/** Puts files into an input. The default uses DataTransfer; tests inject a fake (jsdom has no DataTransfer). */
export type FileAttacher = (input: HTMLInputElement, files: File[]) => void;

export const dataTransferAttacher: FileAttacher = (input, files) => {
  const view = viewOf(input);
  if (typeof view.DataTransfer !== "function") throw new Error("this frame does not allow attaching files automatically");
  const transfer = new view.DataTransfer();
  for (const f of files) transfer.items.add(f);
  input.files = transfer.files;
};

export function acceptAllows(accept: string, name: string, mime: string): boolean {
  const tokens = accept.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const lower = name.toLowerCase();
  const type = mime.toLowerCase();
  return tokens.some((t) => (t.startsWith(".") ? lower.endsWith(t) : t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : t === type));
}

export function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64.replace(/^data:[^,]*,/, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export class FileUploadHandler implements FieldHandler {
  readonly name = "file-upload";
  constructor(private readonly attach: FileAttacher = dataTransferAttacher) {}
  canHandle(field: AnalyzedField): boolean { return field.kind === "file"; }

  async fill(field: AnalyzedField, _value: MappingValue, ctx: FillContext): Promise<HandlerOutcome> {
    const input = field.element as HTMLInputElement;
    const spec: FileSpec | undefined = ctx.file;
    if (!spec?.name || !spec.base64) return { ok: false, reason: "no file provided for this upload" };
    if (!input.isConnected || input.disabled) return { ok: false, reason: "the upload field is not available" };
    const accept = input.getAttribute("accept") ?? "";
    if (!acceptAllows(accept, spec.name, spec.type)) return { ok: false, reason: `this upload only takes ${accept}; ${spec.name} is not one` };
    let bytes: Uint8Array;
    try { bytes = decodeBase64(spec.base64); } catch { return { ok: false, reason: "the file data is not valid base64" }; }
    const view = viewOf(input);
    const file = new view.File([bytes as BlobPart], spec.name, { type: spec.type || "application/octet-stream", lastModified: Date.now() });
    try { this.attach(input, [file]); } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : "the site does not accept files set by an extension" }; }
    input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
    const kept = input.files?.[0];
    return kept && kept.name === spec.name && kept.size === bytes.length ? { ok: true, written: spec.name } : { ok: false, reason: "the site cleared or rejected the file" };
  }
}
