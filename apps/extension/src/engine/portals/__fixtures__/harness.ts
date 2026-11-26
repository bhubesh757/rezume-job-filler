// Portal capture harness: runs the real DOM layer (snapshotDocument → captureFromSnapshot) on a fixture page in
// headless Chrome and checks it against the fixture's <script id="rjf-expect"> block.
import { extractJobCapture } from "../extract";
import { bundledRules } from "../../rules/active";

interface Expectation {
  url: string;
  expect: Record<string, string>;
  noSalary?: boolean;
  descriptionIncludes?: string[];
  descriptionExcludes?: string[];
}

(window as unknown as { __engineRun: () => Promise<Array<{ name: string; pass: boolean; got?: unknown }>> }).__engineRun = async () => {
  const spec = JSON.parse(document.getElementById("rjf-expect")?.textContent ?? "null") as Expectation | null;
  if (!spec) return [{ name: "fixture has an rjf-expect block", pass: false }];
  const got = extractJobCapture(document, spec.url, bundledRules());
  const rows: Array<{ name: string; pass: boolean; got?: unknown }> = [];
  for (const [key, want] of Object.entries(spec.expect)) {
    const value = (got as unknown as Record<string, unknown>)[key];
    rows.push({ name: `${key} = ${JSON.stringify(want)}`, pass: value === want, got: value });
  }
  if (spec.noSalary) rows.push({ name: "no salary", pass: got.salary === undefined, got: got.salary });
  for (const text of spec.descriptionIncludes ?? []) rows.push({ name: `description includes ${JSON.stringify(text)}`, pass: got.description.includes(text), got: got.description.slice(0, 300) });
  for (const text of spec.descriptionExcludes ?? []) rows.push({ name: `description excludes ${JSON.stringify(text)}`, pass: !got.description.includes(text), got: got.description.slice(0, 300) });
  rows.push({ name: "url has no fragment", pass: !got.url.includes("#"), got: got.url });
  return rows;
};
