"""hiring.cafe source: the jobs of a hiring.cafe search, each with the employer's own posting link.

hiring.cafe gathers postings from employer career sites and applicant tracking systems (Workday,
Greenhouse, Ashby, iCIMS, ...), and every result names the employer's posting (`apply_url`), so a
job from here is a Direct link and dedup joins it to the same posting from a company scrape.

The search is a link the user copies from hiring.cafe after setting the filters there (query,
places, date posted, seniority, pay, ...): `https://hiring.cafe/?searchState=...`. Its JSON search
API needs a signed-in browser, but the search page itself arrives server-rendered with the first
results in its Next.js data (`ssrHits`, `ssrIsLastPage`), 40 results a page with `&page=N`. The
site sits behind Cloudflare, which refuses Python's own HTTP clients; curl_cffi with a Chrome
fingerprint passes, as for Workday (measured 2026-12-05). Its robots.txt disallows the search
and page URLs; the Searches editor says so (sourceBlocks.js MODE_TERMS).

hiring.cafe accepts only its own "date posted" values (2 = 24 hours, 4 = 3 days, 14 = 1 week, 21,
29, 61, ... days); a link copied from the site carries one. Hours old filters again on the
posting date. A result carries no description, so each new job's text is read once it passes
the filters (`_detail`), at most _MAX_DETAILS a run; the others wait for the next run.
"""
import asyncio
import json
import re
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from backend.analyzer.work_arrangement import HYBRID, ONSITE, REMOTE
from backend.scraper._shared.html_text import html_to_text
from backend.models.db import Search
from backend.scraper._shared import job_boards
from backend.scraper._shared.job_boards import Board, BoardError, annual_usd, employer_apply, make_row

_SITE = "https://hiring.cafe"
SITE_HOSTS = ("hiring.cafe", "hiringcafe.com")
PAGE_SIZE = 40
_MAX_PAGES = 13           # 500 results, the most a search may want
_MAX_DETAILS = 150        # one quick hiring.cafe request each; a broad title search finds ~250 a day
_GAP = 1.5                # seconds between search pages
_NEXT_DATA = re.compile(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.S)
_ARRANGEMENTS = {"remote": REMOTE, "hybrid": HYBRID, "onsite": ONSITE, "on-site": ONSITE}


def is_search_url(url) -> bool:
    host = (urlparse(str(url or "")).hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in SITE_HOSTS)


def page_url(url: str, page: int) -> str:
    """The search link with `page` set (0 = the link's own first page)."""
    parts = urlparse(url.strip())
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "page"]
    if page:
        query.append(("page", str(page)))
    return urlunparse(parts._replace(query=urlencode(query)))


def page_data(html: str) -> dict:
    """The server-rendered search results of a hiring.cafe page; BoardError when there are none."""
    m = _NEXT_DATA.search(html or "")
    if not m:
        raise BoardError("hiring.cafe sent no search page (a Cloudflare check?)")
    try:
        props = json.loads(m.group(1))["props"]["pageProps"]
    except (ValueError, KeyError, TypeError):
        raise BoardError("hiring.cafe changed its search page: no results data")
    if props.get("ssrError"):
        raise BoardError(f"hiring.cafe: {str(props['ssrError'])[:160]}")
    if "ssrHits" not in props:
        raise BoardError("hiring.cafe changed its search page: no results data")
    return props


def _text(v) -> str:
    return " ".join(str(v).split()) if isinstance(v, str) else ""


def parse_hit(hit: dict):
    """One search result as a board row, or None (expired, or no title, company or employer link)."""
    if not isinstance(hit, dict) or hit.get("is_expired"):
        return None
    info = hit.get("job_information") or {}
    data = hit.get("v5_processed_job_data") or {}
    company_data = hit.get("enriched_company_data") or {}
    title = _text(info.get("title")) or _text(data.get("core_job_title"))
    company = _text(data.get("company_name")) or _text(company_data.get("name"))
    link = employer_apply(_text(hit.get("apply_url")))
    if not (title and company and link and link.startswith("http")):
        return None
    workplace = _text(data.get("workplace_type")).lower()
    arrangement = _ARRANGEMENTS.get(workplace)
    location = _text(data.get("formatted_workplace_location"))
    if arrangement == REMOTE and "remote" not in location.lower():
        location = f"{location} (Remote)" if location else "Remote"
    lo, hi = annual_usd(data.get("yearly_min_compensation"), data.get("yearly_max_compensation"),
                        "YEARLY", data.get("listed_compensation_currency"))
    summary = _text(data.get("requirements_summary"))
    return make_row(title=title, company=company, url=link, apply_url=link, location=location,
                    arrangement=arrangement, salary_min=lo, salary_max=hi,
                    posted=data.get("estimated_publish_date") or None,
                    description=summary, ref=str(hit.get("id") or "") or None,
                    industry=_text(data.get("company_sector_and_industry")))


def excluded_industries(url) -> set:
    """The industries the link excludes (searchState.excludedIndustries), lower-cased."""
    query = dict(parse_qsl(urlparse(str(url or "")).query))
    try:
        state = json.loads(query.get("searchState") or "{}")
    except ValueError:
        return set()
    names = state.get("excludedIndustries") if isinstance(state, dict) else None
    return {n.strip().lower() for n in names if isinstance(n, str) and n.strip()} if isinstance(names, list) else set()


def _session():
    from curl_cffi.requests import AsyncSession
    return AsyncSession(impersonate="chrome", timeout=40)


async def _list(_client, search: Search, limit: int) -> list:
    url = (search.direct_url or "").strip()
    if not is_search_url(url):
        raise BoardError("Paste a hiring.cafe search link (https://hiring.cafe/?searchState=...)")
    rows, seen = [], set()
    async with _session() as session:
        for page in range(_MAX_PAGES):
            if page:
                await asyncio.sleep(_GAP)
            resp = await session.get(page_url(url, page))
            if resp.status_code in (403, 429, 503):
                if rows:
                    break       # keep what the earlier pages gave
                raise BoardError(f"hiring.cafe refused the request (HTTP {resp.status_code})")
            if resp.status_code >= 400:
                raise BoardError(f"HTTP {resp.status_code} from hiring.cafe")
            props = page_data(resp.text)
            hits = props.get("ssrHits") or []
            for hit in hits:
                row = parse_hit(hit)
                if row and row["url"] not in seen:
                    seen.add(row["url"])
                    rows.append(row)
            if not hits or props.get("ssrIsLastPage") or len(rows) >= limit:
                break
    return rows[:limit]


def description_of(payload) -> str:
    """The posting text in an /api/job-description answer, or ""."""
    job = payload.get("job") if isinstance(payload, dict) else None
    info = (job or {}).get("job_information") or {}
    body = info.get("description") if isinstance(info, dict) else None
    return html_to_text(body).strip() if isinstance(body, str) and body.strip() else ""


async def _detail(_client, row: dict) -> None:
    """The posting's text: hiring.cafe's copy (/api/job-description answers without a sign-in),
    else the employer's page through the ATS readers. hiring.cafe's summary stays when neither
    can be read. Measured 2026-12-05: hiring.cafe had the text of every job tried, the employer
    readers of 4 in 14 (TCS, Workable, ClearCompany and BambooHR pages gave nothing)."""
    text = ""
    if row.get("ref"):
        try:
            async with _session() as session:
                resp = await session.get(f"{_SITE}/api/job-description", params={"id": row["ref"]},
                                         headers={"Referer": f"{_SITE}/"})
            if resp.status_code == 200:
                text = description_of(resp.json())
        except Exception:
            text = ""
    if not text:
        from backend.scraper.ats._descriptions import _fetch_job_description
        text = (await _fetch_job_description(row["url"], job=row) or "").strip()
    if text and len(text) > len(row.get("description") or ""):
        row["description"] = text


def _check(row: dict, search: Search):
    """No salary when the search requires one. Industry excluded when the link excludes the
    company's industry: hiring.cafe applies excludedIndustries to its own company data, which
    often differs from the label on the result (measured 2026-12-05: with 15 of 17 industries
    excluded, a third of the results still carried an excluded label), so it is checked again
    here on the label the result shows."""
    if getattr(search, "require_salary", False) and not row.get("salary_min"):
        return "No salary"
    industry = (row.get("industry") or "").strip()
    if industry and industry.lower() in excluded_industries(getattr(search, "direct_url", "")):
        return f"Industry excluded: {industry}"
    return None


BOARDS = {"hiring_cafe": Board("hiring.cafe", _list, _detail, max_details=_MAX_DETAILS, check=_check)}


async def run(search: Search) -> dict:
    return await job_boards.run(search, BOARDS)


async def preview(search: Search, db) -> dict:
    return await job_boards.preview(search, db, BOARDS)
