// AutofillEngine: applies reviewed mappings to the analyzed fields through the handler chain. Never submits.
// Sensitive keys are written only when their source is "explicit" (the user's own answer).
import type { FilesInput, FillResult, Mapping } from "../shared/types";
import { isSensitiveKey } from "../shared/types";
import type { FormAnalyzer } from "./FormAnalyzer";
import type { FieldHandler } from "./handlers/FieldHandler";
import { ReactInputHandler } from "./handlers/ReactInputHandler";
import { DropdownHandler } from "./handlers/DropdownHandler";
import { RadioCheckboxHandler } from "./handlers/RadioCheckboxHandler";
import { AutocompleteHandler } from "./handlers/AutocompleteHandler";
import { FileUploadHandler, type FileAttacher } from "./handlers/FileUploadHandler";
import { unitFor } from "./options";

export interface AutofillOptions { waitMs?: number; attacher?: FileAttacher }

export function defaultHandlers(keyOf: (fieldId: string) => string | undefined, attacher?: FileAttacher): FieldHandler[] {
  const unit = (f: { descriptor: { field_id: string } }) => unitFor(keyOf(f.descriptor.field_id) ?? "");
  return [new FileUploadHandler(attacher), new RadioCheckboxHandler(unit), new DropdownHandler(unit), new AutocompleteHandler(unit), new ReactInputHandler()];
}

export class AutofillEngine {
  private keys = new Map<string, string>();
  private readonly handlers: FieldHandler[];
  private readonly waitMs: number;

  constructor(private readonly analyzer: FormAnalyzer, handlers?: FieldHandler[], options: AutofillOptions = {}) {
    this.handlers = handlers ?? defaultHandlers((id) => this.keys.get(id), options.attacher);
    this.waitMs = options.waitMs ?? 2500;
  }

  async fill(mappings: Mapping[], files: FilesInput = {}): Promise<FillResult> {
    const result: FillResult = { filled: [], skipped: [] };
    if (!this.analyzer.fields().length) this.analyzer.analyze();
    const seen = new Set<string>();
    const todo: Array<{ id: string; mapping?: Mapping }> = mappings.map((m) => ({ id: m.field_id, mapping: m }));
    for (const id of Object.keys(files)) if (!mappings.some((m) => m.field_id === id)) todo.push({ id });
    for (const { id, mapping } of todo) {
      if (seen.has(id)) { result.skipped.push({ field_id: id, reason: "duplicate mapping for this field" }); continue; }
      seen.add(id);
      if (mapping) this.keys.set(id, mapping.key);
      let field = this.analyzer.get(id);
      if (!field || !field.element.isConnected) { this.analyzer.analyze(); field = this.analyzer.get(id); }
      if (!field) { result.skipped.push({ field_id: id, reason: "field is not on this step" }); continue; }
      const file = files[id];
      if (field.kind !== "file") {
        if (!mapping) { result.skipped.push({ field_id: id, reason: "a file was given for a field that is not an upload" }); continue; }
        const empty = mapping.value === null || mapping.value === "" || (Array.isArray(mapping.value) && !mapping.value.length);
        if (empty) { result.skipped.push({ field_id: id, reason: mapping.reason ? `no value: ${mapping.reason}` : "no value" }); continue; }
        if (isSensitiveKey(mapping.key) && mapping.source !== "explicit") { result.skipped.push({ field_id: id, reason: "sensitive question: only your explicit answer is ever filled" }); continue; }
      } else if (!file) { result.skipped.push({ field_id: id, reason: "no file provided for this upload" }); continue; }
      const handler = this.handlers.find((h) => h.canHandle(field!));
      if (!handler) { result.skipped.push({ field_id: id, reason: `no handler for ${field.kind}` }); continue; }
      try {
        const outcome = await handler.fill(field, mapping?.value ?? null, { file, waitMs: this.waitMs });
        if (outcome.ok) result.filled.push(id);
        else result.skipped.push({ field_id: id, reason: outcome.reason ?? "not filled" });
      } catch (e) {
        result.skipped.push({ field_id: id, reason: e instanceof Error ? e.message : "fill failed" });
      }
    }
    return result;
  }
}
