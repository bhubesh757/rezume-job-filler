// Owner: Claude (extension UI half). Word-level diff for reviewing tailoring suggestions.
// Pure and deterministic; never logs text.

export type DiffSegment = { kind: "same" | "added" | "removed"; text: string };

/** Splits into words and the whitespace/punctuation between them so the diff can be re-joined exactly. */
function tokenize(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}][\p{L}\p{N}'’.+#/-]*|[^\s\p{L}\p{N}]/gu) ?? [];
}

const MAX_CELLS = 250_000; // guard against pathological inputs in the popup

/**
 * Longest-common-subsequence diff over word tokens.
 * Adjacent segments of the same kind are merged.
 */
export function wordDiff(original: string, proposed: string): DiffSegment[] {
  const a = tokenize(original);
  const b = tokenize(proposed);
  if (a.length * b.length > MAX_CELLS) {
    return [
      ...(original ? [{ kind: "removed" as const, text: original }] : []),
      ...(proposed ? [{ kind: "added" as const, text: proposed }] : []),
    ];
  }
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] = a[i] === b[j]
        ? table[(i + 1) * cols + j + 1] + 1
        : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }
  const out: DiffSegment[] = [];
  const push = (kind: DiffSegment["kind"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) { push("removed", a[i]); i++; }
    else { push("added", b[j]); j++; }
  }
  while (i < a.length) push("removed", a[i++]);
  while (j < b.length) push("added", b[j++]);
  return out;
}

/** Share of the proposed text's words that are new (0..1); helps the reviewer gauge how much changed. */
export function changeRatio(segments: DiffSegment[]): number {
  const words = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).length;
  const added = segments.filter((s) => s.kind === "added").reduce((sum, s) => sum + words(s.text), 0);
  const total = segments.filter((s) => s.kind !== "removed").reduce((sum, s) => sum + words(s.text), 0);
  return total ? added / total : 0;
}

/** Line-level diff for whole documents (word diff is applied per changed line by the UI). */
export function lineDiff(original: string, proposed: string): DiffSegment[] {
  const a = original.split("\n");
  const b = proposed.split("\n");
  if (a.length * b.length > MAX_CELLS) return [{ kind: "removed", text: original }, { kind: "added", text: proposed }];
  const cols = b.length + 1;
  const table = new Uint32Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }
  const out: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++; }
    else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) out.push({ kind: "removed", text: a[i++] });
    else out.push({ kind: "added", text: b[j++] });
  }
  while (i < a.length) out.push({ kind: "removed", text: a[i++] });
  while (j < b.length) out.push({ kind: "added", text: b[j++] });
  return out;
}
