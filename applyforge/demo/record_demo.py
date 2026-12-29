"""Record the ApplyForge demo: the real extension build + the real backend against the synthetic replica forms.

    python3 demo/record_demo.py            # writes demo/frames/*.png, demo/applyforge-demo.gif (+ .mp4 if ffmpeg)

What runs (the same route as e2e/test_extension_real_path.py):
  extension/dist-e2e loaded unpacked in Chrome for Testing -> side panel page opened as a 420x900 tab pinned to the
  form's tab (?tabId=N) -> background service worker -> FastAPI backend (SQLite temp DB, LLM_PROVIDER=stub).
Every click in the side panel is a real UI click. The person's own steps (answering a choice the profile does not
hold, ticking the consent box) are done on the person's behalf by this script and are labelled as such in captions.

Synthetic data only: the candidate is backend/seed/candidate_profile.example.json (Asha Verma, made up); the forms
are local replicas served from 127.0.0.1; form pages may not reach any other host. Nothing is sent to any employer.
"""
from __future__ import annotations

import base64
import functools
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "e2e"))

from playwright.sync_api import sync_playwright  # noqa: E402

from conftest import CHROME, FORMS, SYNTHETIC_PDF, _QuietHandler  # noqa: E402
from test_extension_real_path import (  # noqa: E402
    BACKEND, DIST_E2E, EMAIL, PASSWORD, SEED_PROFILE, _api, _free_port, extension_id_for, ok,
)

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # pragma: no cover
    sys.exit("Pillow is needed: python3 -m pip install pillow")

FRAMES = HERE / "frames"
PANEL_SIZE = {"width": 420, "height": 900}
FORM_SIZE = {"width": 1120, "height": 900}
FRAME_W, CAPTION_H, LABEL_H, PAD = 1600, 78, 30, 20
LOCAL_ONLY = re.compile(r"^(?!http://127\.0\.0\.1:|data:|blob:|about:|chrome-extension:).*")


# ------------------------------------------------------------------ servers
@contextmanager
def static_server():
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_QuietHandler, directory=str(FORMS)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()


@contextmanager
def backend_server(tmp: Path):
    port = _free_port()
    env = {**os.environ, "APP_ENV": "test", "DATABASE_URL": f"sqlite+aiosqlite:///{tmp}/demo.db", "REDIS_URL": "",
           "AUTO_CREATE_TABLES": "true", "LLM_PROVIDER": "stub", "JWT_SECRET": "demo-secret-not-for-production-0123456789",
           "CORS_EXTENSION_IDS": extension_id_for(DIST_E2E), "RATE_LIMIT_PER_MIN": "1000", "LOG_LEVEL": "WARNING"}
    log = open(tmp / "uvicorn.log", "w")
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "applyforge.main:get_app", "--factory", "--host", "127.0.0.1",
                             "--port", str(port)], cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{port}"
    try:
        deadline = time.time() + 30
        while True:
            try:
                if _api(base, "GET", "/readyz")[0] == 200:
                    break
            except OSError:
                pass
            if proc.poll() is not None or time.time() > deadline:
                log.flush()
                raise RuntimeError("backend did not start:\n" + (tmp / "uvicorn.log").read_text()[-3000:])
            time.sleep(0.2)
        assert _api(base, "POST", "/v1/auth/register", {"email": EMAIL, "password": PASSWORD})[0] == 201
        status, tok = _api(base, "POST", "/v1/auth/token", {"email": EMAIL, "password": PASSWORD})
        assert status == 200
        profile = json.loads(SEED_PROFILE.read_text())
        assert _api(base, "PUT", "/v1/profile", profile, tok["access_token"])[0] == 200
        yield {"url": base, "token": tok["access_token"], "profile": profile}
    finally:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()


# ------------------------------------------------------------------ frame composition
def _font(size: int, bold: bool = False):
    for name in (("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"),):
        for d in ("/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/dejavu", "/usr/share/fonts"):
            p = Path(d) / name
            if p.exists():
                return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


F_STEP, F_CAP, F_LBL = _font(15, True), _font(22, True), _font(14, True)


class Recorder:
    def __init__(self):
        FRAMES.mkdir(parents=True, exist_ok=True)
        for old in FRAMES.glob("*.png"):
            old.unlink()
        self.n = 0
        self.index: list[dict] = []

    def shot(self, slug: str, flow: str, caption: str, form, panel, form_label: str = "Job site (synthetic replica)"):
        self.n += 1
        name = f"{self.n:02d}-{slug}.png"
        tmp = Path(tempfile.mkdtemp())
        form.screenshot(path=str(tmp / "f.png"))
        panel.screenshot(path=str(tmp / "p.png"))
        f_img, p_img = Image.open(tmp / "f.png").convert("RGB"), Image.open(tmp / "p.png").convert("RGB")
        h = CAPTION_H + PAD + LABEL_H + max(f_img.height, p_img.height) + PAD
        img = Image.new("RGB", (FRAME_W, h), (241, 243, 246))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, FRAME_W, CAPTION_H], fill=(17, 24, 39))
        d.rectangle([0, CAPTION_H - 4, FRAME_W, CAPTION_H], fill=(234, 88, 12))
        d.text((PAD, 12), f"STEP {self.n}  ·  {flow.upper()}", font=F_STEP, fill=(253, 186, 116))
        d.text((PAD, 36), caption, font=F_CAP, fill=(255, 255, 255))
        y = CAPTION_H + PAD
        fx, px = PAD, PAD + f_img.width + PAD
        d.text((fx, y + 6), form_label, font=F_LBL, fill=(55, 65, 81))
        d.text((px, y + 6), "ApplyForge side panel", font=F_LBL, fill=(194, 65, 12))
        y += LABEL_H
        for x, im in ((fx, f_img), (px, p_img)):
            d.rectangle([x - 1, y - 1, x + im.width, y + im.height], outline=(203, 213, 225))
            img.paste(im, (x, y))
        img.save(FRAMES / name, optimize=True)
        shutil.rmtree(tmp, ignore_errors=True)
        self.index.append({"file": f"frames/{name}", "flow": flow, "caption": caption})
        print(f"  frame {name}: {caption}")


def inject_index(rec: Recorder):
    """index.html stays one self-contained file: the frame list is written inline between its markers."""
    page = HERE / "index.html"
    html = page.read_text()
    data = json.dumps(rec.index, ensure_ascii=False).replace("</", "<\\/")
    html = re.sub(r"/\*FRAMES\*/.*?/\*END\*/", lambda _: f"/*FRAMES*/{data}/*END*/", html, flags=re.S)
    page.write_text(html)


def make_gif_and_mp4(rec: Recorder):
    files = [FRAMES / Path(e["file"]).name for e in rec.index]
    w = 1200
    frames = []
    for f in files:
        im = Image.open(f).convert("RGB")
        im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
        frames.append(im.quantize(colors=128, method=Image.MEDIANCUT, dither=Image.NONE))
    gif = HERE / "applyforge-demo.gif"
    frames[0].save(gif, save_all=True, append_images=frames[1:], duration=1500, loop=0, optimize=True)
    print(f"  gif {gif.stat().st_size / 1e6:.1f} MB")
    if shutil.which("ffmpeg"):
        lst = HERE / ".frames.txt"
        lines = []
        for f in files:
            lines += [f"file '{f.as_posix()}'", "duration 2.5"]
        lines.append(f"file '{files[-1].as_posix()}'")
        lst.write_text("\n".join(lines) + "\n")
        mp4 = HERE / "applyforge-demo.mp4"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst),
                        "-vf", "scale=1600:-2:flags=lanczos,format=yuv420p,fps=10", "-c:v", "libx264", "-crf", "24",
                        "-movflags", "+faststart", str(mp4)], check=True)
        lst.unlink()
        print(f"  mp4 {mp4.stat().st_size / 1e6:.1f} MB")


# ------------------------------------------------------------------ browser helpers
def open_form(ctx, url):
    form = ctx.new_page()
    form.set_viewport_size(FORM_SIZE)
    form.route(LOCAL_ONLY, lambda r: r.abort())
    form.goto(url)
    form.wait_for_load_state("load")
    return form


def open_panel(ctx, sw, ext_id, form, backend, errors):
    tabs = sw.evaluate("async () => (await chrome.tabs.query({})).map(t => ({id: t.id, url: t.url}))")
    tab_id = next(t["id"] for t in tabs if t["url"] == form.url)
    panel = ctx.new_page()
    panel.set_viewport_size(PANEL_SIZE)
    panel.on("pageerror", lambda e: errors.append(str(e)))
    panel.goto(f"chrome-extension://{ext_id}/sidepanel.html?tabId={tab_id}")
    panel.wait_for_selector("text=ApplyForge")
    panel.wait_for_function("async () => (await chrome.storage.session.get('af.e2e.tabId'))['af.e2e.tabId'] > 0")
    ok(panel, {"type": "settings.set", "settings": {"backendUrl": backend["url"]}})
    ok(panel, {"type": "auth.login", "email": EMAIL, "password": PASSWORD})
    ok(panel, {"type": "resume.set", "file": {"name": "resume.pdf", "type": "application/pdf",
                                               "base64": base64.b64encode(SYNTHETIC_PDF).decode()}})
    panel.reload()   # header shows "Backend online" from the saved settings
    panel.wait_for_selector("[data-testid=health].on")
    return panel, tab_id


def idle(panel, timeout=20000):
    panel.wait_for_function("() => !document.querySelector('p.busy')", timeout=timeout)
    panel.wait_for_timeout(150)


def click(panel, selector):
    panel.click(selector)
    panel.wait_for_timeout(100)
    idle(panel)


def show(page, selector, block="center"):
    page.locator(selector).first.evaluate("(e, b) => e.scrollIntoView({block: b})", block)
    page.wait_for_timeout(120)


def top(page):
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(80)


def nav(panel, label):
    panel.click(f"nav >> text={label}")
    idle(panel)


# ------------------------------------------------------------------ the walkthrough
def greenhouse(ctx, sw, ext_id, base, backend, rec, errors):
    flow = "Greenhouse (single page)"
    form = open_form(ctx, f"{base}/greenhouse/apply.html")
    panel, _ = open_panel(ctx, sw, ext_id, form, backend, errors)
    rec.shot("gh-start", flow, "A synthetic Greenhouse-style posting is open; the side panel is signed in to the backend", form, panel)

    click(panel, "text=Read this page")
    panel.wait_for_selector("[data-testid=match]")
    rec.shot("gh-job", flow, "Job screen: platform, job and company detected on the page, match score from the backend", form, panel)

    click(panel, "text=Map the form")
    panel.wait_for_selector("[data-testid=fill-summary]")
    panel.wait_for_selector(".badge-llm", timeout=15000)
    idle(panel)
    rec.shot("gh-fill-top", flow, "Fill screen: each value shows its source badge (Profile / Rule / AI) and a confidence", form, panel)

    heard = "[data-testid=row-job_application_answers_attributes_2_answer_selected_options_attributes_0_question_option_id]"
    why = "[data-testid=row-job_application_answers_attributes_5_text_value]"
    show(panel, why, "start")
    rec.shot("gh-fill-ai", flow, "The free-text answer is an AI draft from the profile: yellow, it must be read before approval", form, panel)
    show(panel, "[data-testid=row-job_application_gender]", "start")
    rec.shot("gh-fill-eeo", flow, "EEO questions stay empty and yellow: ApplyForge never guesses gender, race or veteran status", form, panel)
    if panel.locator(heard).count():
        show(panel, heard, "center")
        rec.shot("gh-fill-missing", flow, "Red row: a required choice the profile cannot answer; the person must pick it", form, panel)
        if panel.locator(heard).get_attribute("data-status") == "missing":
            row = panel.locator(heard)
            row.locator("text=Edit").click()
            row.locator("select").select_option("LinkedIn")
            row.locator("text=Save").click()
            idle(panel)
            show(panel, heard, "center")
            rec.shot("gh-fill-answered", flow, "The person answers it in the panel: the row turns green with source 'You'", form, panel)

    top(panel)
    click(panel, "text=Fill the page")
    panel.wait_for_selector("text=/Filled \\d+ field/")
    form.bring_to_front()
    show(form, "#first_name", "start")
    rec.shot("gh-filled", flow, "Fill the page: the content script wrote the approved values into the form", form, panel)
    show(form, "#job_application_gender", "center")
    rec.shot("gh-filled-eeo", flow, "Further down: free text filled, sponsorship answered from the profile, EEO left for the person", form, panel)

    panel.bring_to_front()
    show(panel, "text=Review & approve", "center")
    click(panel, "text=Review & approve")
    panel.wait_for_function("() => !document.querySelector('button.approve').disabled", timeout=15000)
    rec.shot("gh-review", flow, "Review & approve: every value listed; nothing is submitted until the person clicks Approve", form, panel)
    show(panel, "button.approve", "center")
    rec.shot("gh-approve", flow, "No blockers (no CAPTCHA, no validation errors, no duplicate): Approve is enabled", form, panel)

    panel.click("button.approve")
    panel.wait_for_selector("[data-testid=submit-result]", timeout=20000)
    form.wait_for_selector("#af-confirmation")
    show(panel, "[data-testid=submit-result]", "center")
    top(form)
    rec.shot("gh-confirmed", flow, "After the person's approval: one click with a one-time token, confirmation page verified", form, panel)

    nav(panel, "Tracker")
    panel.wait_for_selector("[data-testid=application-row]")
    rec.shot("gh-tracker", "Tracker", "Tracker: the application is recorded as submitted, with the approval date", form, panel)
    return form, panel


def workday(ctx, sw, ext_id, base, backend, rec, errors):
    flow = "Workday (multi-step)"
    form = open_form(ctx, f"{base}/workday/apply.html")
    panel, _ = open_panel(ctx, sw, ext_id, form, backend, errors)

    def store():
        return form.evaluate("() => window.__wdStore")

    def pick(aid, label):
        form.click(f'[data-automation-id="{aid}"]')
        form.click(f'[role=listbox] [role=option][data-automation-label="{label}"]')

    def fill_step():
        top(panel)
        click(panel, "text=Fill the page")
        panel.wait_for_selector("text=/Filled \\d+ field/")

    def next_step():
        top(panel)
        click(panel, "text=Next step")
        panel.wait_for_selector("[data-testid=fill-summary], p.muted")

    click(panel, "text=Read this page")
    panel.wait_for_selector("[data-testid=job-card]")
    rec.shot("wd-job", flow, "Workday-style wizard (5 steps): job detected, match score from the backend", form, panel)

    click(panel, "text=Map the form")
    panel.wait_for_selector("[data-testid=fill-summary]")
    rec.shot("wd-s1-map", flow, "Step 1 My Information: mapped from the profile; Phone Device Type is not in the profile", form, panel)
    fill_step()
    if not store().get("phoneDeviceType"):
        pick("phone-device-type", "Mobile")
    form.check('[data-automation-id="previousWorker-no"]')
    rec.shot("wd-s1-filled", flow, "Step 1 filled; the two red rows (device type, previous worker) are picked on the page by the person", form, panel)

    next_step()
    fill_step()
    show(form, '[data-automation-id="formField-resume"]', "center")
    rec.shot("wd-s2-filled", flow, "Next -> Step 2 My Experience: company, title, school and the saved resume attached", form, panel)

    next_step()
    fill_step()
    if not store().get("noticePeriod"):
        pick("noticePeriodDropdown", "30 days")
    rec.shot("wd-s3-filled", flow, "Step 3 Questions: work authorization and sponsorship come only from the profile's explicit answers", form, panel)

    next_step()
    fill_step()
    show(form, '[data-automation-id="agreementCheckbox"]', "center")
    rec.shot("wd-s4-eeo", flow, "Step 4 Voluntary Disclosures: EEO left blank and the consent box left unticked for the person", form, panel)
    form.check('[data-automation-id="agreementCheckbox"]')

    next_step()
    top(form)
    nav(panel, "Review")
    click(panel, "text=Re-check the page")
    panel.wait_for_function("() => !document.querySelector('button.approve').disabled", timeout=15000)
    rec.shot("wd-review", flow, "Step 5 Review: Next never submits; the person reviews and the Approve button is enabled", form, panel)

    panel.click("button.approve")
    panel.wait_for_selector("[data-testid=submit-result]", timeout=20000)
    idle(panel)
    top(form)
    rec.shot("wd-confirmed", flow, "Approved by the person: submitted once and the confirmation was verified", form, panel)

    nav(panel, "Tracker")
    panel.wait_for_function("() => document.querySelectorAll('[data-testid=application-row]').length >= 2")
    rec.shot("wd-tracker", "Tracker", "Tracker: both applications (Greenhouse and Workday) listed as submitted", form, panel)


def captcha(ctx, sw, ext_id, base, backend, rec, errors):
    flow = "CAPTCHA variant"
    form = open_form(ctx, f"{base}/lever/apply.html?captcha=1")
    panel, tab_id = open_panel(ctx, sw, ext_id, form, backend, errors)
    click(panel, "text=Read this page")
    panel.wait_for_selector("[data-testid=job-card]")
    click(panel, "text=Map the form")
    panel.wait_for_selector("[data-testid=fill-summary]")
    top(panel)
    click(panel, "text=Fill the page")
    panel.wait_for_selector("text=/Filled \\d+ field/")
    nav(panel, "Review")
    click(panel, "text=Re-check the page")
    panel.wait_for_selector("text=A CAPTCHA is on the page")
    # even a direct request to the background (what a bypassed UI would send) is refused
    job = ok(panel, {"type": "detect"})["detect"]["job"]
    r = ok(panel, {"type": "approveAndSubmit", "overrideDuplicate": False,
                   "job": {"url": job["url"], "title": job["title"], "company": job["company"], "platform": "lever"}})
    assert r["submitted"] is False, r
    assert form.evaluate("() => window.__afSubmitCount || 0") == 0
    click(panel, "text=Re-check the page")
    show(form, ".g-recaptcha", "center")
    show(panel, "button.approve", "end")
    rec.shot("captcha-refused", flow, "CAPTCHA on the page: Approve stays disabled, a direct request is refused too; 0 submissions",
             form, panel)
    print("  captcha refusal:", r)


def main():
    if not (DIST_E2E / "manifest.json").exists():
        sys.exit(f"missing {DIST_E2E}: run `npm run build:e2e` in extension/")
    rec = Recorder()
    errors: list[str] = []
    tmp = Path(tempfile.mkdtemp(prefix="applyforge-demo-"))
    with static_server() as base, backend_server(tmp) as backend, sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(
            str(tmp / "profile"), executable_path=CHROME, headless=False,
            args=["--headless=new", "--no-sandbox", f"--disable-extensions-except={DIST_E2E}", f"--load-extension={DIST_E2E}"])
        try:
            sw = (ctx.service_workers or [ctx.wait_for_event("serviceworker", timeout=15000)])[0]
            ext_id = sw.url.split("/")[2]
            print("recording Greenhouse")
            greenhouse(ctx, sw, ext_id, base, backend, rec, errors)
            print("recording Workday")
            workday(ctx, sw, ext_id, base, backend, rec, errors)
            print("recording CAPTCHA variant")
            captcha(ctx, sw, ext_id, base, backend, rec, errors)
        finally:
            ctx.close()
    shutil.rmtree(tmp, ignore_errors=True)
    (HERE / "frames.json").write_text(json.dumps(rec.index, indent=2) + "\n")
    inject_index(rec)
    make_gif_and_mp4(rec)
    if errors:
        print("side panel page errors:", errors)
    print(f"done: {rec.n} frames")


if __name__ == "__main__":
    main()
