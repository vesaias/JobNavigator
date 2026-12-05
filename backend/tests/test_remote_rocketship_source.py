"""Remote Rocketship source: the server-rendered results page, one job as a row, paging (and the
stop at Hours old), job texts, a stored job's link kind and the mode wiring (no network: curl_cffi
is replaced by a fake)."""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest

from backend.models.db import Job, Search
from backend.scraper import search_modes as M
from backend.scraper._shared import job_boards
from backend.scraper._shared.job_boards import BoardError
from backend.scraper.sources import remote_rocketship as rr

LINK = "https://www.remoterocketship.com/remote-jobs/?page=1&sort=DateAdded&jobTitle=Product+Manager&minSalary=180000"
NOW = datetime.now(timezone.utc)


def _job(i, age_h=1, **kw):
    job = {
        "id": 1000 + i, "roleTitle": f"Product Manager {i}", "url": f"https://jobs.ashbyhq.com/acme/{i:08d}-aaaa",
        "company": {"name": "Acme", "chatGPTIndustries": ["SaaS"]}, "locationType": "hybrid",
        "location": "New York, NY, United States", "created_at": (NOW - timedelta(hours=age_h)).isoformat(),
        "salaryRange": {"min": 180000, "max": 220000, "salaryType": "per year", "currencyCode": "USD"},
        "jobDescriptionSummary": "Own the payments roadmap.", "dateDeleted": None,
    }
    job.update(kw)
    return job


def _page(jobs, **props):
    data = {"props": {"pageProps": {"initialJobOpenings": jobs, "initialTotalJobCount": 999, **props}}}
    return f'<html><script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script></html>'


class FakeResponse:
    def __init__(self, status, text=""):
        self.status_code, self.text = status, text


class FakeSession:
    """Answers result pages from `pages` (page number -> (status, html))."""
    def __init__(self, pages=None):
        self.pages, self.calls = pages or {}, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None, headers=None):
        self.calls.append(url)
        page = int(parse_qs(urlparse(url).query).get("page", ["1"])[0])
        status, html = self.pages.get(page, (200, _page([])))
        return FakeResponse(status, html)


@pytest.fixture
def site(monkeypatch):
    fake = FakeSession()
    monkeypatch.setattr(rr, "_session", lambda: fake)
    monkeypatch.setattr(rr, "_GAP", 0)
    return fake


@pytest.fixture
def employer(monkeypatch):
    async def fetch(url, job=None):
        return "Full posting text. " * 30           # the ATS readers hand back plain text
    monkeypatch.setattr("backend.scraper.ats._descriptions._fetch_job_description", fetch)


def _search(**kw):
    base = dict(name="t", search_mode="remote_rocketship", direct_url=LINK, hours_old=0, results_wanted=50,
                require_salary=False, company_filter=[], is_remote=None, location="")
    base.update(kw)
    return SimpleNamespace(**base)


def test_a_job_becomes_a_direct_row_with_pay_place_and_date():
    row = rr.parse_job(_job(1))
    assert (row["title"], row["company"]) == ("Product Manager 1", "Acme")
    assert row["url"] == row["apply_url"] == "https://jobs.ashbyhq.com/acme/00000001-aaaa"
    assert (row["salary_min"], row["salary_max"]) == (180000, 220000)
    assert row["arrangement"] == "hybrid" and row["location"] == "New York, NY, United States"
    assert row["ref"] == "1001" and row["description"] == "Own the payments roadmap."


def test_the_city_joins_the_country_and_office_means_on_site():
    row = rr.parse_job(_job(1, locationType="office", location="United States", locationCity="Sunnyvale",
                            locationUSStates=["California", "Washington"]))
    assert row["arrangement"] == "onsite" and row["location"] == "Sunnyvale, United States"
    row = rr.parse_job(_job(2, locationType="remote", location="Canada", locationCity=None))
    assert row["location"] == "Canada (Remote)"
    row = rr.parse_job(_job(3, location="Berlin, Germany", locationCity="Berlin"))
    assert row["location"] == "Berlin, Germany"                     # the city is already in the place


def test_place_pay_and_jobs_that_cannot_be_stored():
    remote = rr.parse_job(_job(1, locationType="remote", location=None, locationUSStates=["Texas", "Ohio"]))
    assert remote["arrangement"] == "remote" and remote["location"] == "Texas, Ohio, United States (Remote)"
    hourly = rr.parse_job(_job(2, salaryRange={"min": 80, "max": 95, "salaryType": "per hour", "currencyCode": "USD"}))
    assert (hourly["salary_min"], hourly["salary_max"]) == (None, None)
    euro = rr.parse_job(_job(3, salaryRange={"min": 90000, "max": 99000, "salaryType": "per year", "currencyCode": "EUR"}))
    assert euro["salary_min"] is None
    assert rr.parse_job(_job(4, dateDeleted="2026-12-01")) is None
    assert rr.parse_job(_job(5, url="https://www.remoterocketship.com/company/acme/jobs/x")) is None   # not an employer link
    assert rr.parse_job(_job(6, company={})) is None


def test_page_links_sort_and_page_data():
    assert parse_qs(urlparse(rr.page_url(LINK, 3)).query)["page"] == ["3"]
    assert parse_qs(urlparse(rr.page_url(LINK, 3)).query)["jobTitle"] == ["Product Manager"]
    assert rr.sorted_by_date(LINK) and rr.sorted_by_date("https://www.remoterocketship.com/remote-jobs/?jobTitle=PM")
    assert not rr.sorted_by_date(LINK.replace("DateAdded", "Salary"))
    assert rr.page_data(_page([_job(1)]))["initialJobOpenings"][0]["id"] == 1001
    with pytest.raises(BoardError, match="no results page"):
        rr.page_data("<html>Just a moment...</html>")
    with pytest.raises(BoardError, match="no results data"):
        rr.page_data('<script id="__NEXT_DATA__">{"props":{"pageProps":{}}}</script>')


@pytest.mark.asyncio
async def test_listing_reads_pages_until_a_short_page_or_enough(site):
    site.pages = {1: (200, _page([_job(i) for i in range(20)])), 2: (200, _page([_job(i) for i in range(20, 25)])),
                  3: (200, _page([_job(99)]))}
    rows = await rr._list(None, _search(), 100)
    assert len(rows) == 25 and len(site.calls) == 2                 # page 2 is short: the last one
    assert len(await rr._list(None, _search(), 10)) == 10


@pytest.mark.asyncio
async def test_listing_stops_at_the_first_page_older_than_hours_old(site):
    site.pages = {1: (200, _page([_job(i, age_h=10) for i in range(20)])),
                  2: (200, _page([_job(i, age_h=10 + i * 5) for i in range(20, 40)])),
                  3: (200, _page([_job(i, age_h=500) for i in range(40, 60)]))}
    rows = await rr._list(None, _search(hours_old=72), 500)
    assert len(site.calls) == 2 and len(rows) == 40                 # page 2 ends past 72 h; too_old drops the rest
    site.calls.clear()
    await rr._list(None, _search(hours_old=72, direct_url=LINK.replace("DateAdded", "Salary")), 500)
    assert len(site.calls) == 4                                      # not newest first: no early stop


@pytest.mark.asyncio
async def test_a_refusal_fails_the_first_page_but_keeps_earlier_pages(site):
    site.pages = {1: (403, "<html>blocked</html>")}
    with pytest.raises(BoardError, match="HTTP 403"):
        await rr._list(None, _search(), 50)
    site.pages = {1: (200, _page([_job(i) for i in range(20)])), 2: (429, "")}
    assert len(await rr._list(None, _search(), 50)) == 20


@pytest.mark.asyncio
async def test_a_search_without_a_remote_rocketship_link_says_so(site):
    with pytest.raises(BoardError, match="Paste a Remote Rocketship search link"):
        await rr._list(None, _search(direct_url="https://example.com/jobs"), 50)


@pytest.mark.asyncio
async def test_job_text_comes_from_the_employer_page(employer):
    row = rr.parse_job(_job(1))
    await rr._detail(None, row)
    assert row["description"].startswith("Full posting text.")


def test_require_salary_drops_rows_without_pay():
    no_pay = rr.parse_job(_job(1, salaryRange=None))
    assert rr._check(no_pay, _search(require_salary=True)) == "No salary"
    assert rr._check(no_pay, _search()) is None


@pytest.mark.asyncio
async def test_a_stored_job_is_direct_with_the_employer_link_and_its_text(site, employer, test_db, monkeypatch):
    async def fake_analyze(job, db=None, arrangement=None):
        job.work_arrangement = arrangement
    monkeypatch.setattr(job_boards, "analyze_inline", fake_analyze)
    monkeypatch.setattr("backend.activity.log_activity", lambda *a, **k: None)
    site.pages = {1: (200, _page([_job(1)]))}
    search = Search(name="rr", search_mode="remote_rocketship", direct_url=LINK, results_wanted=10, hours_old=0,
                    company_exclude=[])
    test_db.add(search)
    test_db.commit()
    res = await rr.run(search)
    assert res["error"] is None and res["source_breakdown"]["remote_rocketship"]["new"] == 1
    test_db.expire_all()
    job = test_db.query(Job).one()
    assert (job.source, job.link_kind) == ("remote_rocketship", "direct")
    assert job.url == job.apply_url == "https://jobs.ashbyhq.com/acme/00000001-aaaa"
    assert job.description.startswith("Full posting text.")
    assert (job.salary_min, job.salary_max, job.salary_source) == (180000, 220000, "posting")
    assert (await rr.run(search))["new_jobs"] == 0           # the second run knows it


def test_config_error_needs_the_link():
    assert M.config_error(Search(search_mode="remote_rocketship")) is not None
    assert M.config_error(Search(search_mode="remote_rocketship", direct_url=LINK)) is None
