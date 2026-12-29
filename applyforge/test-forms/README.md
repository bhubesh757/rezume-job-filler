# ApplyForge synthetic test forms

**These are synthetic replicas. Every company here is fictional, every page shows the banner
"Synthetic test form - not a real company", and nothing is ever sent anywhere: "submit" only swaps the
page for an in-page confirmation. Passing tests against these forms does NOT prove that ApplyForge works on
the live Greenhouse, Lever, Workday, iCIMS, LinkedIn or Naukri sites.** The markup is original; it only
imitates each platform's publicly visible structure and naming conventions (ids, `name` patterns,
`data-automation-id`s, layout) so that the extension's adapters have something realistic to run against.
No CSS, branding, logos or text was copied.

## Run them by hand

```bash
cd /home/user/applyforge/test-forms
python3 -m http.server 8765 --bind 127.0.0.1
# open http://127.0.0.1:8765/greenhouse/apply.html   (add ?captcha=1 for the CAPTCHA variant)
```

## What each folder mimics

| Folder | Fake company | Mimics | Notable behaviour |
|---|---|---|---|
| `greenhouse/` | Northwind Robotics | hosted job board | `#application_form`, ids `first_name/last_name/email/phone`, resume + cover letter file, `job_application[answers_attributes][n][...]` custom questions (select/textarea), EEO selects (gender, race, veteran, disability), required sponsorship question |
| `lever/` | Fabrikam Labs | hosted posting `/apply` | inputs wrapped in `<label>`, `name/email/phone/org/location`, `urls[LinkedIn]`, `urls[GitHub]`, `urls[Portfolio]`, `comments` textarea, resume file, "Submit application" |
| `workday/` | Contoso Health | apply wizard | 5 steps (My Information, My Experience, Application Questions, Voluntary Disclosures, Review); only the current step is in the DOM; `data-automation-id` everywhere; custom `button[aria-haspopup=listbox]` dropdowns whose listbox is created on click; Next/Back; required work-authorization and sponsorship; required consent checkbox (`agreementCheckbox`) that must be ticked by the person; Next is blocked with an error banner while required fields are empty |
| `icims/` | Tailspin Logistics | framed portal | parent page + `#icims_content_iframe`; classic table layout; ids with dots (`PersonProfileFields.FirstName`); age-18 question |
| `linkedin/` | Woodgrove Analytics | Easy Apply modal | `role=dialog` modal; Contact info -> Resume -> Additional Questions -> Review -> "Submit application"; phone country code select; whole-number years questions validated like the real site ("Enter a whole number between 0 and 99"); work-authorization radio |
| `naukri/` | Litware Infotech | Indian job portal | Current/Expected CTC (LPA), notice period select (15 days or less / 1 month / 2 months / 3 months), total experience years + months selects, current-location suggestor that only accepts a picked suggestion (hidden `currentLocationId`), key-skills chip input (Enter or comma) |
| `generic/` | Adventure Works Studio | company career site | real React 19 controlled form (built from `react-src/` with esbuild): ARIA combobox, radio group, checkbox group, date, 300-char textarea with counter, inline invalid-email error, client-side required validation, privacy-consent checkbox; `#state-preview` shows React's own state |
| `edge/` | Proseware Inc | edge cases | field inside an open shadow root, label only via `aria-labelledby`, two honeypots (off-screen "Website", `display:none` "Phone"), disabled and read-only fields; `duplicate.html` shows an "already applied" warning |

## Test hooks every form exposes

- `window.__afState` - values seen by the page's own bubbling `input`/`change` listeners (proves real events fired).
- `window.__afSubmitCount`, `window.__afSubmitted` - how many times the mock accepted a submission, and the payload.
- `#af-confirmation` - "Application submitted ... Thank you for applying to <company>".
- `?captcha=1` - adds `<div class="g-recaptcha" data-captcha>`; the mock refuses to submit while it is present.
- Workday: `window.__wdStore`, `window.__wdStep()`; LinkedIn: `window.__eaStore`, `window.__eaStep()`.

## Rebuild the React form

```bash
cd test-forms/react-src && npm install && npm run build   # writes ../generic/app.js
```
