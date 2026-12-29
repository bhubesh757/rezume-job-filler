# ApplyForge browser tests (Python Playwright + pytest)

Runs the extension engine (`extension/dist-test/engine.iife.js`, which defines `window.ApplyForge`, see
`docs/CONTRACTS.md`) against the synthetic forms in `test-forms/`, served from `127.0.0.1` on a free port.
All other network requests are aborted by the test context.

**The forms are synthetic replicas of public page structures with fictional companies. A green run proves the
engine behaves correctly on these replicas only; it does not prove that the live sites work, and the tests
never touch a real site.**

## Run

```bash
cd /home/user/applyforge
(cd extension && npm run build:test && npm run build && npm run build:e2e)   # engine.iife.js + dist/ + dist-e2e/
python3 -m pytest e2e -q
```

Chrome: `/opt/cft/chrome-linux64/chrome` (override with `APPLYFORGE_CHROME`), launched with `--no-sandbox`.
If `engine.iife.js` is missing, engine tests are skipped with that reason; if `extension/dist/manifest.json`
is missing, the extension-load test is skipped. A per-platform pass/fail/skip table prints at the end.

## Files

| File | What it checks |
|---|---|
| `conftest.py` | static server, browser, synthetic profile (Asha Synthetic), synthetic `resume.pdf` in a temp dir, per-platform summary |
| `helpers.py` | `inject` (engine added like a content script after load, also into iframes), `detect/analyze/fill_profile/approve/submit/next_step`, sensitive-field assertion |
| `test_forms_selfcheck.py` | the test bed itself: banner on every page, CAPTCHA variant, mock submit by hand, React tracker negative control |
| `test_contract.py` | `analyze()` descriptor shape and `mapLocal()` mapping shape + needs_review rule, per platform |
| `test_greenhouse.py`, `test_lever.py`, `test_icims.py`, `test_naukri.py`, `test_generic.py`, `test_edge.py` | detect + job info, analyze, fill (DOM **and** the page's own state), selects, radio/checkbox groups, autocomplete, file upload, invalid-email errors, sensitive fields left empty and flagged, honeypot/disabled/read-only/shadow DOM |
| `test_workday.py`, `test_linkedin.py` | multi-step via `nextStep()` (blocked while required answers are missing, never presses Submit), custom listbox dropdowns, consent checkbox left for the person, approved submit |
| `test_submit_guard.py` | for each single-page form: submit refused without/with a bogus token, submit with token succeeds and is verified, token is single-use, token void after a value change, CAPTCHA blocks |
| `test_extension.py` | loads `extension/dist` unpacked (`--headless=new`), service worker starts, side panel page renders |
| `test_extension_real_path.py` | true end to end: `extension/dist-e2e` + the real backend (uvicorn, SQLite temp DB, stub LLM, synthetic user with `backend/seed/candidate_profile.example.json`) + synthetic Greenhouse and Workday forms; side panel → background → injected content script → fill → approve → one confirmed submit; refusals without approval, with the kill switch and for a duplicate. Uses the e2e build's test-only seam (127.0.0.1 host access, `sidepanel.html?tabId=`), absent from `dist/` |

Where a test plays "the person" (answering sensitive questions, ticking consent) it uses ordinary Playwright
input before calling `approve()`, the same order the product requires.
