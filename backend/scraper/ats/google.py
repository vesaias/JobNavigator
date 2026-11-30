"""Google Careers scraper (Playwright DOM); job cards are <li class="lLd3Je"> with
<h3 class="QJPWVe"> titles and <a href="jobs/results/{id}-slug"> links, paginated
via <a aria-label="Go to next page">."""
import asyncio
import json
import logging
import re
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from backend.scraper._shared.browser import _USER_AGENT, _get_browser, _new_page, _close_page
from backend.scraper._shared.filters import _validate_job

logger = logging.getLogger("jobnavigator.scraper.ats.google")

# The material icon's own word, still leading the line when the icon element was
# read as text rather than removed. "Placerville" keeps its P: the word only
# counts as the icon when a space follows it.
_ICON_WORD = re.compile(r"^place\s+", re.I)
# "+5 more" is a count of the places the card did not print, not a place.
_MORE = re.compile(r"^\+\s*\d+\s+more$", re.I)

# The card's place line, read off the span whose first <i> is the `place` icon.
# Google's class names rotate, so the icon's text and the card's structure are
# the only stable handles; the <i> is removed before the text is taken.
_PLACES_JS = """
el => {
  const card = el.closest('li') || el.parentElement;
  if (!card) return '';
  for (const span of card.querySelectorAll('span')) {
    const icon = span.querySelector('i');
    if (!icon) continue;
    if ((icon.textContent || '').trim().toLowerCase() !== 'place') continue;
    const clone = span.cloneNode(true);
    clone.querySelectorAll('i').forEach(n => n.remove());
    return clone.textContent || '';
  }
  return '';
}
"""


def _places_from_text(text: str | None) -> list[str]:
    """Every place one Google card names, in the order the card prints them.

    The line reads "place New York, NY, USA ; Atlanta, GA, USA ; +5 more":
    semicolons separate the entries, the icon's own word may still lead them,
    and the trailing "+N more" is a count of the rest, not a place of its own.
    """
    raw = _ICON_WORD.sub("", (text or "").strip())
    out: list[str] = []
    for part in raw.split(";"):
        part = part.strip()
        if not part or _MORE.match(part):
            continue
        if part not in out:
            out.append(part)
    return out


# A job page: /about/careers/applications/jobs/results/<numeric id>-<slug>
_JOB_PAGE = re.compile(r"^/about/careers/applications/jobs/results/(\d+)")
# The page carries its posting as data: AF_initDataCallback({key: 'ds:0', hash: '1', data:[...], sideChannel: {}});
_DS0 = re.compile(r"AF_initDataCallback\(\{key: 'ds:0',[^\n]*?data:(\[.*?\]), sideChannel: \{\}\}\);", re.S)
# The fields of that record that hold the posting, in page order, with the heading the page
# prints over each; the qualifications field brings its own headings.
_SECTIONS = ((4, None), (10, "About the job"), (3, "Responsibilities"))


def google_job_id(url: str) -> str | None:
    """The numeric job id of a Google Careers job page, or None for any other URL."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    if host not in ("google.com", "www.google.com", "careers.google.com"):
        return None
    m = _JOB_PAGE.match(parsed.path)
    return m.group(1) if m else None


def description_from_page(html: str, job_id: str | None = None) -> str | None:
    """The posting's own text from a Google Careers job page: qualifications, About the job and
    Responsibilities, read from the page's `ds:0` data block.

    The page's visible text starts with the search results list (some 3,000 characters of other
    jobs and menus), so the generic page reader buried the posting under it and pushed the
    Responsibilities past what a prompt reads. None when the block is missing, malformed or
    describes another job, so the caller can fall back to the page text.
    """
    m = _DS0.search(html or "")
    if not m:
        return None
    try:
        record = json.loads(m.group(1))[0]
    except (ValueError, IndexError, TypeError):
        return None
    if not isinstance(record, list) or (job_id and str(record[0]) != str(job_id)):
        return None
    parts = []
    for index, heading in _SECTIONS:
        field = record[index] if len(record) > index else None
        raw = field[1] if isinstance(field, list) and len(field) > 1 and isinstance(field[1], str) else ""
        text = BeautifulSoup(raw, "html.parser").get_text(separator="\n", strip=True) if raw else ""
        if text:
            parts.append(f"{heading}\n{text}" if heading else text)
    return "\n\n".join(parts) or None


def posting_state(html: str, job_id: str) -> bool | None:
    """Whether a fetched Google Careers job page still carries its posting: True when the page's
    ds:0 record is this job, False when the block is empty (Google serves a taken-down posting as
    a 200 page of search results with `data:[]`), None when the page says neither."""
    m = _DS0.search(html or "")
    if not m:
        return None
    try:
        data = json.loads(m.group(1))
    except ValueError:
        return None
    if data == []:
        return False
    record = data[0] if isinstance(data, list) and data else None
    if isinstance(record, list) and record and str(record[0]) == str(job_id):
        return True
    return None


async def fetch_description(url: str) -> str | None:
    """Fetch a Google Careers job page and return its posting text (see description_from_page)."""
    from backend.scraper._shared.url_safety import safe_get
    job_id = google_job_id(url)
    if not job_id:
        return None
    resp = await safe_get(url, timeout=20, headers={"User-Agent": _USER_AGENT})
    if resp.status_code != 200:
        return None
    text = description_from_page(resp.text, job_id)
    if not text:
        logger.info(f"Google Careers: no posting data on {url}; reading the page text instead")
    return text


def is_google(url: str) -> bool:
    """Check if URL is a Google Careers job search page (lenient substring match on
    "google.com/about/careers" — may match anywhere in the URL, including query strings)."""
    return "google.com/about/careers" in url.lower()


async def scrape(url: str, browser=None, max_pages: int | None = None, debug: bool = False) -> list[dict] | tuple:
    """Scrape Google Careers using Playwright DOM extraction; max_pages caps how many
    result pages to walk (None defaults to 50)."""
    page_cap = max_pages if (max_pages is not None and max_pages > 0) else 50
    own_browser = browser is None
    pw = None
    if own_browser:
        pw, browser = await _get_browser()

    jobs = []
    rejected = []
    page = None
    try:
        page = await _new_page(browser)
        await page.goto(url, wait_until="domcontentloaded", timeout=30000)

        try:
            await page.wait_for_selector("a[href*='jobs/results/']", timeout=15000)
        except Exception:
            logger.warning("Google Careers: job link selector timed out")
            await asyncio.sleep(5)
        await asyncio.sleep(2)

        try:
            consent = page.locator('button:has-text("Accept all")')
            if await consent.count() > 0:
                await consent.first.click(timeout=3000)
                await asyncio.sleep(0.5)
        except Exception:
            pass

        seen_ids = set()
        page_num = 0
        while page_num < page_cap:
            page_num += 1
            links = await page.query_selector_all("a[href*='jobs/results/']")
            page_count = 0

            for link in links:
                href = await link.get_attribute("href") or ""
                if not href:
                    continue

                # href: jobs/results/141618563805782726-product-manager-i-geo?...
                path_part = href.split("jobs/results/")[-1].split("?")[0]
                job_id = path_part.split("-")[0] if path_part else ""
                if not job_id or job_id in seen_ids:
                    continue
                seen_ids.add(job_id)
                page_count += 1

                # Title from <h3> in the parent card (h3 is a sibling, not inside <a>)
                h3_handle = await link.evaluate_handle("el => (el.closest('li') || el.parentElement).querySelector('h3')")
                title = (await h3_handle.evaluate("el => el ? el.innerText : ''")).strip()

                job_url = f"https://www.google.com/about/careers/applications/jobs/results/{path_part}"

                try:
                    places = _places_from_text(await link.evaluate(_PLACES_JS))
                except Exception:
                    places = []

                reason = _validate_job(title, job_url)
                if reason is None:
                    jobs.append({"title": title, "url": job_url,
                                 "location": places[0] if places else None,
                                 "locations": places})
                elif debug:
                    rejected.append({"title": title, "url": job_url, "selector": "google_careers", "reason": reason})

            logger.info(f"Google Careers: page {page_num} — {page_count} new jobs")

            next_link = page.locator("a[aria-label='Go to next page']")
            if await next_link.count() == 0:
                break
            try:
                await next_link.click(timeout=5000)
                await asyncio.sleep(2)
                await page.wait_for_selector("li.lLd3Je", timeout=10000)
            except Exception:
                break

    except Exception as e:
        logger.error(f"Google Careers scraper error: {e}")
        if debug:
            rejected.append({"title": "(error)", "url": url, "selector": "google_careers", "reason": str(e)})
    finally:
        if page:
            await _close_page(page)
        if own_browser:
            if browser:
                await browser.close()
            if pw:
                await pw.stop()

    logger.info(f"Google Careers: {len(jobs)} jobs extracted, {len(rejected)} rejected")
    if debug:
        return jobs, rejected
    return jobs
