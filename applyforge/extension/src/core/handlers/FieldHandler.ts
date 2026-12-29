// Handler contract: one handler per kind of control. The AutofillEngine picks the first handler that can handle a field.
import type { FileSpec, MappingValue } from "../../shared/types";
import type { AnalyzedField } from "../FormAnalyzer";

export interface FillContext {
  file?: FileSpec;
  /** Max time to wait for a dropdown's options to appear. */
  waitMs: number;
}

export interface HandlerOutcome { ok: boolean; reason?: string; written?: string }

export interface FieldHandler {
  readonly name: string;
  canHandle(field: AnalyzedField): boolean;
  fill(field: AnalyzedField, value: MappingValue, ctx: FillContext): Promise<HandlerOutcome>;
}

export const asText = (value: MappingValue): string => (Array.isArray(value) ? value.join(", ") : value === null ? "" : String(value));
