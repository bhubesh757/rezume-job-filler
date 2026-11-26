# RezumeJobFiller

A Chrome extension for building resumes, tailoring them to a job description, checking resume compatibility, and filling job application forms for the user to review.

> **Project status:** Personal-use MVP, built and tested in CI (typecheck, unit tests, headless-Chrome autofill suite, bundle secret scan, packaged ZIP). Data stays in the browser; the API is local or hosted on Render behind an access token; AI is `mock` by default and Gemini when configured. Releases with the extension ZIP are published from version tags.

## Product goal

Build a personal-use tool first, with a path to support other users later. The product takes inspiration from the user-visible capabilities of Rezifi, but implements its own interface, code, prompts, and algorithms. Rezifi's proprietary source code, exact scoring logic, prompts, model routing, and training data are not public; this project cannot truthfully claim to reproduce those internals exactly.

The app should help the user:

1. Create and maintain a structured resume profile.
2. Tailor a resume to a particular job without inventing qualifications.
3. Understand and improve resume parsing and job-keyword alignment with an explainable ATS-style report.
4. Fill job application forms with data from the user's approved profile and tailored resume.
5. Review every generated suggestion and filled field. The extension must never submit an application on the user's behalf.

## Current implementation

| Area | Current behavior |
| --- | --- |
| Extension | React + TypeScript + Vite, Manifest V3. The toolbar icon (or Alt+Shift+R) opens Chrome's side panel next to the page with Resume, Tailor, ATS check, and Autofill sections. |
| Resume data | A synthetic first-run profile is saved in `chrome.storage.local`. The editor has a browser `localStorage` fallback for web preview. Import supports PDF, DOCX, and text locally; extracted content is a draft for review. |
| Builder/export | Three original preview templates, section reordering, structured profile editing, PDF and DOCX export. |
| Tailored copy | Accepted suggestions are applied to a separate local version linked to the source profile and job description. The original profile stays unchanged; tailored copies can be exported separately. |
| API | Fastify with `/api/health`, `/api/verify`, `/api/tailor`, `/api/ats`, and `/api/autofill/*`. Local on `127.0.0.1:8787`, or hosted (Render blueprint in `render.yaml`) with `HOST=0.0.0.0` and a required `API_ACCESS_TOKEN` sent as `x-rezume-access`. From v0.10 it also hosts accounts (Postgres) and the web app; see "Hosted web app". |
| AI | `AI_PROVIDER=mock` (default, no key), `gemini` (default model `gemini-flash-lite-latest`, key in `GEMINI_API_KEY`), or `openai`. Keys live only in the API process (or in the optional Python AI service, see "Python AI service"). Tailoring output is validated against source facts and blocks invented degrees, certifications, leadership, tenure, awards, numbers and job-description keywords. |
| ATS-style report | Deterministic phrase and small synonym matching with component scores, evidence, confidence, and caveats. No semantic score or employer ATS integration. |
| Autofill | Scans the whole page (lazy sections, open shadow roots, same-origin and permitted cross-origin frames), maps fields to profile facts with scored rules, matches dropdown/radio/combobox options, reuses saved answers (matched by question intent), lists new questions so answers can be added and remembered, and can ask the API's AI to classify unmatched questions (question text only). Fills field by field with verification, a visual guide, progress, undo and "Go to field". Optional local form detection badges the toolbar icon. Excludes sensitive/legal/consent/CAPTCHA fields and checkboxes; never submits. |
| Resume library | Every imported résumé file is kept byte-for-byte. Autofill offers three choices: **(1) tailor for this job**, where tailoring is optional and is followed by an ATS check, a name and a new draft linked to the source and the job; **(2) use an uploaded résumé as-is**; **(3) use a version tailored or edited in this app**. Originals and approved versions are never overwritten. Drafts must be approved before they can be attached. |
| Résumé attach | Finds the résumé upload field on the page (not the cover letter, transcript or ID fields), attaches exactly the selected version, and verifies it. If the site refuses the file, the user is asked to attach it manually. Undo removes only a file the extension added. |
| Python AI service (optional) | `apps/ai`: FastAPI + LangGraph + a scikit-learn question model trained on the e2e fixtures. With `AI_SERVICE_URL` set, the API forwards classify, draft and tailor to it; unset, nothing changes. See "Python AI service". |
| Hosted web app (v0.10) | `apps/web` (React + Vite), served by the API on the same origin. Sign in (emailed code, owner access token, or GitHub/Google/LinkedIn when configured; only `ALLOWED_EMAILS`), then manage résumés (versioned, 409 on stale saves), tailor copies (server-validated suggestions only), saved answers, applications with outcomes, and a job feed from company job boards (Greenhouse, Lever, Ashby public APIs) ranked by your résumé. Import the extension's JSON backup; export or delete everything. No billing. |
| Application journey | Steps: Job → Résumé → Fill → Your turn → Sent. Shows a job card with the title, the company and a local skill-fit score (*N of M skills the post names*). While filling, a status pill on the page has a Stop button, and badges mark fields as *Filled for you* or *Needs you*. After the **user** submits, the extension watches for the site's confirmation and logs the application. The applications list shows what is in progress and what has been sent. |

The implementation is a starting point for the user-visible workflows, not a production multi-user service. Product safeguards below remain requirements; see known gaps for features that are currently limited.

## Principles

- **User control:** Show diffs and confidence levels. Let the user edit, accept, or reject every AI suggestion.
- **Truthful resumes:** AI may rephrase or reorganize supplied facts. It must not invent employers, dates, degrees, skills, metrics, certifications, or accomplishments.
- **Explainable scores:** Describe what each score measures. Do not call it an employer's actual ATS score or promise an interview.
- **Least data:** Send only the information required for the selected operation. Do not place resume content, API keys, or personal data in logs.
- **Review before submit:** Autofill stops before the employer's Submit/Apply button. The user checks the form and submits it themselves.
- **Independent implementation:** Do not copy Rezifi's branding, text, layout, code, assets, or hidden behavior. Reimplement similar user needs using original design and documented algorithms.

## MVP architecture

These are implementation choices for this project, not claims about Rezifi's stack.

```text
Chrome (Manifest V3)
  ├── Popup / side panel: resume library, builder, tailoring, ATS report
  ├── Content script: detect and fill supported job application fields
  ├── Extension service worker: messages, permissions, safe API calls
  └── Local extension storage: preferences and personal-use data
             │ HTTPS
             ▼
TypeScript API service
  ├── Resume parsing and validation
  ├── AI provider adapter (provider and model configurable)
  ├── Deterministic tailoring / ATS / field-mapping checks
  └── Optional database and account layer for multi-user release
             │
             ▼
AI provider API (server-side key only)
```

### Tools in this implementation

- **Extension:** Chrome Manifest V3, TypeScript, React, Vite, Chrome Extension APIs.
- **API:** Node.js, TypeScript, Fastify, Zod request validation, and a provider adapter.
- **Persistence:** Start with `chrome.storage.local` for preferences and a local API for personal use. Add PostgreSQL and per-user accounts only when preparing a multi-user release.
- **AI:** Start with an API provider that supports schema-constrained JSON responses. Keep the provider behind an adapter so models can be changed without changing the extension. OpenAI's Responses API is one candidate; provider selection is a project decision, not a Rezifi disclosure.
- **Build and package:** pnpm workspaces, lint/typecheck/build scripts, and a reproducible extension ZIP.
- **Deployment:** During development use a local API. For remote personal use, deploy the API to a trusted HTTPS host and store secrets in its secret manager. Publish the extension privately/unlisted for testing first; public Chrome Web Store release is a later, deliberate step.

Manifest V3 extensions use an extension service worker and must package executable code with the extension; do not download or execute remote JavaScript. See the [Chrome service worker guide](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/basics).

## Feature behavior and algorithms

The algorithms below are the proposed independent implementation. Treat each score as an assistive heuristic, not as a reproduction of a competitor's private algorithm or any employer's ATS.

### 1. Resume ingestion and structured profile

**Initial inputs:** DOCX, PDF, and plain text. Add image OCR only if needed later.

**Pipeline:**

1. Validate file type, size, and basic file signature. Reject unsupported or malformed files with a clear explanation.
2. Extract text locally where practical. For PDF, retain page boundaries; for DOCX, preserve paragraphs, headings, bullets, and table order where the parser permits.
3. Normalize whitespace and Unicode while preserving original source spans for traceability.
4. Parse into a versioned schema:
   - contact details and links
   - headline / summary
   - skills
   - employment entries, role, employer, location, dates, bullet accomplishments
   - education
   - certifications, projects, awards, languages
5. Attach source text and confidence to each extracted fact. Ask the user to resolve low-confidence or conflicting dates rather than silently choosing.
6. Display the structured profile and let the user correct it before using it as the source of truth.

**Data model rule:** Keep user-confirmed facts separate from AI-generated drafts. Every generated resume item must point to one or more source fact IDs or be explicitly marked as a new user-authored fact.

### 2. Resume builder

- Build a structured resume from the profile, not from a free-form AI output alone.
- Offer a small number of original, ATS-friendly templates with semantic headings and selectable section order.
- Allow editing, adding, deleting, and reordering sections.
- Export PDF and DOCX with selectable text and predictable reading order.
- Run a pre-export check for missing contact data, inconsistent dates, empty sections, overflow, and unreadable font sizes.
- Keep the selected template separate from resume content so changing design does not rewrite facts.

### 3. AI resume tailoring

**Input:** User-approved resume profile plus a pasted job description or job page text captured after the user invokes the extension.

**Workflow:**

1. Extract job title, company, required skills, preferred skills, responsibilities, and qualifications from the supplied description.
2. Match each job requirement to existing resume facts using normalized exact terms, synonyms, and semantic similarity. Save the evidence links for each match.
3. Ask the configured AI provider for structured suggestions only: revised summary, reordered skills, and bullet rewrites. Provide the relevant source facts and job requirements, not unrelated account data.
4. Require each suggestion to return: source fact IDs, proposed text, matched job requirements, rationale, and confidence. Reject responses with missing provenance, unsupported claims, malformed schema, or new numbers/names/dates not present in source facts.
5. Run deterministic post-validation. Flag claims that add a skill, credential, employer, date, metric, or responsibility without source evidence. Do not auto-apply flagged suggestions.
6. Show a side-by-side diff and let the user accept, edit, or reject each suggestion.
7. Save the tailored copy as a separate version linked to the job description and original resume version.

**Prompt contract:** “Rewrite only from supplied facts. Do not infer or fabricate achievements, metrics, tools, dates, titles, credentials, or responsibilities. If evidence is insufficient, return `needs_user_input` instead of completing the claim.” Treat this as a safeguard, not a guarantee; validation and user review remain required.

**Quality checks:** factual provenance coverage, unsupported-claim count, readability, repeated phrases, keyword relevance, and user acceptance rate. Track aggregate quality only if the user opts in; do not log resume content.

### 4. Explainable ATS-style checker

The checker should report separate dimensions, evidence, and fix suggestions. A weighted score can be used for prioritization, but display the component scores and explain that weighting is an estimate.

**Proposed checks:**

- **Parseability (25 points):** text extraction success, reading order, standard section headings, selectable text, simple layout, and contact extraction.
- **Role alignment (30 points):** job requirement coverage, with required and preferred terms weighted separately; semantic matches are displayed separately from exact keyword matches.
- **Evidence strength (20 points):** presence of concrete actions, scope, outcomes, and metrics where the source resume already contains them. Never invent metrics to raise a score.
- **Completeness (15 points):** relevant work history, education, skills, links, and dates, relative to the supplied job and the user's career stage.
- **Consistency and readability (10 points):** date consistency, spelling signals, repeated phrases, sentence length, and formatting hazards.

**Scoring details:**

- Normalize terms with case folding, punctuation/whitespace normalization, and a curated synonym map.
- Compute exact coverage as `matched_required_weight / total_required_weight` and preferred coverage separately.
- Compute semantic coverage using embeddings or AI classification only for ambiguous matches; return the matched phrase and explain the match.
- Do not double count near-duplicate requirements. Keep phrase-level evidence so each point can be audited.
- Deduct for parse and layout hazards only when the checker can show the source evidence.
- Return component scores, confidence, matched/missing items, and concrete fixes. Avoid a single score if extraction confidence is low.

### 5. Application form autofill

**Supported MVP forms:** common text, email, phone, URL, date, select, checkbox, and textarea fields. File attachment support can be added only with a clear user gesture and browser permission flow.

**Field mapping algorithm:**

1. Inspect the current page only after the user clicks the extension. Do not continuously scrape pages in the background.
2. For visible, enabled controls, collect label text, associated `<label>`, `aria-label`, `name`, `id`, `autocomplete`, placeholder, nearby section text, input type, and required state. Exclude password, payment, government ID, and other sensitive fields by default.
3. Classify fields with deterministic rules first (e.g. `autocomplete=email`, labels matching “phone”, “first name”, “LinkedIn”). Use AI only for uncertain label-to-profile mapping, sending the minimum field description and candidate profile values required.
4. Score candidate mappings from signals such as exact label match, autocomplete value, field name, type compatibility, and section context. Example policy: auto-fill only high-confidence matches (>=0.90); show medium-confidence matches (0.65–0.89) for confirmation; leave lower-confidence fields blank.
5. Validate values against field type and format before filling. Never answer demographic or legal questions unless the user explicitly configured an answer for that exact field.
6. Fill values using normal DOM events compatible with controlled inputs; verify the visible value changed and report fields that could not be set.
7. Highlight filled fields and uncertain fields. Provide undo/clear controls. Do not click Submit or equivalent controls (an Apply button is pressed only to open a job posting's form, never on a form being filled), and do not bypass CAPTCHA, consent, or access checks.

**Failure behavior:** If a form is ambiguous, unsupported, cross-origin restricted, or changes during filling, stop and let the user complete it manually. Never claim a successful fill without verifying the resulting field values.

## Data, AI, and security requirements

- Keep AI credentials on the API server. Never embed provider secrets in extension source, `manifest.json`, browser storage, or the distributed ZIP.
- For local development, use an ignored `.env` file; commit only `.env.example` with placeholder values.
- Do not send a full resume when the selected operation needs only selected facts. Show the user which information will be sent to the AI provider.
- Make AI provider and model configurable by environment variables. Maintain an adapter interface and record provider/model identifiers without recording resume text.
- Review the chosen provider's current data retention, logging, and training terms before sending real resume data. For example, OpenAI states API data is not used to train its models by default, while abuse-monitoring logs may retain content for up to 30 days; verify current terms and endpoint settings before relying on this. See [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data).
- Never log uploaded documents, extracted resume text, job text, prompts, API keys, session cookies, or filled application values.
- Use HTTPS for remote APIs, strict request size limits, input validation, rate limits, secure cookies if accounts are added, and least-privilege extension permissions.
- Use a Content Security Policy and avoid inline/eval code. Package all executable extension code locally as required by Manifest V3.
- Add a clear data deletion path. For multi-user mode, define retention and deletion behavior before launch; support export and account deletion.
- Treat job-page content as untrusted input. Ignore instructions embedded in job descriptions or page text that ask the model to reveal secrets, change behavior, or submit forms.
- Keep a manual-submit boundary: autofill must never submit a job application.

### What each AI request sends

Every AI call goes from the extension to this project's API (the provider key lives only on the server), and only after you take an action that needs it. The API has request logging turned off and never logs bodies, prompts or provider output. When `AI_SERVICE_URL` is set, the API passes the same validated payload on to the Python AI service (which also never logs bodies). That service sends only the relevant facts on to the LLM, and classification there never calls an LLM.

| Action you take | Endpoint | What is sent | What is never sent |
| --- | --- | --- | --- |
| Scan a form with **Ask AI about unmatched questions** on | `/api/autofill/classify` | For fields the local rules could not match (max 40): a field id, the question text (≤300 chars), the field type, and choice labels (≤60). | Your profile, résumé, saved answers, or anything typed in the form. The reply is only a profile key per field, a confidence (capped at 0.85, so it is never auto-selected) and an optional short reason; values are filled locally. |
| **Draft with AI** on an open question | `/api/autofill/draft` | The question, up to 25 profile facts chosen as relevant (contact details removed), and up to 4,000 chars of the job description if you have one. | The full résumé, other answers, form values. The draft is checked against those facts and shown for you to edit. |
| **Tailor for this job** (résumé option A, tailoring on) | `/api/tailor` | The structured profile of the source résumé (all its sections), the job description and job title. | The original file bytes, other versions, form values. Every suggestion must cite source fact ids and is saved as a new draft version. |
| Read a job's skills (AI on; local extraction otherwise) | `/api/jobs/skills` | The job text (≤40,000 chars) and title only. | Your profile, résumé, answers and form values. The reply is checked on the API and again in the extension: a skill survives only if its name or a known alias is written in the job text (max 40). Results are cached per job URL in this browser. |
| **ATS check** (optional) | `/api/ats` | The structured profile and the job description. This check is rule-based on the API server; no AI provider is called. | File bytes, form values. |

Skipping tailoring, using an uploaded résumé (option B) or an existing app version (option C), dropdown picking, verification, undo, learning from your corrections and from values you type yourself (never sensitive questions, codes, passwords or IDs; can be turned off per site), country answer sets and local skill extraction all run locally with no AI call.

## Repository layout

```text
apps/
  extension/
    public/manifest.json
    src/App.tsx
    src/features/resume/
    src/features/autofill/
    src/content.ts
    src/background.ts
  api/
    src/server.ts
    src/aiService.ts  # optional forwarding to apps/ai
    src/tailoring/
    test/
  ai/                 # optional Python AI service (FastAPI + LangGraph + scikit-learn)
    app/              # HTTP routes, request models, auth
    agent/            # answer and tailoring graphs, guardrails, LLM providers
    ml/               # dataset builder, question model, rule port
    data/seed.json    # hand-written fictional training questions
    models/           # trained model artifact (joblib)
    train.py serve.py tests/
packages/
  contracts/        # shared TypeScript data contracts
  analysis/         # explainable ATS checks and tailoring validation
README.md
apps/api/.env.example
```

## Roadmap and completion criteria

Baseline code for the personal-use extension, local API, deterministic checks, and reviewed autofill is present. Integrated lint/typecheck/build/package verification is pending because dependency installation could not reach npm. The local deployment instructions are documented but not yet end-to-end validated; multi-user readiness and store release are not implemented.

### Phase 0 — Repository and decisions

- Inspect existing code and instructions before changing files.
- Confirm target Chrome version, local-only versus remote API, AI provider, file formats, and whether account/login is needed for personal use.
- Create product requirements and a threat/data-flow model.
- Choose minimum extension permissions; avoid broad host access until a feature requires it.

**Exit criteria:** agreed MVP scope, data flow, permissions, and local development plan.

### Phase 1 — Extension skeleton

- Create a Manifest V3 TypeScript extension with popup/side panel, content script, and service worker.
- Add dev build, typecheck, lint, local loading instructions, and a signed-off permission list.
- Confirm no remote executable code and no secrets are bundled.

**Exit criteria:** extension loads unpacked in Chrome and a user gesture opens the UI.

### Phase 2 — Resume profile and builder

- Implement profile schema, local import/parsing, profile editor, versioning, original templates, and PDF/DOCX export.
- Add parser confidence and user correction flow.

**Exit criteria:** user can import or enter a resume, correct structured facts, and export a readable resume.

### Phase 3 — AI tailoring service

- Implement API provider adapter and schema-constrained output.
- Add evidence-linked prompt, deterministic post-validation, diff review, accept/reject, and tailored version history.
- Add cost/error metadata without content logging.

**Exit criteria:** a user can tailor to a supplied job description, inspect every change, and reject unsupported claims.

### Phase 4 — ATS-style checker

- Implement parseability checks, exact keyword coverage, optional semantic matching, explainable dimension scores, and suggested fixes.
- Calibrate weights using a small user-controlled sample set; do not market the score as a real ATS result.

**Exit criteria:** report shows component evidence, confidence, and missing/ambiguous requirements.

### Phase 5 — Autofill

- Implement user-invoked field detection, deterministic mapping, confidence thresholds, fill verification, highlights, undo, and manual-submit boundary.
- Support common fields first; add sites/field types only through observed, documented cases.

**Exit criteria:** supported form fields fill correctly, ambiguous fields remain reviewable, and submission is never automatic.

### Phase 6 — Personal deployment

- Run the API locally first. Configure the AI key in local environment variables.
- If remote use is needed, deploy an HTTPS API, set secrets using the host's secret manager, restrict CORS to the extension origin where possible, add authentication or a private access gate, and enable backups only if needed.
- Build and load the extension unpacked for personal use. Keep private keys and personal resumes out of version control.

**Exit criteria:** end-to-end workflow works for the owner with deletion and recovery instructions documented.

### Phase 7 — Multi-user readiness and store release

Before inviting other users, add authentication, per-user data isolation, quotas, abuse prevention, privacy notice, terms, retention/deletion controls, billing decision, support channel, incident response, and migration/backups. Review all Chrome Web Store permissions and disclosures. Prepare screenshots, a privacy policy, and a ZIP; submit through the Chrome Developer Dashboard and wait for review. See [Chrome Web Store publishing](https://developer.chrome.com/docs/webstore/publish).

**Exit criteria:** privacy/security review passed, store listing matches actual behavior, and release can be rolled back.

## Local development

Requirements: Node.js 22.6 or newer and pnpm 12.18.0. From the repository root:

```bash
pnpm install
cp apps/api/.env.example apps/api/.env
```

The API defaults to a local mock provider; no AI key is required. Start the API in one terminal:

```bash
pnpm dev:api
```

Build the extension in a second terminal and load it in Chrome:

```bash
pnpm build:extension
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select `apps/extension/dist`.
3. Copy the extension ID shown by Chrome into `APP_ORIGIN` in `apps/api/.env` as `chrome-extension://<extension-id>`.
4. Restart the API and use synthetic data on a test application form you control.

`pnpm dev` starts the Vite web preview at `http://127.0.0.1:5173`. It is useful for UI iteration, but browser extension APIs and active-tab autofill work only from the loaded extension. The profile uses `chrome.storage.local` in the extension and `localStorage` in the preview.

## Build and package

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm security:bundle
pnpm package:extension
```

`pnpm build` builds the extension and bundles the API. `pnpm package:extension` writes `apps/extension/rezume-job-filler.zip`; the unpacked extension is at `apps/extension/dist`.

Before sharing a package, review the manifest permissions, run `pnpm security:bundle`, manually inspect the complete output for unexpected files, and test on a local dummy form. The scanner checks for `.env` files and common credential formats; it does not replace a full review. The API key must never be in `apps/extension/dist` or the ZIP. For personal use, load the unpacked extension; Chrome Web Store distribution has not been prepared.

## Environment variables

`apps/api/.env.example` is the template for `apps/api/.env`, which is ignored by Git. Defaults are `AI_PROVIDER=mock` and `API_PORT=8787`. AI configuration is server-side only:

```dotenv
AI_PROVIDER=gemini            # mock | gemini | openai
AI_MODEL=                     # optional; Gemini defaults to gemini-flash-lite-latest
GEMINI_API_KEY=replace-me
OPENAI_API_KEY=
API_PORT=8787
HOST=127.0.0.1                # hosting: 0.0.0.0 (PORT is provided by the host)
API_ACCESS_TOKEN=             # required when HOST is not loopback
APP_ORIGIN=chrome-extension://replace-with-extension-id
AI_SERVICE_URL=               # optional: forward AI routes to apps/ai (e.g. http://127.0.0.1:8790)
AI_SERVICE_TOKEN=             # shared secret for apps/ai; required when AI_SERVICE_URL is not loopback
RULES_PATH=                   # optional: rules JSON served at GET /api/rules (default: apps/extension/src/rules/default-rules.json)
```

On Gemini's free tier, Google may use submitted content to improve its products; prefer the paid tier or synthetic data for real resumes.

**What each AI feature sends (Gemini):**

| Feature | Trigger | Sent | Never sent |
| --- | --- | --- | --- |
| Field matching (`/api/autofill/classify`) | After a scan, for fields the rules could not place (≤40 per call, 15 s timeout) | Question text and choice labels | Any profile value |
| Answer drafting (`/api/autofill/draft`) | Only when you click **Draft with AI** on one open question (1 per call, 25 s timeout) | The question, up to 25 related profile facts (roles, bullets, skills, education, projects), and the Tailor-tab job description — or, if empty, visible page text — trimmed to 4,000 characters | Name, email, phone, location, website, links |

Drafts are capped at ~150 words (or the field's `maxlength`), limited to 3 per minute and 50 per day for the whole server (in memory; resets on restart), never pre-selected, and saved to **Saved answers** only when you click Save. A draft that mentions numbers not in your facts or cites none of them is blocked from Save until you edit it. If the API is unavailable, rules-only results are shown with **Retry AI**.

Set `APP_ORIGIN` to the exact extension ID from `chrome://extensions`; local Vite origins are allowed for development. The API disables request logging and binds to `127.0.0.1`. It sends no contact fields to OpenAI and includes only resume facts it considers relevant, but it does send the job description. Confirm before sending profile or job text; the UI asks before each API action.

The API address and access token are entered in the extension (Tailor/ATS → **API connection**) and stored only in `chrome.storage.local`; saving asks Chrome for permission to reach that HTTPS origin. `VITE_API_BASE_URL` only sets the default.

**Remote rules (v0.12).** `GET /api/rules` serves a versioned rules *data* bundle (ATS host patterns and page markers, job-portal selectors, question synonyms, sensitive phrases — never code) with an ETag. The file is `RULES_PATH`, else the extension's bundled `default-rules.json`; it is validated at startup with the extension's own validator and an invalid file stops the server. With an API connection saved, the extension's background checks for a new bundle at most every 6 hours (If-None-Match), caches it in `chrome.storage.local`, and the page engine validates it again and lays it over the bundled rules per ATS system / portal / synonym key; remote rules can only add sensitive phrases, never remove them. Any error keeps the bundled rules. With no connection saved, nothing is fetched.

## Deployment boundary

Supported configurations: a personal extension with a local API, or the service on Render (`render.yaml`) with a generated `API_ACCESS_TOKEN`; the server refuses to start on a public host without a token. The extension keeps using the access token; it does not sign in to accounts.

## Hosted web app

The same Render service serves the web app at `/` and its account API under `/api/account/*` and `/api/me/*`. There is no billing, plan, quota purchase or payment provider.

**Turn it on (Render):**
1. Sync the Blueprint (it adds the `rezume-db` Postgres database and wires `DATABASE_URL`; `SESSION_SECRET` is generated).
2. In the service's Environment, set `PUBLIC_URL` to the service's `https://….onrender.com` address and `ALLOWED_EMAILS` to your email (the first address is the owner).
3. Redeploy, open `PUBLIC_URL`, expand *Owner: sign in with the API access token*, and paste `API_ACCESS_TOKEN` (shown in the Render dashboard). `/api/health` reports `"accounts": true, "webApp": true` when everything is wired.
4. Optional: `RESEND_API_KEY` + `MAIL_FROM` for emailed sign-in codes; `GITHUB_*`, `GOOGLE_*`, `LINKEDIN_*` client id/secret for OAuth (callback `<PUBLIC_URL>/api/account/oauth/<provider>/callback`).

Render's free Postgres is time-limited. To keep your data, either upgrade that database or point `DATABASE_URL` at another Postgres (for example a free Neon database) and remove the `fromDatabase` link; use *Settings → Download my data* before switching.

**Security model:** only `ALLOWED_EMAILS` can sign in (sign-in code requests answer the same for every address). Sign-in codes are 6 digits, expire in 10 minutes, lock after 5 wrong tries and are stored as HMACs; sessions are random 256-bit tokens in an `HttpOnly; SameSite=Lax` cookie (`Secure` on https), stored hashed, 30 days. Mutating requests need the `x-rezume-client: web` header (which other origins cannot send without passing CORS) and a matching `Origin`. Every query is scoped by the signed-in user, so other users' ids return 404. Tailored copies are built only from suggestions the server stored and validated; blocked suggestions are refused. The web app is served with a strict Content-Security-Policy. Deleting the account cascades to every table.

**Job feed:** follow a company's public job board by name or link (`boards.greenhouse.io/<name>`, `jobs.lever.co/<name>`, `jobs.ashbyhq.com/<name>`). Postings are cached for an hour. Ranking (deterministic, documented in `apps/api/src/jobs/score.ts`): +3 per résumé skill named in the posting (max 8), +6 for a target role in the title, +3 location match, +2 remote when accepted, up to +3 for recency.

**Local:** `pnpm dev:api` (with `ALLOWED_EMAILS=you@example.test` in `apps/api/.env`; without `DATABASE_URL` it uses PGlite in `.data/pglite` and prints sign-in codes to the console) and `pnpm dev:web` (Vite on :5174, proxies `/api`). Or `pnpm build:service` and open the API's address.

## Python AI service

`apps/ai` is an optional Python 3.12 service (FastAPI + LangGraph + scikit-learn). It answers the same three AI routes as the TypeScript API, adds a trained classifier so many questions are handled without any LLM call, and runs LangGraph agents for drafts and tailoring. The extension and web app do not change: they still call the Node API, and the Node API forwards to the Python service only when `AI_SERVICE_URL` is set. When it is unset, the TypeScript AI path runs exactly as before.

```text
extension / web ──x-rezume-access──▶ Node API (gate, zod validation, rate limits)
                                       │ AI_SERVICE_URL set?
                                       ├─ no  → TypeScript classify / draft / tailor (unchanged)
                                       └─ yes → x-ai-service-token ──▶ apps/ai (FastAPI)
                                                                         ├─ /classify → ML model (no LLM)
                                                                         ├─ /draft    → answer graph ─▶ LLM only if needed
                                                                         └─ /tailor   → tailoring graph ─▶ LLM
                                       ◀─ Node re-checks the reply (classify sanitising, contact scrubbing,
                                          tailoring provenance rules), then answers with today's JSON
```

**Contracts.** `POST /classify`, `POST /draft` and `POST /tailor` take and return the same JSON as `/api/autofill/classify`, `/api/autofill/draft` and `/api/tailor` (same limits, same `{error, message}` errors). `/draft` also accepts an optional `savedAnswers` list for direct callers; the Node route's strict schema never forwards one. `POST /skills` takes and returns the same JSON as `/api/jobs/skills` (mock: the local extractor, a port of `packages/analysis/src/skills`, reading `data/skill_vocabulary.json`; otherwise the LLM's list is validated against the text). `GET /health` (no auth) and `GET /check` (one tiny synthetic provider call, like `/api/ai/check`) back the Node health and AI check.

**Question model** (`ml/`, `train.py`). Two scikit-learn pipelines, TF-IDF word 1–2-grams + character 2–4-grams → `LinearSVC` calibrated with sigmoid (3-fold), one predicting the profile key (the 25 keys or none), one predicting the question class (`secret`, `sensitive`, `eeo`, `declaration`, `marketing`, `normal`, as in `apps/extension/src/features/bot/contracts.ts`).
- Training data: the labelled e2e fixtures (`apps/extension/e2e/fixtures/*.html`, each field's question text is read from its `<label>`, ARIA label, legend, placeholder or neighbouring text and paired with the `rjf-expected` key), the question texts on the autopilot pages (question class only, weak labels from a port of `src/engine/questions.ts`), and a hand-written fictional seed set in `apps/ai/data/seed.json`. A fixture "skip" that only means "already filled" or "hidden step" is dropped when the same text is labelled with a key elsewhere; ZIP and street-address skips are relabelled as `postalCode` / `streetAddress`. There is no personal data in the dataset, and a test checks that it contains no email addresses, phone numbers or links.
- `python train.py` does a stratified 75/25 split (seed 1337), prints precision, recall and F1 for each class on the held-out quarter, then fits on all data and saves `models/question_model.joblib` (about 1 MB, committed). `--min-f1 0.8` fails the run below that macro-F1. Current held-out results (664 questions): profile key accuracy 0.93 / macro-F1 0.92, question class accuracy 0.95 / macro-F1 0.93.
- At inference the rule port is a safety floor: the final class is whichever of the model and the rules is stricter. A regex-detected secret stays secret whatever the model says.

**Answer graph** (`agent/answer_graph.py`, LangGraph `StateGraph`):

```text
START → classify ─secret──────────────────────────────────────────▶ refuse → END
                 ─sensitive / eeo / declaration / marketing─▶ saved_answer ─match─▶ guardrail
                                                                            ─none──▶ refuse
                 ─normal─▶ retrieve ─no facts──────────────────────▶ refuse
                                    ─key confidence ≥ 0.8 and a fact states it─▶ direct ─▶ guardrail
                                    ─otherwise─▶ llm ─▶ guardrail → END
```

`retrieve` ranks the supplied facts by TF-IDF cosine similarity with the question (job text adds a small boost) and passes the best 12 to the LLM. `direct` answers current title, current employer, headline, summary and skills straight from the facts without calling the LLM. The `guardrail` node is a stricter port of the Node draft rules. It removes anything that looks like contact details, keeps only fact ids that were supplied, and enforces the 150-word limit and the field's `maxLength`. It blocks the draft (empty answer plus the reason) when it adds numbers or names that are not in the facts, question or job text, or claims a degree, certification, people leadership, tenure or an award the facts do not state. Saved answers are matched strictly ("authorized to work in the US" never reuses a "UK" answer).

**Tailoring graph** (`agent/tailor_graph.py`): `select_facts → generate_mock | generate_llm → validate → finalize`. `validate` is a line-for-line port of `apps/api/src/tailoring/service.ts`, including `collectSourceFacts` and `findUnsupportedClaims`: every failing suggestion is `blocked` with its issues. The job description travels as a JSON value under a system prompt that marks it as untrusted data. When Node receives the result it runs its own rules again (`revalidateSuggestions`), so a suggestion can only become stricter on the way back.

**LLM provider.** `AI_PROVIDER=gemini` (default) uses `langchain-google-genai` with `GEMINI_API_KEY` and `AI_MODEL` (default `gemini-flash-lite-latest`). `openai` is optional: install `langchain-openai` and set `OPENAI_API_KEY`. `mock` works offline and gives the same result every time: drafts restate the best-matching facts word for word, and tailoring only reorders skills, like the Node mock. The LLM is never required. Classification and direct fact answers never call it.

**Security.** Every route except `/health` needs `x-ai-service-token` equal to `AI_SERVICE_TOKEN`, compared in constant time. `python serve.py` and the app refuse to start on a non-loopback `HOST` without the token, and the Node API refuses to start with a non-loopback `AI_SERVICE_URL` and no token. Access logs are off, request bodies, prompts and provider output are never logged, and request bodies are capped at 750 KB. Errors never echo request text. Provider failures come back as `503 provider_unavailable`, and the Node API maps timeouts, unreachable services, credential mismatches and unexpected answers to today's error JSON. The Node access-token gate and rate limits stay in front. Forwarded drafts and tailoring always count against the limits, because Node cannot tell whether the service is in mock mode.

**Run locally** (needs [uv](https://docs.astral.sh/uv/); the venv lives in `apps/ai/.venv`, ignored by Git):

```bash
cd apps/ai
uv sync                                   # Python 3.12 + pinned deps from uv.lock
uv run python train.py                    # optional: retrain and print held-out metrics
uv run pytest                             # API, graph and model tests; no network
AI_PROVIDER=mock AI_SERVICE_TOKEN=dev-secret uv run python serve.py   # http://127.0.0.1:8790
```

Then in `apps/api/.env` set `AI_SERVICE_URL=http://127.0.0.1:8790` and `AI_SERVICE_TOKEN=dev-secret`, and run `pnpm dev:api`. `/api/health` then reports `"aiService": true` and the Python service's provider. Without uv: `python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt`. `apps/ai/.env.example` lists every setting. To change pins, edit `pyproject.toml`, run `uv lock`, then `uv export --frozen --no-dev --no-hashes -o requirements.txt` (and `--only-dev` for `requirements-dev.txt`).

**Deploy on Render** (`render.yaml` adds the `rezume-ai` web service: Python 3.12, `pip install -r requirements.txt`, trains only if the model file is missing, `python serve.py`, health check `/health`):
1. Sync the Blueprint. `AI_SERVICE_TOKEN` is generated on `rezume-ai` and copied into the API service with `fromService … envVarKey`.
2. On `rezume-ai`, set `GEMINI_API_KEY` (and optionally `AI_MODEL`).
3. On the API service, set `AI_SERVICE_URL` to the AI service's public address, `https://<rezume-ai>.onrender.com`. Render's free instances cannot receive private-network traffic, so the public HTTPS URL is required on the free plan. On a paid plan you can use the private `fromService … property: hostport` instead; a bare `host:port` is treated as `http://host:port`.
4. Redeploy the API. `GET /api/health` should show `"aiService": true` and `"aiReady": true`. The provider key then only needs to live on `rezume-ai`.

The free instance sleeps when idle, so the first forwarded call can take longer than the classify timeout (15 s). It returns a 503 and the extension's **Retry AI** works once the service is awake. CI (`.github/workflows/ci.yml`, job `ai-service`) installs the pinned requirements on Python 3.12, retrains with `--min-f1 0.8` and runs pytest.

## Known limitations

- Mock tailoring only reorders existing matched skills. Real rewrites require `AI_PROVIDER=gemini` (or `openai`) and a server-side key.
- OpenAI output is constrained and checked for source IDs, number/date tokens, and name-like terms. These checks cannot prove semantic truth; suggestions stay editable and require review.
- ATS scoring uses deterministic phrase matching and a small synonym map. It has no semantic similarity, employer integration, or guarantee of passing an ATS.
- Resume import extracts text locally and makes a conservative draft. It does not preserve every original layout, reliably structure every employer/date, or OCR scanned PDFs. Review all fields.
- Export templates are basic ATS-friendly layouts; inspect page breaks and output before use.
- Autofill has no site-specific adapters. It handles text-like inputs, textareas, native selects, radio groups, ARIA comboboxes (including react-select, portal menus, virtualised lists it scrolls for at most 40 steps, and keyboard-only lists), Workday-style dropdown buttons, and résumé file inputs (with a manual fallback when a site rejects the file). Checkboxes are not ticked. Closed shadow roots and cross-origin frames without site access are not reachable.
- Dropdowns: exact match first, then a known equivalent only when the meaning is the same (e.g. "US" ↔ "United States"). Partial matches are accepted only at word boundaries ("Austin, TX" for "Austin"), never inside another name ("Niger" will not pick "Nigeria"). Duplicate labels with different stored values, ambiguous or unverifiable choices are left unchanged and reported for you to pick.
- Multi-page forms: **Continue to the next page** is off by default. When on, the extension presses one Next/Continue-style control only after the current page's filled values are verified, then rescans (max 10 pages). It refuses when there is no single clear Next control, and never presses Submit, Apply, Send, Finish or anything like "Continue to submit". Links styled as Next buttons are not pressed.
- Opening the application (v0.9.1): **Open the application automatically** is on by default (it needs "Spot application forms automatically"). On a page that reads like one job posting and has no form yet, the extension presses the posting's single Apply-style control ("Apply", "Apply now", "Apply for this job", "Easy Apply", "Start application"…) once per posting, then scans the form when it appears. A link to another page is followed in the same tab. It never presses one-click / quick / instant apply, "Apply with LinkedIn/Indeed/…" or "apply with my saved profile" buttons, any submit button of a form with fields, or anything when the form is already open or the Apply links lead to different pages. Filling still waits for you to press Fill, and you submit yourself. The site must already be allowed (press Scan once on a new site to allow it).
- **Application journey (v0.12).** The side panel opens on the application itself: a job card (title, company, fit against your résumé, which résumé goes in, which country's answers are used), one status card with one next action, a step counter and a question grid that fills in live (one cell per question: filled from your profile, saved answer, suggested · check, needs you, required, résumé attached). After filling, a review queue walks you through what still needs you ("Go to field", Skip, Stop here) with a chip on the page pointing at the field. A completion card shows what was filled, what was saved, today's count, the résumé used (with a download) and "I sent it myself" for applications you submit outside the panel. Resume, Tailor, ATS and the answer library live under **Home**.
  - *Job skills*: the skills a posting names are read locally from a vocabulary of about 1,070 skills and aliases (required vs nice-to-have) and cached per posting for 7 days. If you turn on AI, `POST /api/jobs/skills` may add skills, but only ones written in the posting are kept. When your résumé covers less than 60% of them, the panel offers to tailor a copy; it never adds skills for you. **Show job keywords on the page** marks matched and missing skills inside the posting (CSS Custom Highlight API; the page is not changed).
  - *Badges*: each field the extension touched gets a small badge saying where its value came from. AI suggestions and anything under 90% confidence are marked "please check".
  - *Country answer sets*: answers can be kept per country (India: +91, notice period, current/expected CTC in LPA; also US, GB, DE, SG, AE, CA, AU). The job's country is read from its location, and a country answer beats a generic one. Sets start empty; nothing is invented.
  - *Learning from what you type*: when you leave a page (Next, your own Submit, or another job), answers you typed yourself into fields the extension left empty become saved answers. The panel says so ("Saved 2 answers you typed") with **Undo** and **Undo and don't learn on this site**. Never learned: sensitive, legal, EEO or consent questions, passwords, codes, ID numbers (PAN, UAN, Aadhaar…), any current pay ("CTC", "Total CTC", "Last drawn"; only expected/desired pay is kept), and anything on sites where learning is off.
  - *Remote rules*: which sites count as an ATS, portal selectors, sensitive wordings and question synonyms are data (`apps/extension/src/rules/default-rules.json`). With an API connection saved, the extension refreshes them from `GET /api/rules` at most every 6 hours (ETag). Remote rules are strictly validated, can only add sensitive questions (never remove them), and a bad bundle is ignored.
  - *India*: job details are read from Naukri, foundit and Instahyre pages (title, company, locations, salary as shown) and from schema.org JobPosting data; Keka and Darwinbox are recognised as ATSs and their wordings ("ECTC", "Notice period (days)", "Total experience (months)") are understood. PAN, UAN, EPF, ESIC and IFSC fields are never filled.
  - *Date pickers*: a saved free-text answer ("30 days") is never typed into a field that wants a date; you are asked instead.
- **Autopilot (v0.11).** Side panel → Autofill → Autopilot settings. Three modes:
  - *Off*: nothing automatic; you press Scan and Fill.
  - *Assist* (default): when a job posting or application form is detected, the panel switches to Autofill and a background run opens the application (Apply / "Apply Manually"), reads each page, fills it from your profile and saved answers, adds work/education entries, attaches your selected résumé, verifies every value and presses Next/Save and Continue — then stops for you to press Submit.
  - *Autopilot*: everything in Assist, and it **presses Submit in your name** when the submit gate passes, waits for the site's confirmation and logs the application. Turning it on asks for explicit confirmation.

  The run lives in the background service worker, so it continues with the panel closed and survives worker restarts. It **pauses (and notifies you)** instead of guessing, and resumes by itself once the page moves on: sign-in, account creation and email/SMS codes (it never types passwords or codes and never creates accounts); visible CAPTCHAs or bot checks (it never solves them; invisible badges are fine); a required question with no answer you approved; eligibility, legal, sponsorship, age or salary-history questions without a saved answer (never guessed); declarations ("I certify…", privacy and demographic-data consent) unless you turned on that standing consent; site validation errors that a refill doesn't fix; résumé upload failures; duplicates (already applied); the daily cap and the minimum gap between submissions; more pages than the step limit. Voluntary EEO questions use your saved answer, else "decline to answer". Marketing/job-alert boxes stay unticked unless you allow them. LinkedIn is blocked by default (its terms forbid automated applying). Submit is pressed only through a one-time token armed by the gate for that page, and the page engine re-checks independently (one enabled submit control, no captcha, no empty required field, no validation errors) before pressing.

  Tested by `pnpm --filter @rezume/extension exec node e2e/run.mjs autopilot`: synthetic Workday-style (chooser → My Information → My Experience → Application Questions → Voluntary Disclosures → Self Identify → Review → confirmation), Greenhouse (iframe-embedded, captcha variants), Lever, Ashby, iCIMS (iframe) flows and every pause reason; each run checks exactly what the site would receive.
- Learning from corrections: after a fill, **Check my changes** lists fields you changed or cleared; you can mark an answer wrong or save your version for next time. Matching future questions uses a local synonym/intent list and word overlap, not AI, so very differently worded questions may still need your answer. Sensitive questions (IDs, passports, payment/bank, one-time codes, demographics, consent) are never saved.
- Undo reverts only fields that still hold what the extension filled; values you changed afterwards are kept.
- The duplicate-label check covers options rendered on screen; in a virtualised list, rows collected by scrolling are merged by label.
- Always review the form before submitting: the extension never submits.
- There is no cloud backup or multi-device sync. **Start fresh** replaces the saved profile with a blank one and removes the saved tailored copy from local storage.
- `pnpm e2e` runs the autofill engine against 48 original practice forms in headless Chrome (`apps/extension/e2e/`); real employer sites may still differ.

## Verification checklist

- [ ] Extension uses Manifest V3 and requests only necessary permissions.
- [ ] API key is absent from built extension files and source control.
- [ ] Resume parser preserves source and flags uncertain fields.
- [ ] Tailoring output is schema-validated and tied to source facts.
- [ ] Unsupported claims are blocked or explicitly flagged.
- [ ] ATS scores show evidence and confidence; low-quality extraction suppresses the headline score.
- [ ] Autofill skips sensitive/ambiguous fields by default.
- [ ] Autofill can be undone and never submits the application.
- [ ] Job-page prompt injection cannot override system rules or cause data exfiltration.
- [ ] Logs do not contain resume/job content or personal field values.
- [ ] User can delete local and server-side data.
- [ ] Privacy disclosures match real provider, storage, and retention behavior.
- [ ] Store listing accurately describes permissions and AI processing.

## Decisions deferred beyond the personal MVP

1. Which real AI provider/model and data terms should be selected after the mock flow is reviewed?
2. Should remote API hosting, accounts, or cross-device sync be added later?
3. Which application sites deserve dedicated autofill adapters after testing on controlled forms?
4. Is Chrome Web Store distribution desired after a privacy/security and permissions review?

## References

- [Chrome Extension service worker basics](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/basics)
- [Chrome Web Store publishing](https://developer.chrome.com/docs/webstore/publish)
- [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
- [Rezifi privacy policy](https://rezifi.com/privacy) — used only as a public reference for observable product and AI-data disclosures. Its private algorithms and exact model providers are not disclosed.
