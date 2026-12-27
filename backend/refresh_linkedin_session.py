"""Sign one of the two LinkedIn sessions in (direct-links plan, Task 8). Password login is gated
behind an email-PIN checkpoint that needs a human to relay the code, so it runs apart from the
scrapers and saves the cookies for them:

- `mock`: the mock account (linkedin_mock_email / _password), saved to the extension jar
  (/root/.linkedin_api/li_cookies.json) that the LinkedIn import and the employer-link lookup use.
- `main`: the user's own account (linkedin_email / _password), saved to the LinkedIn Personal jar.

Each jar gets a `<jar>.account` record of whose session it holds; the lookup reads it."""
import asyncio
import json
import os
import sys

from backend.accounts import credentials as _cred

MOCK = "mock"
MAIN = "main"
SESSIONS = (MOCK, MAIN)

# Phase of the current sign-in per session (idle | running | awaiting_pin | ok | failed), read by
# GET /api/linkedin/session so the Settings row can prompt for the PIN. STATES is the owner's; a
# member's live in _MEMBER_STATES (MT-16: sessions, PIN drops and phases are per account).
STATES = {MOCK: {"phase": "idle", "detail": ""}, MAIN: {"phase": "idle", "detail": ""}}
_MEMBER_STATES: dict = {}


def state(which: str = MOCK) -> dict:
    """The phase dict of the current account's sign-in of one session."""
    member = _cred.session_member()
    if member is None:
        return STATES[which]
    return _MEMBER_STATES.setdefault((member, which), {"phase": "idle", "detail": ""})


def jar(which: str = MOCK) -> str:
    """The current account's cookie jar of one session."""
    return _cred.linkedin_extension_cookies() if which == MOCK else _cred.linkedin_personal_cookies()


def pin_file(which: str = MOCK) -> str:
    base = _cred.linkedin_pin_file()
    return base if which == MOCK else base + ".main"


def _record_path(which: str) -> str:
    return jar(which) + ".account"


def record_sign_in(which: str, email: str) -> None:
    """Note whose session the jar holds (the lookup runs only on a jar the mock account signed)."""
    path = _record_path(which)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w") as f:
        json.dump({"account": which, "email": email}, f)


def signed_in_as(which: str):
    """{"account", "email"} of the last sign-in that saved this jar, or None."""
    try:
        with open(_record_path(which)) as f:
            data = json.load(f)
        return data if isinstance(data, dict) and data.get("account") in SESSIONS else None
    except (OSError, ValueError):
        return None


def _phase(phase: str, detail: str = "", which: str = MOCK) -> None:
    st = state(which)
    st["phase"] = phase
    st["detail"] = detail


def _fail(which: str, reason: str) -> bool:
    """Log why a sign-in stopped and keep it for the Settings row (run_refresh shows it in place
    of "see backend logs"). Returns False so a check can `return _fail(...)`."""
    print(reason, flush=True)
    state(which)["reason"] = reason
    return False


def _creds(which: str = MOCK):
    """(email, password, missing-message) of the account one session signs in with."""
    from backend.models.db import SessionLocal
    from backend.accounts.settings import get_setting
    db = SessionLocal()
    try:
        def g(k):
            return (get_setting(db, k) or "").strip()
        if which == MOCK:
            return (g("linkedin_mock_email"), g("linkedin_mock_password"),
                    "Mock account email/password are not set.")
        return (g("linkedin_email"), g("linkedin_password"), "Main account email/password are not set.")
    finally:
        db.close()


async def _login_and_save(email, password, which: str = MOCK) -> int:
    """Sign `which` in and save its jar. The mock sign-in starts from an empty jar: the helper
    loads the main account's cookies, and /login would otherwise redirect to that feed and save
    the main session as the mock's. The main sign-in may reuse them."""
    fresh = which == MOCK
    from backend.scraper.sources import linkedin_personal as lp
    pw = browser = None
    try:
        pw, browser, context, page = await lp._get_linkedin_browser()
        if fresh:
            await context.clear_cookies()
        await page.goto("https://www.linkedin.com/login",
                        wait_until="domcontentloaded", timeout=30000)
        await asyncio.sleep(2)

        # An authenticated session redirects /login to the feed, so the username field never
        # renders. The redirect can still be in flight when we look, so check the session
        # itself and, if the fill then races the redirect, take a signed-in page as a login
        # instead of waiting out the field (the same guard linkedin_personal._login uses).
        # A fresh sign-in has no session to redirect, so it keeps the longer wait.
        if not await lp._is_logged_in(page, context):
            try:
                await lp._fill_login_form(page, email, password,
                                          timeout=30000 if fresh else 10000)
            except Exception:
                if not await lp._is_logged_in(page, context):
                    raise
            try:
                await page.wait_for_url(
                    lambda u: "/feed" in u or "/jobs" in u or "/checkpoint" in u,
                    timeout=30000)
            except Exception:
                pass
            if "/checkpoint" in page.url or "/challenge" in page.url:
                if not await _solve_checkpoint(page, context, which):
                    return 1
            elif "/login" in page.url and not await lp._is_logged_in(page, context):
                _fail(which, "LinkedIn stayed on the sign-in page: check the email and password "
                             "in Settings (or LinkedIn wants a captcha; sign in once in a browser).")
                return 1

        # Verify against Voyager before saving (csrf-token header is required).
        me = await lp._voyager_me_status(page)
        if me != 200:
            _fail(which, f"LinkedIn signed in but refused the new session (voyager /me = {me}); not saved.")
            return 1

        cookies = await context.cookies()
        cookies = [c for c in cookies if "linkedin" in c.get("domain", "")]
        path = jar(which)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            json.dump(cookies, f)
        record_sign_in(which, email)
        print(f"Session OK (voyager /me=200). Saved {len(cookies)} cookies -> {path}")
        return 0
    finally:
        try:
            if browser:
                await browser.close()
            if pw:
                await pw.stop()
        except Exception:
            pass


# LinkedIn's verification-code box and its submit button, newest markup last-resort selectors
# after the long-standing ids (#input__email_verification_pin / #email-pin-submit-button).
_PIN_INPUTS = ("#input__email_verification_pin", "#input__phone_verification_pin",
               "input[name='pin']", "input[autocomplete='one-time-code']",
               "input[id*='verification_pin']", "input[id*='verification-pin']")
_PIN_SUBMITS = ("#email-pin-submit-button", "#pin-submit-button", "button[type='submit']",
                "input[type='submit']")
# Words of a checkpoint that asks to approve the sign-in in the LinkedIn app instead of a code.
_APP_APPROVAL = ("linkedin app", "approve", "notification to your")
CHECKPOINT_WAIT_S = 300    # how long a human gets to type the code or approve in the app
UNRECOGNISED_AFTER_S = 20  # a checkpoint with neither a code box nor an app prompt by then


def _on_checkpoint(url: str) -> bool:
    return "/checkpoint" in url or "/challenge" in url


async def _find_pin_box(page):
    """(frame, locator) of a visible verification-code box on the page or in one of its frames."""
    for frame in page.frames:
        for sel in _PIN_INPUTS:
            try:
                loc = frame.locator(sel).first
                if await loc.count() and await loc.is_visible():
                    return frame, loc
            except Exception:
                continue
    return None, None


async def _page_text(page) -> str:
    try:
        return (await page.inner_text("body", timeout=3000)).lower()
    except Exception:
        return ""


async def _save_checkpoint_page(page, which: str):
    """Keep the page LinkedIn showed (screenshot + HTML, next to the session's jar) for a bug
    report; the path, or None."""
    base = os.path.join(os.path.dirname(jar(which)) or ".", f"checkpoint-{which}")
    try:
        os.makedirs(os.path.dirname(base) or ".", exist_ok=True)
        await page.screenshot(path=base + ".png", full_page=True)
        with open(base + ".html", "w", encoding="utf-8") as f:
            f.write(await page.content())
        return base + ".png"
    except Exception:
        return None


async def _solve_checkpoint(page, context, which: str = MOCK, wait_s: int | None = None,
                            unrecognised_after_s: int | None = None, tick: float = 1.0) -> bool:
    """Get past LinkedIn's sign-in check, up to CHECKPOINT_WAIT_S: a verification code (asked
    for in Settings and typed into the page's code box, wherever LinkedIn puts it), or an
    approval in the LinkedIn app (waited for). A check with neither (a captcha) fails with a
    reason and a saved copy of the page."""
    from backend.scraper.sources import linkedin_personal as lp
    wait_s = CHECKPOINT_WAIT_S if wait_s is None else wait_s
    unrecognised_after_s = UNRECOGNISED_AFTER_S if unrecognised_after_s is None else unrecognised_after_s
    told_app = False
    waited = 0.0
    while waited < wait_s:
        if not _on_checkpoint(page.url) and await lp._is_logged_in(page, context):
            return True
        frame, box = await _find_pin_box(page)
        if box is not None:
            return await _solve_pin(page, frame, box, which)
        text = await _page_text(page)
        if any(w in text for w in _APP_APPROVAL):
            if not told_app:
                told_app = True
                print("CHECKPOINT: LinkedIn asks to approve the sign-in in its app.", flush=True)
                _phase("running", "LinkedIn asks you to approve this sign-in: open the LinkedIn app "
                                  "on your phone and tap Yes (waiting up to 5 min).", which)
        elif waited >= unrecognised_after_s:
            saved = await _save_checkpoint_page(page, which)
            return _fail(which, "LinkedIn showed a check this sign-in can't answer (probably a "
                                "captcha). Sign in once in a normal browser on this machine, then "
                                "try again." + (f" Page saved to {saved}." if saved else ""))
        await asyncio.sleep(tick)
        waited += tick
    if told_app:
        return _fail(which, "The sign-in was not approved in the LinkedIn app within 5 minutes.")
    return _fail(which, "LinkedIn's check did not finish within 5 minutes.")


async def _solve_pin(page, frame, pin_box, which: str = MOCK) -> bool:
    """Ask for the emailed code in Settings (the account's PIN file, polled up to 300 s), type it
    into LinkedIn's code box and submit it."""
    PIN_FILE = pin_file(which)
    if os.path.exists(PIN_FILE):
        os.remove(PIN_FILE)
    print(f"CHECKPOINT: LinkedIn sent a verification code. Drop the digits into {PIN_FILE} "
          f"(waiting up to 300s)...", flush=True)
    _phase("awaiting_pin", "LinkedIn sent a verification code (check the account's email): "
                           "enter it here.", which)
    pin = None
    for _ in range(100):
        if os.path.exists(PIN_FILE):
            pin = "".join(c for c in open(PIN_FILE).read() if c.isdigit())
            if pin:
                break
        await asyncio.sleep(3)
    if not pin:
        return _fail(which, "No verification code was entered within 5 minutes.")
    print(f"Got PIN ({len(pin)} digits), submitting...", flush=True)
    _phase("running", "Submitting the code…", which)
    await pin_box.fill(pin)
    for sel in _PIN_SUBMITS:
        try:
            btn = frame.locator(sel).first
            if await btn.count() and await btn.is_visible():
                await btn.click()
                break
        except Exception:
            continue
    else:
        await pin_box.press("Enter")
    try:
        await page.wait_for_url(lambda u: "/feed" in u or "/jobs" in u, timeout=30000)
    except Exception:
        if _on_checkpoint(page.url):
            return _fail(which, "LinkedIn did not accept the code, or asked for another check.")
    try:
        os.remove(PIN_FILE)
    except OSError:
        pass
    return True


async def run_refresh(which: str = MOCK) -> int:
    """Entry point for a Settings session row: same flow as the CLI, but keeps the session's
    phase updated so the UI can follow along."""
    email, password, missing = _creds(which)
    if not email or not password:
        _phase("failed", missing, which)
        return 2
    _phase("running", "Signing in as " + email, which)
    state(which).pop("reason", None)
    try:
        code = await _login_and_save(email, password, which)
    except Exception as e:  # noqa: BLE001 - surfaced to the UI verbatim
        _phase("failed", str(e)[:200], which)
        return 1
    reason = state(which).pop("reason", None)
    _phase("ok" if code == 0 else "failed",
           "Signed in." if code == 0 else (reason or "Login did not complete — see backend logs."), which)
    return code


def _run(which: str = MOCK) -> int:
    email, password, missing = _creds(which)
    if not email or not password:
        print(missing)
        return 2
    print(f"Signing the {which} session in as {email} via Playwright...", flush=True)
    return asyncio.run(_login_and_save(email, password, which))


def resolve_account(ref: str):
    """(account id, name, note) for `--account <name|id>`, or None when no single account
    matches. The note explains which session a member on 'inherit' refreshes."""
    from backend.models.db import SessionLocal
    from backend.scripts.cli_login import find_account
    from backend.accounts.context import use_account
    db = SessionLocal()
    try:
        acc = find_account(db, ref)
        if acc is None:
            return None
        note = ""
        if acc.role != "owner":
            with use_account(acc.id):
                if _cred.linkedin_shared_from_owner(db):
                    note = (f"{acc.name}'s LinkedIn section inherits the owner's, so this refreshes "
                            "the owner's session.")
        return acc.id, acc.name, note
    finally:
        db.close()


def main(argv=None) -> int:
    """`python -m backend.refresh_linkedin_session [--account <name|id>]` (QA F8 / R5-09):
    without --account the owner's session, as before; with it, that account's session
    (its own jar when its LinkedIn section is 'own', else the owner's)."""
    import argparse
    parser = argparse.ArgumentParser(description="Refresh a logged-in LinkedIn browser session.")
    parser.add_argument("--account", help="account name (case-insensitive) or id; default: the owner")
    parser.add_argument("--session", choices=SESSIONS, default=MOCK,
                        help="mock (the extension import and the lookup, default) or main (LinkedIn Personal)")
    args = parser.parse_args(argv)
    if not args.account:
        return _run(args.session)
    found = resolve_account(args.account)
    if found is None:
        print(f"No single account named or with id {args.account!r}.", file=sys.stderr)
        return 1
    account_id, name, note = found
    from backend.accounts.context import use_account
    print(f"Refreshing the LinkedIn session of {name}.", flush=True)
    if note:
        print(note, flush=True)
    with use_account(account_id):
        return _run(args.session)


if __name__ == "__main__":
    sys.exit(main())
