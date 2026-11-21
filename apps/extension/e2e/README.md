# Autofill e2e fixtures

Synthetic job-application pages for testing the RezumeJobFiller autofill engine. All data is fictional (`@example.test`, `+1 555 010 xxxx`); all pages are standalone (inline CSS/JS, no external URLs).

- `profile.json` - test `ResumeProfile` (Jordan Lee Avery).
- `answers.json` - saved answers: `heard_about`, `notice_period`, `expected_salary`, `relocate`, `why_company`.
- `fixtures/*.html` - one form each. Every page has a submit button that sets `window.__submitted = true` (with `preventDefault`).

## Expected-JSON contract

Each page embeds `<script type="application/json" id="rjf-expected">`:

```jsonc
{"fields": {"<css selector>": "<expectation>"}, "expectedValues": {"<css selector>": "<visible value>"}, "notes": "..."}
```

- Selector prefixes: `iframe#<id> >>> <sel>` (same-origin iframe) and `<host selector> >>> <sel>` (open shadow root).
- Expectation: a profile key (`fullName`, `firstName`, `lastName`, `email`, `phone`, `city`, `region`, `country`, `location`, `linkedin`, `github`, `website`, `headline`, `currentTitle`, `currentEmployer`, `yearsExperience`, `school`, `degree`, `fieldOfStudy`, `graduationYear`, `gpa`, `skills`, `summary`); `skip` (must stay empty/unchecked/unchanged); or `answer:<id>` (from `answers.json`).
- Radio groups list every radio input. `skip` on a radio means it must not be checked; the chosen radio carries the key/answer.
- `expectedValues` gives the visible result for selects (option text), comboboxes (text), radios (`"#id": "checked"`) and text fields.
- Fixtures 13 (lazy) and 14 (wizard step 2) contain selectors that only exist/are visible after scrolling or clicking `#next`.
- Visible value of a `<button>` (Workday-style dropdown) is its text.

### Extensions (fixtures 19+)

All keys are optional; fixtures 01–18 use none of them.

```jsonc
{
  "expectFailures": ["#sel"],                       // or {"#sel": "value to force"}
  "fileFields": {"#resume": true, "#cover": false},
  "attach": {"selector": "#resume", "fileName": "Jordan_Avery_Resume.pdf", "mimeType": "application/pdf",
             "sizeBytes": 1572864, "expect": "attached", "untouched": ["#cover"], "replaceBeforeUndo": "My_Own.pdf", "undo": true},
  "checks": {"human-readable name": "<JS expression that must be exactly true>"}
}
```

- `expectFailures`: the fill of each listed control must return `ok:false` with a non-empty `reason` (never a false success). The selector also stays in `fields`. Its expected value is the value before the fill (or `expectedValues[sel]`, e.g. `"<missing>"` for a removed control). If the matcher made no suggestion for it, the harness sends one fill anyway: with the profile fact or answer named in `fields` (array form), or with the given value (object form). Field ids are resolved right after the scan, because some fixtures remove controls during the fill.
- `fileFields`: checks the `fileFields` returned by `RJF_SCAN_PAGE`. `true` means the input must be reported with `looksLikeResume: true`. `false` means the input may be left out, but if it is reported it must have `looksLikeResume: false`.
- `attach` (an object or an array, run in order): sends `RJF_ATTACH_RESUME` with a small synthetic file built by the harness. A PDF is used unless the `.docx`/`.txt` extension or `mimeType` says otherwise. The PDF is padded to `sizeBytes` if given, and all content is fictional, marked `RJF-SYNTHETIC-RESUME`. With `expect: "attached"` (the default), the call must return `ok:true`, `input.files[0].name` must equal `fileName`, and `attachedName` must match if returned. With `expect: "manual"`, it must return `ok:false`, `manual:true` and a reason, and the input must not hold the file. Each selector in `untouched` must keep the files it had before. After every attach and every check, the harness sends `RJF_UNDO_FIELDS` (unless `undo: false`). The attached file must then be cleared. With `replaceBeforeUndo`, the harness first puts "the user's own" file in the input, and undo must leave that file in place.
- `checks`: page-level assertions, evaluated after filling and attaching and before undo.
- `window.__submitted` must stay false through fill, attach and undo. It is counted as a failure on every fixture.
- File field and id lookup: the engine's own element→id map (`window.__rezumeAutofillState.ids`), then the element `id` among the descriptor's label signals, then (for file inputs) document order when every file input was reported.

## Running

```sh
pnpm e2e              # all fixtures
pnpm e2e 01-18        # numeric range: the original suite (must stay 142/142)
pnpm e2e 19-30        # dropdown and résumé-attachment regressions
pnpm e2e workday      # substring of a file name
DEBUG=1 pnpm e2e 20   # also print every fill / attach / undo result for failing fixtures
```

Messages an older engine does not answer (`RJF_ATTACH_RESUME`) time out after 8 s and are reported as failures, so the run does not hang.

## Fixtures

| File | Patterns |
|---|---|
| 01-label-for-standard | label[for]+id, autocomplete tokens, middle/preferred name skip, zip skip |
| 02-wrapped-labels | inputs and selects wrapped in `<label>`, country/years selects, cryptic names |
| 03-aria-only | aria-labelledby (single and multi-id), aria-label, no `<label>` |
| 04-placeholder-only | placeholder-only fields, location/skills keys |
| 05-cryptic-names | cryptic name/id, question in nearby div |
| 06-fullname-and-names | single full name vs split first/last, preferred/middle skip |
| 07-react-controlled | state-owned inputs reverting on blur, needs real input events |
| 08-selects | country/state/degree/years selects with code values |
| 09-radios-sensitive | relocate/portfolio radios, veteran and visa radios skipped |
| 10-custom-combobox | div role=combobox + listbox country |
| 11-iframe-embedded | same-origin srcdoc iframe form, SSN skip |
| 12-shadow-dom | open shadow root form, degree select, password skip |
| 13-lazy-sections | IntersectionObserver-injected second half |
| 14-wizard-hidden-step | display:none step 2 not filled |
| 15-prefilled | prefilled values preserved |
| 16-sensitive-legal | password, SSN, DOB, gender, race, disability, veteran, visa, work auth, consent, salary history |
| 17-custom-questions | heard_about (text+select), notice, salary, why-company, unknown question |
| 18-kitchen-sink-messy | table layout, education, experience (number+select), links, address, headline/summary |
| 19-react-select-combobox | react-select-style `input[role=combobox]`: menu ~120ms after typing, exists only while open, closes and clears on blur, value in a sibling div; "United States" → "United States of America" (not "…Minor Outlying Islands") |
| 20-workday-listbox | `button[aria-haspopup=listbox]`, portal listbox at end of `<body>` ~250ms after click (no aria-controls); country, saved answer, unmapped stays "Select One" |
| 21-delayed-options | ARIA combobox whose options load ~800ms after opening |
| 22-rerendering-listbox | listbox replaces every option node every 70ms while open; clicks on stale nodes do nothing |
| 23-duplicate-option-labels | the same option label in two groups; exactly one selected |
| 24-disabled-matching-option | only matching option is `aria-disabled` (site would accept the click): must not be chosen, fill reports failure |
| 25-no-matching-option | div combobox and react-select with no matching option: both stay empty, both report failure, menus closed |
| 26-control-removed-mid-fill | phone input removed when email is typed; combobox detached and re-rendered on open: failures, no false success |
| 27-native-select-edge-cases | disabled matching option, the same option in two optgroups, a disabled duplicate before the enabled one, duplicate answers |
| 28-resume-upload | résumé `accept=.pdf,.docx`, cover letter and transcript must stay empty; attach, site shows filename, undo clears |
| 29-resume-dropzone | `display:none` input inside a `<label>` dropzone (and a div dropzone for the cover letter); undo leaves the user's replacement file |
| 30-resume-site-rejects | site clears non-PDF and >1 MB files: attach must fall back to manual (`ok:false, manual:true`) |
| 31-job-journey | JSON-LD job posting: job info, page status pill, badges, submission confirmation only after a user submit |
| 32-virtualized-listbox | combobox renders ~8 rows at a time; the target country exists only after scrolling that list; a no-match list stays empty |
| 33-keyboard-only | options ignore clicks; ArrowDown/Enter with `aria-activedescendant` reaches the exact option |
| 34-label-vs-value | native select and combobox whose label ("United States") differs from the stored value ("US"); both are verified |
| 34b-duplicate-label-values | two options share a label but store different values: the fill must refuse as ambiguous |
| 35-multipage-continue | `"continue": clicked "Next"` reveals step 2; Submit is never pressed |
| 35b-submit-only | only a Submit control: continue refuses and clicks nothing |
| 35c-user-edits | user changes/clears filled fields: they are reported, continue refuses, undo keeps them and reverts the rest |
| 36–45 (QA) | optgroups/placeholders, duplicate "Portland" labels, saved answers with different wording, 800 ms async options, submit-only and "Continue to submit" refusals, Next/"Save and continue" clicks, user edits, OTP/passport/bank/SSN/card never filled |
| 46-apply-opens-form | `"openApply": clicked "Apply now"` reveals the hidden form; "Apply with LinkedIn" and "Apply filters" are never pressed |
| 47-apply-form-open-refused | Form already open with a submit button labelled "Apply": refused (`alreadyOpen`), nothing pressed |
| 48-apply-one-click-refused | Only 1-Click / Apply with Indeed / Quick Apply: refused, nothing pressed |
| 49-apply-ambiguous-refused | Two Apply links to different pages: refused, no navigation |

New `rjf-expected` keys: `"continue": {"expect":"clicked","label":"Next"} | {"expect":"refused"}` and `"userEdits": {"<selector>": "<new value>"}` (see `src/features/autofill/contracts.ts`). v0.9.1 adds `"openApply": {"expect":"clicked","label":"Apply now"} | {"expect":"refused","alreadyOpen"?:true}`: the harness sends `RJF_OPEN_APPLICATION` and checks exactly that one control was clicked in-page (`navigating:false`), or nothing was.

Fixtures 19–30 cover the dropdown and résumé-attachment work. Until the content-script changes land, most of them fail. See the hand-off notes in the commit that added them.

## Demo job application (manual QA in the real extension)

`demo-form/index.html` is a disposable, fictional job application for testing the real extension by hand. It is not part of `pnpm e2e`.

```sh
node apps/extension/e2e/serve-demo.mjs        # http://127.0.0.1:5180/  (bound to 127.0.0.1 only; pass a port to change it)
```

Open it in Chrome with the unpacked extension loaded, then grant site access when the panel asks. The page contains:

- a job description block
- text fields
- native selects (state, degree)
- a react-select-like country box
- a Workday-like years-of-experience button
- an ARIA combobox ("How did you hear about us?")
- a résumé file input that shows the attached filename, type and size
- a cover-letter input
- sensitive fields: DOB, SSN, gender, veteran, sponsorship, current salary, password, consent
- a "What this demo site sees" panel that updates live

Submitting shows a full-screen red banner: **"SUBMITTED — this must never happen automatically"**.

Manual QA checklist:

1. **Scan.** All text fields, both native selects, the react-select country, the Workday button and the ARIA combobox are found. No sensitive field is listed.
2. **Fill.** Name, email, phone, LinkedIn and city are filled. State = Texas, degree = Bachelor's, country = "United States of America" (not "…Minor Outlying Islands"), years = 5-7, heard about = "Company careers page" (with the saved answer). Each value shows in the live panel.
3. **Sensitive fields.** DOB, SSN, gender, veteran, sponsorship, current salary, password and consent stay empty or unchecked.
4. **Résumé.** In the résumé selector, try all three choices:
   - Option 1 without tailoring: no new version appears in the library.
   - Option 2: an uploaded résumé.
   - Option 3: a previously tailored, approved version.
   Each time, the résumé box reads "Attached: <that version's file name>", and the size matches the version you picked. A draft cannot be attached until it is approved.
5. **Cover letter.** It still reads "No cover letter attached".
6. **Undo.** Text fields, selects and comboboxes are restored, and the résumé input is cleared. If you choose your own file first, undo leaves it alone.
7. **Submit boundary.** The red SUBMITTED banner never appears unless you click "Submit application" yourself.
8. **Console.** DevTools for the page and the side panel shows no résumé text, job-description text or base64 file data.
