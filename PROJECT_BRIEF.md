# RezumeJobFiller — project brief

## Goal
Build a personal-use Chrome extension for job seekers, with a path to support more users later. Rezifi is a feature reference only; do not copy its branding, design, or code.

## Product scope
1. Tailor a resume to a specific job description.
2. Build and manage a resume.
3. Check a resume for ATS readability and job-description alignment.
4. Autofill job application forms, with the user reviewing populated fields before submitting.

## Constraints
- No existing code, design, hosting, or AI provider has been selected.
- Keep AI/provider choices configurable.
- Never hardcode or commit API keys or private resume data.
- Autofill must remain user-controlled; do not submit applications automatically.

## Proposed phases
1. **Decisions and product definition:** choose browser scope, data handling, AI setup, initial supported application sites, and MVP boundaries. Produce a short requirements/design spec.
2. **Extension foundation:** build a Manifest V3 Chrome extension, local profile/resume storage, options page, and secure provider configuration. Start local-first; do not require hosting for personal use.
3. **Resume workspace:** create/import a structured resume, edit sections, and export a clean ATS-friendly document. Keep source content separate from tailored versions.
4. **Tailoring and ATS checks:** enter/paste a job description, generate editable suggestions against the selected resume, explain match/gap findings, and let the user approve changes. Add transparent heuristic checks and optional provider-backed analysis.
5. **Reviewed autofill:** detect common application fields, map only known profile values, show a review/edit confirmation panel, then fill the form on explicit user action. Never click submit.
6. **Hardening and expansion:** test on selected sites, refine field mappings, add data export/delete controls, and consider sync/accounts/hosting only if multi-user support is needed.

## Sensible personal-MVP defaults (provisional)
- Chrome Manifest V3; local-only extension storage for profile and resume data.
- User supplies an API key in extension settings if AI features are enabled; keep secrets out of source control and avoid sending data until the user invokes an AI action.
- Provider adapter interface so providers can be swapped; choose the first provider after comparing privacy, cost, and output quality.
- Support pasted job descriptions first; defer automatic job-page scraping until permissions and site scope are chosen.
- ATS checks are clearly labeled as estimates, with actionable formatting and keyword feedback rather than a promise of passing.
- Autofill starts with common labels and user-reviewed mappings; fill only after confirmation and never submit.
- Export an ATS-friendly DOCX/PDF; decide exact formats before implementation.
- No account, backend, or hosting in the first personal-use release.

## Open decisions
1. Which AI provider(s) should the first version support, and should the key be user-provided or should AI wait until a hosted service exists?
2. Should resume/profile data stay only on this device, or should cross-device sync be an MVP requirement?
3. Which application sites should autofill target first (for example, Greenhouse and Lever, or a broader best-effort approach)?
4. Which resume import/export formats are required (DOCX, PDF, plain text)?
5. Should the first release be a private unpacked extension, or should it be prepared for Chrome Web Store distribution?

## Rezifi reference research (feature reference only)

### Public app / stack report supplied in this conversation
- The inspected sign-in page reportedly offers Google, GitHub, LinkedIn, and email authentication.
- Reported technical clues: client-rendered SPA with a `#root` mount, hashed split JavaScript/CSS, a Redux-named chunk, and a separate `api.rezifi.com` origin. Cloudflare Insights/RUM and self-hosted Geist fonts were observed.
- Framework, backend language/framework, database, deployment platform behind Cloudflare, and identity-provider internals remain unknown. These are clues, not grounds to select an identical stack.

### Live interface observation
- Chrome was already open to a signed-in Rezifi session when the supplied URL was accessed. No sign-in was performed and no dashboard records were opened or modified.
- The visible navigation exposes Jobs, Tailor, and Auto apply. The jobs view presents search/filter controls, saved jobs, applications, fit/skill feedback, and actions to tailor or auto-apply to a job. The browser extension side panel presents job-page detection and paste/read-page controls.
- This is a UI observation only; it does not independently verify how tailoring, matching, or autofill works internally. Avoid using account-specific content as project input.

### Design implications for RezumeJobFiller
- Consider a compact extension side panel that can recognize an application/job page and offer an explicit “read page” or paste option.
- Keep job-context capture, resume tailoring, and form filling as separate user-triggered actions.
- Represent match feedback as explainable matched/missing skills with confidence/coverage caveats; never claim an ATS pass guarantee.
- The reference's “auto apply” label should not change our stated requirement: RezumeJobFiller only fills after review and never submits.
- Do not reuse Rezifi's branding, visual design, copy, or code. Rebuild the needed workflows with original UX and implementation.
