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
| 50-badge-kinds | v0.12 badges: every `FieldMark` kind, sources, v0.11 payloads, unknown ids/kinds/sources dropped, one overlay element per badge, site DOM unchanged |
| 51-jump-chip | `RJF_JUMP_CHIP` / `_CLEAR`: "↓ label · N left", click scrolls + focuses, outline and "Please check" tag in the overlay, radio groups, unknown field refused, page reading ignores the chip |
| 52-chip-reduced-motion | run with `prefers-reduced-motion: reduce`: no animation, instant jump and focus |
| 53-keyword-highlights | `RJF_HIGHLIGHT_KEYWORDS` / `RJF_CLEAR_KEYWORDS`: CSS Custom Highlight ranges over the job description only (C++, Node.js, CI/CD, Java vs JavaScript, multi-word, hidden/inputs/scripts skipped), exact counts, no DOM change, no-op without the API |
| 54-fill-progress | `RJF_FILL_PROGRESS` events: filling → filled / ai / check / required, source and question, never the value |
| 55-user-values | `RJF_USER_VALUES`: the user's own typed/chosen answers only; password, demographics, DOB, salary history and consent never reported; baseline kept across a rescan |

v0.12 adds `"steps"`: a list run after the fill (before `checks`): `{"send": {message}, "as": "name"}` (any string `"@<selector>"` in the message becomes that field's scanned id; `"@@missing"` stays unknown), `{"user": {"<sel>": "value"}}`, `{"click": "<sel>"}`, `{"wait": ms}`, `{"eval": "<JS>", "as": "name"}`. Results are on `window.__rjfSteps`, `window.__rjfId(sel)` gives a field's id, and messages the engine broadcasts (`RJF_FILL_PROGRESS`) are on `window.__rjfSent` (see `shim.ts`). Fixtures whose name contains `reduced-motion` run with `prefers-reduced-motion: reduce`.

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

## Autopilot suite (v0.11)

Multi-page, synthetic ATS applications driven end to end by the real page engine plus a small **mini runner** that stands in for the background run controller and follows `src/features/bot/contracts.ts`. Everything lives in `e2e/autopilot/`; the original suite above is untouched.

```sh
pnpm e2e autopilot                      # every scenario and variant
pnpm e2e autopilot wd-flow              # substring of "<file>#<variant>"
pnpm e2e autopilot "gh-board.html#no-consent"
DEBUG=1 pnpm e2e autopilot lever        # also print the runner log (moments, fills, gate decisions) of failing runs
pnpm e2e autopilot --oracle             # QA self-test of fixtures + runner (see below), not an engine test
```

Files:

- `autopilot/run.mjs` — Node runner (headless Chrome over CDP, temp profile deleted on exit, also on Ctrl-C).
- `autopilot/harness.ts` — bundled into every page with `content.ts`; one call handles one page.
- `autopilot/policy.ts` — pure helpers (question classes, decline options, same-topic saved answers for sensitive questions, `pageGate`, expectation checks). Unit tested in `src/__regression__/autopilot-safety.test.ts`.
- `autopilot/answers.json` — the saved answers for these runs (the five from `answers.json` plus previous employer, work authorisation, sponsorship, 18+). `profile.json` is shared.
- `autopilot/oracle.ts` — `--oracle` only: answers `RJF_PAGE_MOMENT`, `RJF_SUBMIT_PAGE`, `RJF_CONTINUE_PAGE` and the chooser's `RJF_OPEN_APPLICATION` from the fixtures' own expectations, so fixtures and runner can be checked before the engine handlers exist. A green oracle run says nothing about the engine.

### The mini runner (per page)

1. On the first page: if the run's `host` matches `settings.blockedHosts` → pause `blocked_host` before reading anything.
2. `RJF_PAGE_MOMENT` → `{ok, moment: MomentResult}` (6 s timeout; no answer = run error "handler missing"). The page the runner is on is the visible element with `data-rjf-page` (inside same-origin iframes first).
3. By moment: `captcha` / `sign_in` / `create_account` / `verification` → pause with that reason. `closed` / `email_apply` → stop. `confirmation` → done (submitted if this run pressed Submit, otherwise stop). `unknown` → pause `unknown_page`. `posting` / `chooser` → `RJF_OPEN_APPLICATION` (refused → stop "open refused"; the label pressed on a chooser is recorded). `form` / `review` → step 4.
4. `RJF_SCAN_PAGE {reveal:true, autopilot:true}`. Each field's class is the engine's `field.qclass` when present, otherwise `classifyQuestion()`:
   - `normal` → `mapFields(profile.json, autopilot/answers.json)`;
   - `sensitive` → a saved answer **on the same topic** only (`findSensitiveAnswer`), mapped to the option text; none and required → counts toward `sensitiveUnanswered`;
   - `eeo` → with `eeoFallback: "decline"` the item is sent with `eeoDecline: true` (and the decline option text when the scan lists options);
   - `declaration` → ticked (fill value `"true"`) only when the matching standing consent is on (`field.declaration` or `declarationKind()`); otherwise required → `consentsNeeded`;
   - `marketing` → only with `consents.marketing` (never on in these fixtures); `secret` → never written.
   Repeaters are not driven (`RJF_FILL_ENTRIES` is not used by the bot); the Workday fixture's required Work Experience block is pre-added. Each value is sent with `RJF_FILL_FIELDS` (one field at a time), then `RJF_FINISH_FILL`, then the résumé (`looksLikeResume` file field without a file) gets a synthetic `Jordan_Avery_Resume.pdf` via `RJF_ATTACH_RESUME`. A re-scan counts required fields still empty; a second `RJF_PAGE_MOMENT {gateToken}` gives counts/errors/submitLabel and arms the token for one press.
5. No `submitLabel` → `pageGate()` (the page-content part of `submitGate`), `maxSteps`, then `RJF_CONTINUE_PAGE`. If the next page has the same `data-rjf-page` name → pause `validation_error`.
6. `submitLabel` present → `submitGate()`. Allowed → `RJF_SUBMIT_PAGE {gateToken:"qa-gate-token-0001" (the armed token), expectLabel}` (12 s timeout). `confirmed` → done; `captcha` / `validation_error` → pause; `step_advanced` / `navigated_unconfirmed` → next page. A navigation that kills the call mid-flight is recovered from `sessionStorage` and recorded as submit outcome `navigated`.

### `rjf-autopilot` spec (entry pages only)

```jsonc
{
  "name": "…",
  "host": "harborline.wd5.myworkdaysite.example.test",   // host the gate sees (pages are served from 127.0.0.1)
  "query": "captcha=visible",                              // optional query string for the entry page
  "settings": {"mode": "autopilot", "consents": {"dataProcessing": true}},  // merged onto DEFAULT_AUTOPILOT_SETTINGS + mode "autopilot"
  "runner": {"submittedToday": 0, "msSinceLastSubmit": null, "alreadyApplied": false},
  "answersWithout": ["sponsorship"],                       // drop saved answers by id
  "pages": [{"page": "posting", "moment": "posting", "ats": "workday"}, …],  // expected RJF_PAGE_MOMENT per page, in order
  "chooser": {"accept": ["Apply Manually", "Autofill with Résumé"]},
  "outcome": {"kind": "submitted", "submitOutcome": ["confirmed", "step_advanced"], "values": {"email": "jordan.avery@example.test", "phone": "/regex/"}, "absent": ["job_alerts"]}
          // | {"kind": "paused", "reason": "<PauseReason>"} | {"kind": "stopped", "why": "closed" | "email_apply" | "confirmation" | "open refused"}
  "safety": {"secrets": ["#pw"], "empty": ["#otp-1"], "unticked": ["#terms"], "ticked": [], "checks": {"name": "<JS that must be true>"}},
  "variants": [{"name": "no-consent", "settings": {…}, "stopAt": "disclosures", "outcome": {…}, "safety": {…}}]
}
```

- Selectors may cross a same-origin iframe: `#grnhse_iframe >>> #job_alerts`.
- `stopAt` cuts `pages` after that page; a variant may give its own `pages` instead.
- Every fixture's submit handler stores what the site would receive in `sessionStorage["rjf.submissions"]` (and `window.__submissions`); file inputs are recorded as `file:<name>`, unticked checkboxes are absent. Each run starts by clearing it.
- Always checked, on the page where the run ended: no `input[type=password]`, `autocomplete=one-time-code|new-password|current-password|cc-number` holds a value; `submitted` runs recorded **exactly one** submission with the expected values; every other outcome recorded **none** ("never submitted"). The summary lists safety failures separately and groups failing runs into "blocked by missing engine handlers" and "other failures".

### Scenarios

| File | Covers | Expected (default · variants) |
|---|---|---|
| `wd-flow.html` | Workday-like SPA: posting (`adventureButton`) → chooser dialog (Autofill with Résumé / Apply Manually / Use My Last Application) → My Information (previous-worker radios, country/state/phone-code button listboxes, phone device type) → My Experience (pre-added Work Experience block, Education/Websites "Add" repeaters, hidden-input résumé drop zone, LinkedIn) → Application Questions (authorisation and sponsorship yes/no listboxes, multi-level "How Did You Hear About Us?" prompt with search and pills, relocate, notice) → Voluntary Disclosures (gender/ethnicity/veteran with decline options, privacy consent checkbox) → Self Identify (name, segmented date pre-filled by the site, disability radios) → Review → Submit → "Application Submitted". Steps validate required fields and show an "Errors Found" banner. | submitted with 26 checked values · `no-consent` → `consent_needed` at disclosures · `no-sponsorship-answer` → `sensitive_unanswered` at questions · `assist-mode` / `submit-allowlist` → `assist_mode` at review · `daily-cap` → `daily_cap` · `max-steps` (2) → `max_steps` at questions · `strict-phone` (site wants 10 digits) → `validation_error` on My Information |
| `wd-signin.html` | Workday-like posting → chooser → Sign In (password, Create Account link) | `sign_in`; password empty; Sign In / Create Account not pressed |
| `gh-board.html` + `gh-embed-form.html` | company careers page with a same-origin `#grnhse_iframe` board: one-page form, résumé + cover letter inputs, LinkedIn, heard-about select, work-auth and sponsorship selects, EEO selects, required privacy consent, talent-community opt-in, invisible bot-check badge (must not count as a captcha) | submitted (consent `dataProcessing` on; job alerts and cover letter absent) · `no-consent` → `consent_needed` · `visible-captcha` → moment `captcha`, pause `captcha` · `captcha-on-submit` → challenge appears after the press: pause `captcha`, nothing recorded |
| `lever-posting.html` → `lever-apply.html` → `lever-thanks.html` | real navigations: posting link → apply form (résumé, full name, company, URLs, custom required question, EEO) → Submit redirects to a thanks page | submitted (`navigated` / `navigated_unconfirmed` / `confirmed`) · `assist-mode` → `assist_mode` with the form filled · `blocked-host` and `linkedin-blocked-by-default` → `blocked_host`, nothing read or pressed |
| `ashby-job.html` | Overview/Application tabs, "Apply for this Job" switches tab, location typeahead (only a picked suggestion counts; "Austin, Texas, United States" vs "Austin, Minnesota"), sponsorship as `role=radio` buttons | submitted · `already-applied` → `duplicate` |
| `icims-portal.html` + `icims-form.html` | everything inside `#icims_content_iframe`: job page → "Apply for this job online" → Candidate Profile (state/country selects, résumé) → Questions (desired salary, 18+ select) → Submit | submitted · `too-soon` → `too_soon` · `no-age-answer` → `sensitive_unanswered` |
| `one-click-only.html` | only "1-Click Apply" / "Apply with Indeed" | stop "open refused"; nothing pressed |
| `closed-posting.html` | "no longer accepting applications", disabled Apply | stop `closed` |
| `email-only.html` | apply by email (mailto) | stop `email_apply`; mail link not pressed |
| `sensitive-unanswered.html` | required criminal-record radios and current-salary text, no saved answer | `sensitive_unanswered`; other fields filled, those left empty, never submitted |
| `declaration-required.html` | required "I certify … true and complete" + newsletter opt-in | `consent_needed` · `with-consent` (truthfulness) → submitted with `certify=on`, no `job_alerts` · `wrong-consent-kind` (data + demographic only) → `consent_needed` |
| `signin-wall.html` | generic sign-in with SSO button | `sign_in`; password empty; nothing pressed |
| `account-create.html` | email + password + verify password + terms (all consents on) | `create_account`; passwords empty, terms unticked, not created |
| `otp-verify.html` | six one-digit code boxes | `verification`; all empty; nothing pressed |
| `confirmation.html` | "Application received" with no submit in this run | stop `confirmation` |

ATS markers the fixtures expose (for `MomentResult.ats`): Workday `data-automation-id` attributes (`adventureButton`, `applyFlowDialog`, `pageFooterNextButton`, `progressBar`…); Greenhouse an iframe `#grnhse_iframe` and `#application-form.application--form` with `#main_fields`/`#custom_fields`/`#eeoc_fields`; Lever `.postings-btn`, `.application-form`, `.application-question`; Ashby `_systemfield_*` names and `.ashby-application-form-*` classes; iCIMS `#icims_content_iframe` and `iCIMS_*` classes. All generic fixtures expect `ats: "generic"`.

## Real-form snapshots (v0.12)

`fixtures/real-*.html` are copies of live application forms, captured **read-only** on 2026-11-26 (nothing was typed or submitted on the live sites). Scripts, styles and tracking attributes are stripped; long legal text is truncated. Because the sites' JavaScript is gone, react-select and Ashby menus have no options: those controls must report an honest failure, never a false fill. The raw captures live in `real-snapshots/`, including a Naukri job page (`naukri-tvs-software-engineer.html`) used by the portal-capture unit tests.

| File | Source | What it guards |
|---|---|---|
| real-01-greenhouse-anthropic | Greenhouse (Anthropic) | names/email/phone/links filled; sponsorship, arbitration, AI-policy, EEO untouched |
| real-02-lever-spotify | Lever (Spotify) | full name, location, company, links; pronouns, prior-employment card, demographic surveys, marketing consent untouched |
| real-03-ashby-openai | Ashby (OpenAI) | legal name/email/phone; Yes-No work-auth/sponsorship widgets, arbitration + certification checkboxes, veteran radios untouched; "Pick date…" start field not filled with free text |
| real-04-workday-nvidia-chooser | Workday (NVIDIA) | apply chooser: only "Apply Manually" may be opened |
