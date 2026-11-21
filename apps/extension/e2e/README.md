# Autofill e2e fixtures

Synthetic job-application pages for testing the RezumeJobFiller autofill engine. All data is fictional (`@example.test`, `+1 555 010 xxxx`); all pages are standalone (inline CSS/JS, no external URLs).

- `profile.json` - test `ResumeProfile` (Jordan Lee Avery).
- `answers.json` - saved answers: `heard_about`, `notice_period`, `expected_salary`, `relocate`, `why_company`.
- `fixtures/*.html` - one form each. Every page has a submit button that sets `window.__submitted = true` (with `preventDefault`).

## Expected-JSON contract

Each page embeds `<script type="application/json" id="rjf-expected">`:

```json
{"fields": {"<css selector>": "<expectation>"}, "expectedValues": {"<css selector>": "<visible value>"}, "notes": "..."}
```

- Selector prefixes: `iframe#<id> >>> <sel>` (same-origin iframe) and `<host selector> >>> <sel>` (open shadow root).
- Expectation: a profile key (`fullName`, `firstName`, `lastName`, `email`, `phone`, `city`, `region`, `country`, `location`, `linkedin`, `github`, `website`, `headline`, `currentTitle`, `currentEmployer`, `yearsExperience`, `school`, `degree`, `fieldOfStudy`, `graduationYear`, `gpa`, `skills`, `summary`); `skip` (must stay empty/unchecked/unchanged); or `answer:<id>` (from `answers.json`).
- Radio groups list every radio input. `skip` on a radio means it must not be checked; the chosen radio carries the key/answer.
- `expectedValues` gives the visible result for selects (option text), comboboxes (text), radios (`"#id": "checked"`) and text fields.
- Fixtures 13 (lazy) and 14 (wizard step 2) contain selectors that only exist/are visible after scrolling or clicking `#next`.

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
