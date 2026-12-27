"""refresh_linkedin_session: LinkedIn's sign-in check (code box, app approval, anything else).

A user saw LinkedIn email a code while Settings never asked for it: the code box was looked for
by one id only, and any other check ended in "Login did not complete — see backend logs"."""
import os

import pytest

from backend import refresh_linkedin_session as rls
from backend.scraper.sources import linkedin_personal as lp


class Loc:
    def __init__(self, present=True, on_click=None):
        self.present, self.on_click, self.filled, self.clicked, self.pressed = present, on_click, None, False, None

    @property
    def first(self):
        return self

    async def count(self):
        return 1 if self.present else 0

    async def is_visible(self):
        return self.present

    async def fill(self, v):
        self.filled = v

    async def click(self):
        self.clicked = True
        if self.on_click:
            self.on_click()

    async def press(self, key):
        self.pressed = key
        if self.on_click:
            self.on_click()


class Frame:
    def __init__(self, locs):
        self.locs = locs

    def locator(self, sel):
        return self.locs.get(sel, Loc(present=False))


class Page:
    def __init__(self, locs=None, text="", url="https://www.linkedin.com/checkpoint/challenge/abc"):
        self.url, self.text = url, text
        self.frames = [Frame(locs or {})]
        self.shot = None

    async def inner_text(self, sel, timeout=None):
        return self.text

    async def screenshot(self, path, full_page=False):
        self.shot = path
        open(path, "wb").close()

    async def content(self):
        return "<html>" + self.text + "</html>"

    async def wait_for_url(self, pred, timeout=None):
        if not pred(self.url):
            raise TimeoutError


@pytest.fixture
def env(tmp_path, monkeypatch):
    rls.STATES[rls.MAIN] = {"phase": "idle", "detail": ""}
    monkeypatch.setattr(rls, "jar", lambda which=rls.MOCK: str(tmp_path / f"{which}.json"))
    monkeypatch.setattr(rls, "pin_file", lambda which=rls.MOCK: str(tmp_path / f"pin.{which}"))

    async def logged_in(page, context):
        return "/feed" in page.url
    monkeypatch.setattr(lp, "_is_logged_in", logged_in)

    async def no_sleep(_s):
        return None
    monkeypatch.setattr(rls.asyncio, "sleep", no_sleep)
    return tmp_path


def _drop_pin(env, which, pin="123456"):
    with open(env / f"pin.{which}", "w") as f:
        f.write(pin)


@pytest.mark.asyncio
@pytest.mark.parametrize("selector", ["#input__email_verification_pin", "input[name='pin']",
                                      "input[autocomplete='one-time-code']"])
async def test_the_code_box_is_found_by_any_of_its_markups_and_asked_for_in_settings(env, monkeypatch, selector):
    page = Page()
    submit = Loc(on_click=lambda: setattr(page, "url", "https://www.linkedin.com/feed/"))
    box = Loc()
    page.frames = [Frame({selector: box, "button[type='submit']": submit})]
    phases = []
    real_phase = rls._phase

    def spy(phase, detail="", which=rls.MOCK):
        phases.append(phase)
        if phase == "awaiting_pin":
            _drop_pin(env, which)
        real_phase(phase, detail, which)
    monkeypatch.setattr(rls, "_phase", spy)

    assert await rls._solve_checkpoint(page, None, rls.MAIN) is True
    assert "awaiting_pin" in phases and box.filled == "123456" and submit.clicked


@pytest.mark.asyncio
async def test_the_code_box_inside_a_frame_is_found(env, monkeypatch):
    page = Page()
    box = Loc(on_click=lambda: setattr(page, "url", "https://www.linkedin.com/feed/"))
    page.frames = [Frame({}), Frame({"input[name='pin']": box})]
    monkeypatch.setattr(rls, "_phase", lambda phase, detail="", which=rls.MOCK: phase == "awaiting_pin" and _drop_pin(env, which))
    assert await rls._solve_checkpoint(page, None, rls.MAIN) is True
    assert box.filled == "123456" and box.pressed == "Enter"   # no submit button: Enter


@pytest.mark.asyncio
async def test_an_app_approval_is_waited_for_and_said_in_settings(env, monkeypatch):
    page = Page(text="Check your LinkedIn app. We sent a notification to your phone.")
    ticks = {"n": 0}

    async def sleep(_s):
        ticks["n"] += 1
        if ticks["n"] == 3:
            page.url = "https://www.linkedin.com/feed/"
    monkeypatch.setattr(rls.asyncio, "sleep", sleep)
    assert await rls._solve_checkpoint(page, None, rls.MAIN) is True
    assert "LinkedIn app" in rls.STATES[rls.MAIN]["detail"]


@pytest.mark.asyncio
async def test_an_app_approval_that_never_comes_fails_with_its_reason(env):
    page = Page(text="Approve the sign-in from the LinkedIn app")
    assert await rls._solve_checkpoint(page, None, rls.MAIN, wait_s=5) is False
    assert "not approved in the LinkedIn app" in rls.STATES[rls.MAIN]["reason"]


@pytest.mark.asyncio
async def test_an_unknown_check_fails_with_its_reason_and_keeps_the_page(env):
    page = Page(text="Let's do a quick security check")
    assert await rls._solve_checkpoint(page, None, rls.MAIN, unrecognised_after_s=2) is False
    reason = rls.STATES[rls.MAIN]["reason"]
    assert "captcha" in reason and "checkpoint-main.png" in reason
    assert os.path.exists(env / "checkpoint-main.html")


@pytest.mark.asyncio
async def test_no_code_in_time_fails_with_its_reason(env):
    page = Page(locs={"input[name='pin']": Loc()})
    assert await rls._solve_checkpoint(page, None, rls.MAIN) is False
    assert "No verification code" in rls.STATES[rls.MAIN]["reason"]


@pytest.mark.asyncio
async def test_settings_shows_the_reason_instead_of_see_the_logs(env, monkeypatch):
    monkeypatch.setattr(rls, "_creds", lambda which=rls.MOCK: ("a@b.c", "pw", ""))

    async def login(email, password, which=rls.MOCK):
        rls._fail(which, "LinkedIn stayed on the sign-in page: check the email and password")
        return 1
    monkeypatch.setattr(rls, "_login_and_save", login)
    assert await rls.run_refresh(rls.MAIN) == 1
    st = rls.STATES[rls.MAIN]
    assert st["phase"] == "failed" and st["detail"].startswith("LinkedIn stayed on the sign-in page")
    assert "reason" not in st

    async def login_ok(email, password, which=rls.MOCK):
        return 1   # a failure with no reason recorded keeps the old message
    monkeypatch.setattr(rls, "_login_and_save", login_ok)
    await rls.run_refresh(rls.MAIN)
    assert rls.STATES[rls.MAIN]["detail"] == "Login did not complete — see backend logs."
