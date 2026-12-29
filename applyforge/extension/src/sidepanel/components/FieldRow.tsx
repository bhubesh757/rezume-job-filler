import { useState } from "react";
import type { Row } from "../store";
import type { MappingValue } from "../../shared/types";

const SOURCE_LABEL: Record<string, string> = { profile: "Profile", explicit: "You", rule: "Rule", template: "Template", llm: "AI", none: "None" };

export function display(value: MappingValue): string {
  if (value === null) return "";
  if (Array.isArray(value)) return value.join("; ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value;
}

export function parseEdit(row: Row, text: string): MappingValue {
  const t = text.trim();
  if (!t) return null;
  if (row.field.html_type === "checkbox") return row.field.options.length ? t.split(/\s*;\s*/).filter(Boolean) : /^(yes|true|checked|1)$/i.test(t);
  return text;
}

export function FieldRow({ row, onEdit }: { row: Row; onEdit: (value: MappingValue) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(display(row.mapping.value));
  const { field, mapping, status } = row;
  const label = field.label || field.name || field.field_id;
  const save = () => { onEdit(parseEdit(row, draft)); setEditing(false); };
  return (
    <li className={`row row-${status}`} data-testid={`row-${field.field_id}`} data-status={status}>
      <div className="row-head">
        <span className="row-label">{label}{field.required ? <span className="req" aria-label="required"> *</span> : null}</span>
        <span className={`badge badge-${mapping.source}`} title={mapping.reason}>{SOURCE_LABEL[mapping.source] ?? mapping.source}</span>
        <span className="confidence" title="confidence">{Math.round(mapping.confidence * 100)}%</span>
      </div>
      {editing ? (
        <div className="row-edit">
          {field.options.length && field.html_type !== "checkbox" ? (
            <select aria-label={`Value for ${label}`} value={draft} onChange={(e) => setDraft(e.target.value)}>
              <option value="">(leave empty)</option>
              {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : field.html_type === "textarea" ? (
            <textarea aria-label={`Value for ${label}`} value={draft} maxLength={field.maxlength ?? undefined} onChange={(e) => setDraft(e.target.value)} />
          ) : (
            <input aria-label={`Value for ${label}`} value={draft} onChange={(e) => setDraft(e.target.value)} />
          )}
          <button type="button" onClick={save}>Save</button>
          <button type="button" className="ghost" onClick={() => { setDraft(display(mapping.value)); setEditing(false); }}>Cancel</button>
        </div>
      ) : (
        <div className="row-value">
          <span className="value">{field.html_type === "file" ? (mapping.key === "resume_file" ? "Your saved resume" : "—") : display(mapping.value) || <em>empty</em>}</span>
          {field.html_type !== "file" ? <button type="button" className="ghost" onClick={() => { setDraft(display(mapping.value)); setEditing(true); }}>Edit</button> : null}
        </div>
      )}
      {status === "missing" ? <p className="hint hint-missing">Required: add a value.</p> : status === "review" ? <p className="hint hint-review">Check this: {mapping.reason}</p> : null}
    </li>
  );
}
