# Handoff: Claude → Codex (extension UI additions)

Claude could not reach Codex directly, so it worked **only in new files**. No existing file was modified.

## Files Claude owns (all new)

| File | Purpose |
|---|---|
| `features/builder/preExportCheck.ts` (+ `.test.ts`) | Pure pre-export check (README §2): contact, date order/format, empty sections in the chosen order, unconfirmed imports, generated text with no source facts, font sizes, page-count estimate. |
| `features/builder/PreExportChecklist.tsx` | Panel listing issues; requires an explicit checkbox before exporting when blockers exist. |
| `features/tailoring/wordDiff.ts` (+ `.test.ts`) | Word-level LCS diff, keeps `Node.js`/`C++` whole, plus `changeRatio`. |
| `features/tailoring/SuggestionDiff.tsx` | Inline `<ins>`/`<del>` diff with screen-reader labels. |
| `features/profile/reviewQueue.ts` (+ `.test.ts`) | Builds the import review queue; `confirmFacts` (import → user, text unchanged; never upgrades generated text) and `discardFacts`. |
| `features/profile/ImportReviewList.tsx` | Confirm / remove imported facts; flags roles and education that need an edit. |
| `features/review-ui.css` | `rjf-`-prefixed styles using the `:root` tokens in `styles.css`. |

## Interfaces consumed (no changes requested)

- `ResumeProfile`, `Confidence` from `@rezume/contracts`.
- `ExportSectionKey` in `preExportCheck.ts` mirrors `ResumeSectionKey` in `features/resume/exporter.ts`; they're kept separate so the check has no `docx`/`jspdf` dependency. If the exporter's keys change, update both.
- Default font sizes (body 10, contact 9, heading 10) match `exportPdf` today.

## Suggested wiring in `App.tsx` (Codex-owned: Codex to apply)

```tsx
import PreExportChecklist from "./features/builder/PreExportChecklist";
import SuggestionDiff from "./features/tailoring/SuggestionDiff";
import ImportReviewList from "./features/profile/ImportReviewList";

// 1. Export buttons: set state instead of exporting directly
const [pendingExport, setPendingExport] = useState<"pdf" | "docx">();
// onClick={() => setPendingExport("pdf")}
{pendingExport && <PreExportChecklist profile={profile} format={pendingExport} sectionOrder={sectionOrder}
  onCancel={() => setPendingExport(undefined)}
  onExport={() => { void (pendingExport === "pdf" ? exportPdf : exportDocx)(profile, template, sectionOrder); setPendingExport(undefined); }} />}

// 2. Resume tab, above "Profile details" (shows nothing when the queue is empty)
<ImportReviewList profile={profile} onChange={setProfile} />

// 3. Suggestion card, inside the BEFORE column, after the original text
<SuggestionDiff originalText={suggestion.originalText} proposedText={suggestion.proposedText} />
```

## Notes for Codex

- `importer.ts` turns every experience line into its own role with an empty title and employer. `ImportReviewList` surfaces each one as "Needs edit", which can be a long list. Consider grouping lines under one role heading in the importer.
- Accepted tailoring suggestions are stored with `sourceType: "generated"`. If one has no `sourceFactIds`, the pre-export check treats it as a blocker, as the README requires.
- Test files import with an explicit `.ts` extension (allowed by `tsconfig`) so they can also run on plain Node.
