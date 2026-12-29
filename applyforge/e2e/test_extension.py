"""Loads the unpacked MV3 build (extension/dist) and checks the service worker and side panel page."""
import json

import pytest

from conftest import CHROME, DIST


def test_extension_service_worker_and_sidepanel(pw, tmp_path):
    manifest_path = DIST / "manifest.json"
    if not manifest_path.exists():
        pytest.skip(f"unpacked extension missing: {manifest_path} (run the extension build)")
    manifest = json.loads(manifest_path.read_text())
    assert manifest.get("manifest_version") == 3
    sw_path = (manifest.get("background") or {}).get("service_worker")
    assert sw_path, "manifest has no background.service_worker"
    panel = (manifest.get("side_panel") or {}).get("default_path")
    assert panel, "manifest has no side_panel.default_path"
    assert "sidePanel" in manifest.get("permissions", []), "sidePanel permission missing"

    try:
        ctx = pw.chromium.launch_persistent_context(
            str(tmp_path / "profile"), executable_path=CHROME, headless=False,
            args=["--headless=new", "--no-sandbox", f"--disable-extensions-except={DIST}", f"--load-extension={DIST}"])
    except Exception as e:  # pragma: no cover - environment specific
        pytest.skip(f"cannot launch Chrome with extensions here: {e}")
    try:
        sws = ctx.service_workers
        if not sws:
            try:
                sws = [ctx.wait_for_event("serviceworker", timeout=15000)]
            except Exception:
                pytest.skip("no extension service worker appeared (extensions not loadable in this headless Chrome)")
        sw = sws[0]
        assert sw.url.endswith("/" + sw_path.lstrip("./")), sw.url
        ext_id = sw.url.split("/")[2]
        assert sw.evaluate("() => typeof chrome !== 'undefined' && !!chrome.runtime && chrome.runtime.id") == ext_id
        pg = ctx.new_page()
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(f"chrome-extension://{ext_id}/{panel.lstrip('./')}")
        pg.wait_for_load_state("load")
        pg.wait_for_function("() => document.body && document.body.innerText.trim().length > 0", timeout=10000)
        assert "ApplyForge" in (pg.title() + pg.inner_text("body")), "side panel rendered without the product name"
        assert errors == [], errors
    finally:
        ctx.close()
