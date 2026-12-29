"""Builds docs/diagrams/state-machine.svg/.png - Application.status as the code drives and enforces it."""

from svgkit import API, DATA, EXT, EXTERNAL, HEALTH, SITE, USER, WRITE, Canvas, outdir_from_argv

c = Canvas(2500, 1260)
c.text(40, 55, "Application.status: draft | filled | approved | submitted | unverified | failed | withdrawn", 30, "bold")
c.text(40, 92, "Solid = what the extension does. Dashed = PATCH /v1/applications/{id} only (no UI yet). The backend answers "
       "409 to every transition not drawn or listed below.", 17, fill="#475569")


def state(x, y, name, lines, pal, dash=None):
    c.box(x, y, 320, 130, name, lines, pal, title_size=22, dash=dash, name=name)


state(240, 760, "draft", ["default of POST /v1/applications", "retry starts here (no approval)"], EXTERNAL, "8 6")
state(700, 760, "filled", ["values on the page, not sent", "set when a submit is refused"], EXT)
state(700, 380, "approved", ["you clicked Approve:", "approved_at recorded"], USER)
state(1450, 200, "submitted", ["clicked once and the page", "showed its confirmation"], WRITE)
state(1450, 560, "unverified", ["clicked once, no confirmation", "within 10 s: check the site"], SITE)
state(2050, 760, "failed", ["PATCH only (no UI yet)", "retry: PATCH draft"], EXTERNAL, "8 6")
state(2050, 940, "withdrawn", ["PATCH only; final"], EXTERNAL, "8 6")

# start
c.raw('<circle cx="300" cy="445" r="22" fill="#111827"/>')
c.text(300, 410, "start", 15, "bold", "#111827", "middle")

c.line(322, 445, 696, 445, "user", width=3)
c.label(340, 432, "Approve click: POST status=approved", "user", 14)
c.line(300, 467, 300, 756, "flow", dash=True)
c.label(312, 620, "POST without status", "flow", 14)
c.line(560, 825, 696, 825, "flow", dash=True)
c.label(572, 812, "PATCH", "flow", 14)

c.path("M1020,415 L1250,415 L1250,265 L1446,265", "ok", width=3)
c.label(1040, 400, "SubmitGuard click + confirmation", "ok", 14)
c.label(1262, 330, "PATCH submitted", "ok", 14)
c.path("M1020,480 L1250,480 L1250,625 L1446,625", "user", width=3)
c.label(1262, 572, "clicked, no confirmation", "user", 14)
c.label(1262, 600, "PATCH unverified", "user", 14)

c.line(800, 510, 800, 756, "fail", width=3)
for i, s in enumerate(["submit refused before the click:", "token void / expired / used, CAPTCHA,", "form or values changed, button disabled",
                       "-> PATCH filled (approval cleared)"]):
    c.label(785, 590 + i * 24, s, "fail", 14, anchor="end")
c.path("M1020,800 L1035,800 L1035,700 L940,700 L940,514", "user", width=3)
for i, s in enumerate(["Approve again: the panel POSTs again; the", "row is still open, so the backend updates",
                       "the SAME row (no 409): new approved_at,", "new form fingerprint, status approved"]):
    c.label(1045, 800 + i * 24, s, "user", 14)

c.line(1610, 556, 1610, 334, "flow", dash=True)
c.label(1625, 450, "you check the site, PATCH submitted", "flow", 14)

c.path("M1020,447 L1120,447 L1120,720 L1900,720 L1900,800 L2046,800", "fail", dash=True)
c.label(1300, 708, "PATCH failed", "fail", 14)
c.path("M1770,650 L1860,650 L1860,850 L2046,850", "fail", dash=True)
c.label(1780, 638, "PATCH failed", "fail", 14)
c.path("M2046,875 L1950,875 L1950,930 L400,930 L400,894", "flow", dash=True)
c.label(1200, 918, "retry: PATCH draft (approved_at cleared, so it needs your Approve again)", "flow", 14, anchor="middle")

c.path("M2000,745 L2000,1005 L2046,1005", "flow", dash=True)
c.label(2000, 735, "any state -> PATCH withdrawn", "flow", 14, anchor="middle")

c.box(40, 990, 1340, 230, "What the backend enforces (backend/applyforge/services/applications.py)", [
    "PATCH follows ALLOWED_TRANSITIONS (the arrows, plus draft->approved and filled->draft); else 409 {detail, from, to, allowed}",
    "status 'submitted' needs approved_at -> 422; entering 'approved' records approved_at, draft/filled clear it",
    "POST for a job whose row is still open (draft, filled, approved, failed, withdrawn) updates that row: no 409",
    "POST for a submitted/unverified row -> 409 duplicate; override_duplicate=true re-opens it (attempt + 1)",
    "fields a POST omits (company, title, platform, form_fingerprint) keep their stored values",
    "audit_log: application.create / application.update / application.status / application.override_duplicate",
], API, line_size=15)
c.box(1420, 1090, 560, 130, "Offline (backend down)", [
    "ApplicationTracker keeps a local copy with id 'local-...'",
    "and pending_sync: true; an open one is re-used",
], DATA, line_size=15)
c.box(2020, 1100, 440, 120, "Final states", ["withdrawn; submitted (-> withdrawn)", "(unverified waits for you)"], HEALTH, line_size=15)
c.save(outdir_from_argv(), "state-machine", 2800)
