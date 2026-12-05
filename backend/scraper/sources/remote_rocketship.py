"""Remote Rocketship source: the jobs of a Remote Rocketship search, each with the employer's own
posting link.

Remote Rocketship scans company career sites and applicant tracking systems (Workday, Greenhouse,
Ashby, Oracle, ...), so every job names the employer's posting and is a Direct link that dedup
joins to the same posting from a company scrape or another board.

The search is a link the user copies from Remote Rocketship after setting the filters there:
`https://www.remoterocketship.com/remote-jobs/?jobTitle=Product+Manager&locations=United+States
&minSalary=180000&showHybridJobs=true&showOnsiteJobs=true&excludeIndustries=Healthcare%2CEnergy...`.
The results page arrives server-rendered with its jobs in the Next.js data
(`props.pageProps.initialJobOpenings`, 20 a page with `&page=N`, `initialFilters` echoing the
filters it applied). The site sells its Apply button; the employer's link is in the page data
every visitor receives (measured 2026-12-05: 140 of 140 jobs over 20 pages carried it).

The site has no date filter: a link sorted by date added (its default) is read newest first and
the listing stops at the first page older than Hours old. A result carries a summary only, so
each new job's text is read from the employer's page once it passes the filters (`_detail`), at
most _MAX_DETAILS a run; the others wait for the next run.

Measured 2026-12-05 (Product Manager, US, $180k+, H-1B sponsors, remote + hybrid + on-site, 14
industries excluded): ~40 a day before our filters; over 7 days 104 passed Viktor's title and
company filters, 79 of them new to the install.
"""
import asyncio
import json
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from backend.analyzer.work_arrangement import HYBRID, ONSITE, REMOTE
from backend.models.db import Search
from backend.scraper._shared import job_boards
from backend.scraper._shared.job_boards import Board, BoardError, annual_usd, employer_apply, make_row

SITE_HOSTS = ("remoterocketship.com",)
PAGE_SIZE = 20
_MAX_PAGES = 25           # 500 results, the most a search may want
_MAX_DETAILS = 150        # employer pages read per run; ~40 new a day pass a broad title search
_GAP = 1.5                # seconds between search pages
_NEXT_DATA = re.compile(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.S)
# The site calls an on-site job "office" (measured 2026-12-05); the others are kept as aliases.
_ARRANGEMENTS = {"remote": REMOTE, "hybrid": HYBRID, "office": ONSITE, "onsite": ONSITE, "on-site": ONSITE}
_PERIODS = {"per year": "YEARLY", "per annum": "YEARLY", "yearly": "YEARLY", "annual": "YEARLY"}


def is_search_url(url) -> bool:
    host = (urlparse(str(url or "")).hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in SITE_HOSTS)


def page_url(url: str, page: int) -> str:
    """The search link at result page `page` (1 = the first)."""
    parts = urlparse(url.strip())
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "page"]
    query.insert(0, ("page", str(page)))
    return urlunparse(parts._replace(query=urlencode(query)))


def sorted_by_date(url: str) -> bool:
    """True when the link lists the newest jobs first (no sort given is the site's date order)."""
    sort = dict(parse_qsl(urlparse(str(url or "")).query)).get("sort", "DateAdded")
    return sort.lower() == "dateadded"


def page_data(html: str) -> dict:
    """The server-rendered results of a Remote Rocketship page; BoardError when there are none."""
    m = _NEXT_DATA.search(html or "")
    if not m:
        raise BoardError("Remote Rocketship sent no results page (a bot check?)")
    try:
        props = json.loads(m.group(1))["props"]["pageProps"]
    except (ValueError, KeyError, TypeError):
        raise BoardError("Remote Rocketship changed its results page: no results data")
    if not isinstance(props, dict) or "initialJobOpenings" not in props:
        raise BoardError("Remote Rocketship changed its results page: no results data")
    return props


def _text(v) -> str:
    return " ".join(str(v).split()) if isinstance(v, str) else ""


def _place(job: dict) -> str:
    """"City, Country" when the job names a city, else the site's place (a country or region), else
    its states or countries. `location` is only the country for most jobs and the city is a field of
    its own; the states list belongs to multi-place jobs and does not tell which state the city is in."""
    place = _text(job.get("location"))
    city = _text(job.get("locationCity"))
    if city and place and city.lower() not in place.lower():
        return f"{city}, {place}"
    if place:
        return place
    states = [s for s in (job.get("locationUSStates") or []) if isinstance(s, str)]
    if states:
        return ", ".join(states[:3]) + (", United States" if len(states) <= 3 else " and more, United States")
    countries = [c for c in (job.get("locationCountries") or []) if isinstance(c, str)]
    return ", ".join(countries[:3])


def parse_job(job: dict):
    """One result as a board row, or None (removed, or no title, company or employer link)."""
    if not isinstance(job, dict) or job.get("dateDeleted"):
        return None
    title = _text(job.get("roleTitle"))
    company = _text((job.get("company") or {}).get("name"))
    link = employer_apply(_text(job.get("url")))
    if not (title and company and link and link.startswith("http")):
        return None
    arrangement = _ARRANGEMENTS.get(_text(job.get("locationType")).lower())
    location = _place(job)
    if arrangement == REMOTE and "remote" not in location.lower():
        location = f"{location} (Remote)" if location else "Remote"
    pay = job.get("salaryRange") or {}
    lo, hi = annual_usd(pay.get("min"), pay.get("max"), _PERIODS.get(_text(pay.get("salaryType")).lower()),
                        pay.get("currencyCode"))
    summary = _text(job.get("jobDescriptionSummary")) or _text(job.get("twoLineJobDescriptionSummary"))
    return make_row(title=title, company=company, url=link, apply_url=link, location=location,
                    arrangement=arrangement, salary_min=lo, salary_max=hi,
                    posted=job.get("created_at") or None, description=summary,
                    ref=str(job.get("id") or "") or None)


def _session():
    from curl_cffi.requests import AsyncSession
    return AsyncSession(impersonate="chrome", timeout=40)


def _older_than(job: dict, cutoff) -> bool:
    try:
        return datetime.fromisoformat(str(job.get("created_at"))) < cutoff
    except (TypeError, ValueError):
        return False


async def _list(_client, search: Search, limit: int) -> list:
    url = (search.direct_url or "").strip()
    if not is_search_url(url):
        raise BoardError("Paste a Remote Rocketship search link (https://www.remoterocketship.com/remote-jobs/?...)")
    hours = getattr(search, "hours_old", None) or 0
    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours) if hours and sorted_by_date(url) else None
    rows, seen = [], set()
    async with _session() as session:
        for page in range(1, _MAX_PAGES + 1):
            if page > 1:
                await asyncio.sleep(_GAP)
            resp = await session.get(page_url(url, page))
            if resp.status_code in (403, 429, 503):
                if rows:
                    break       # keep what the earlier pages gave
                raise BoardError(f"Remote Rocketship refused the request (HTTP {resp.status_code})")
            if resp.status_code >= 400:
                raise BoardError(f"HTTP {resp.status_code} from Remote Rocketship")
            jobs = page_data(resp.text).get("initialJobOpenings") or []
            for job in jobs:
                row = parse_job(job)
                if row and row["url"] not in seen:
                    seen.add(row["url"])
                    rows.append(row)
            if len(jobs) < PAGE_SIZE or len(rows) >= limit:
                break
            if cutoff and _older_than(jobs[-1], cutoff):
                break           # newest first: every later page is older still
    return rows[:limit]


async def _detail(_client, row: dict) -> None:
    """The posting's text from the employer's page (the ATS readers); the summary stays when it
    cannot be read. Measured 2026-12-05: 65 of 79 employer pages read (iCIMS and some Workday
    tenants gave nothing)."""
    from backend.scraper.ats._descriptions import _fetch_job_description
    text = (await _fetch_job_description(row["url"], job=row) or "").strip()
    if text and len(text) > len(row.get("description") or ""):
        row["description"] = text


def _check(row: dict, search: Search):
    if getattr(search, "require_salary", False) and not row.get("salary_min"):
        return "No salary"
    return None


BOARDS = {"remote_rocketship": Board("Remote Rocketship", _list, _detail, max_details=_MAX_DETAILS, check=_check)}


async def run(search: Search) -> dict:
    return await job_boards.run(search, BOARDS)


async def preview(search: Search, db) -> dict:
    return await job_boards.preview(search, db, BOARDS)
