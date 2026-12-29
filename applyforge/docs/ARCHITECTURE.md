# ApplyForge — Architecture overview

![End to end](diagrams/end-to-end.png)

ApplyForge has three runtime parts and one test bed:

| Part | Folder | Stack | Role |
|---|---|---|---|
| Chrome extension (MV3) | `extension/` | TypeScript, React 19, Zustand, Vite, vitest | Reads pages, fills forms, holds the approval key, the only thing that can click Submit |
| Backend API | `backend/` | Python 3.12, FastAPI, SQLAlchemy 2 (async), Alembic, Redis, LangGraph, pydantic-settings | Profile, resume parsing, job store + match, field mapping, grounded answers, resume tailoring, cover letters, tracker, audit, account deletion |
| Data | `docker-compose.yml` | PostgreSQL 16, Redis 7 | System of record + optional cache |
| Synthetic test forms | `test-forms/`, `e2e/` | static HTML (one React 19 form), Python Playwright | Replicas of public page structures with fictional companies; the only place tests submit |

The safety model in one line: **fill → you review → your Approve click → one guarded submit → verify → track**.
ApplyForge never auto-submits, never solves a CAPTCHA, and never fills a sensitive question with anything but your own
saved answer.

## Documents

| Document | What it covers |
|---|---|
| [HLD.md](HLD.md) | The 16 services, interactions, NFRs, capacity for 1 and 10 000 users, trade-offs |
| [LLD.md](LLD.md) | Every class with file path and signature, status state machine, DB schema, storage keys |
| [API_SPEC.md](API_SPEC.md) | Every endpoint with request/response examples (synthetic data) |
| [SECURITY.md](SECURITY.md) | Threat model and controls |
| [TESTING.md](TESTING.md) | Test pyramid, how to run each suite, what is not tested |
| [CONTRACTS.md](CONTRACTS.md) | Shared field keys, descriptor/mapping shapes, REST summary, test-hook API |
| [../INSTALL.md](../INSTALL.md) | Mac setup, first fill |
| [../DEVELOPER_GUIDE.md](../DEVELOPER_GUIDE.md) | Adding adapters, field keys, LLM providers; coding rules |

## Diagrams

All PNGs are rendered from SVG by Python scripts in [`diagrams/src/`](diagrams/src/) (`python3 docs/diagrams/src/build_all.py`,
needs `cairosvg`).

| Image | Source | Shows |
|---|---|---|
| [end-to-end.png](diagrams/end-to-end.png) | `src/e2e.py` | the whole system on one page |
| [hld-components.png](diagrams/hld-components.png) | `src/hld_components.py` | 16 services in 4 layers, trust boundaries |
| [seq-apply.png](diagrams/seq-apply.png) | `src/seq_apply.py` | one application, message by message |
| [seq-failures.png](diagrams/seq-failures.png) | `src/seq_failures.py` | backend down, LLM timeout, CAPTCHA, duplicate, token void |
| [deployment.png](diagrams/deployment.png) | `src/deployment.py` | local Docker Compose + unpacked extension |
| [state-machine.png](diagrams/state-machine.png) | `src/state_machine.py` | `Application.status` |

## Runtime view

```
side panel (React)  --runtime.sendMessage-->  background service worker  --tabs.sendMessage-->  content script (PageEngine)
                                              |  ApiClient (Bearer JWT, 8 s)                     |  FormAnalyzer, AutofillEngine,
                                              |  ApprovalService (key in storage.session)        |  ValidationEngine, SubmitGuard
                                              v                                                  v
                                   FastAPI  /v1/*  (127.0.0.1:8000)                        career-site DOM
                                     |-- AIFieldMapper -> FieldClassifier -> TemplateStore -> LLMProvider (optional)
                                     |-- AnswerGenerator (LangGraph) -> LLMProvider
                                     |-- Writer (tailoring, cover letter) -> LLMProvider, fact guard
                                     |-- ApplicationTracker, JobService, ResumeParser, CandidateProfileRepository
                                     |-- CacheManager (Redis, optional)      `-- PostgreSQL (SQLAlchemy async, Alembic)
```

## Architecture decision records

Short ADRs; each states the decision, the reason and the consequence. Status: all **accepted** for v0.1.0.

| # | Decision | Reason | Consequence |
|---|---|---|---|
| ADR-001 | Human approval per application, enforced by an HMAC token bound to application id + form fingerprint + values hash, 5-minute expiry, single use | The irreversible step must reflect exactly what the person saw | Any change after approval voids the token; approve again |
| ADR-002 | `SubmitGuard` is the only code allowed to click a submit control; one click, no retry | Prevent double applications and accidental submits from helpers | A test (`extension/tests/safety.test.ts`) fails if another module passes `allowSubmit: true`; unconfirmed submits become `unverified` |
| ADR-003 | Approval key and JWT live in `chrome.storage.session` with `TRUSTED_CONTEXTS`; content scripts ask the background to verify/consume | The content script shares a tab with untrusted page script | Browser restart clears the key and sign-in |
| ADR-004 | `activeTab` + on-demand `chrome.scripting` injection; `https://*/*` is optional | Least privilege; no access to pages the person did not open the panel on | Access ends when the tab navigates to another origin |
| ADR-005 | Mapping order: rules → learned template → LLM; LLM confidence capped at 0.7 | Deterministic, fast, cheap, testable; LLM output always reviewed | Rules need upkeep per platform |
| ADR-006 | Sensitive keys (work authorization, sponsorship, EEO, criminal record, declarations, consent, age) only from `explicit_answers`; checked in backend mapper, background `enforceMappingRules` and `AutofillEngine` | Legal and ethical: never guess | Those fields stay empty until the person answers |
| ADR-007 | Map templates store `platform + field signature → key`, never values; shared across users | Learning without storing PII | A bad template affects everyone until invalidated (`TemplateStore.invalidate_platform`) |
| ADR-008 | LLM behind `LLMProvider.complete_json`; `StubProvider` by default; any failure → `LLMError` → rules result + review | Offline tests, provider choice, graceful degradation | Real-provider behaviour is not covered by CI |
| ADR-009 | LangGraph only for answer drafting, with explicit refuse and guard nodes; the LLM returns JSON and holds no tools | Keep the agent unable to act | `ApplicationAgent` is a composition (BackgroundRouter + PageEngine + SubmitGuard), not an LLM agent |
| ADR-010 | Redis is optional; every cache error is logged and bypassed; `/readyz` depends on the DB only | Laptop-friendly and resilient | Rate limiting falls back to per-instance counters when Redis is down |
| ADR-011 | Duplicate detection by SHA-256 of the canonical job URL, both locally and as a DB unique constraint; override re-opens the same row (`attempt + 1`) | Exact, cheap, one row per job | Same job at two URLs is not detected |
| ADR-012 | HS256 JWT (1 h) with scrypt passwords; user LLM keys Fernet-encrypted; prod refuses to start without `JWT_SECRET`/`FERNET_KEY` | Simple single-user auth with safe defaults | No separate refresh token; see ADR-018 for revocation |
| ADR-013 | One JSON profile document per user (JSONB) | Mirrors the CandidateProfile contract; easy import/export | No SQL over profile fields |
| ADR-014 | Synthetic replica forms for all browser tests; tests never contact a real site (the Playwright context aborts every non-127.0.0.1 request) | Legal, repeatable, no real applications | Passing tests do not prove live sites work |
| ADR-015 | Docker Compose publishes only `127.0.0.1:8000`; the api runs migrations (`alembic upgrade head`) before uvicorn, as a non-root user on a read-only filesystem | Safe local default | For multi-replica deployments migrations must move to a separate job |
| ADR-016 | Auto apply is a side-panel loop over map, fill and Next; it stops on a missing required field, a drafted answer, an error, or your Stop, and never submits | Speed without giving up ADR-001 | Submitting is still one Approve click per application |
| ADR-017 | Learned answers stay in `chrome.storage.local`, keyed by question text; sensitive, ID and bank questions are never kept | Reuse without sending more personal data to the server | They do not follow you to another browser |
| ADR-018 | Sign-out and refresh revoke the token id in the cache until its expiry | No new table for one-hour tokens | Fails open when the cache is down |

The diagrams above predate tailoring, cover letters, auto apply and account deletion.
