"""hiring.cafe source: the server-rendered search page, one result as a row, paging, job texts,
a stored job's link kind and the mode wiring (no network: curl_cffi is replaced by a fake)."""
import json
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest

from backend.models.db import Job, Search
from backend.scraper import search_modes as M
from backend.scraper._shared import job_boards
from backend.scraper._shared.job_boards import BoardError
from backend.scraper.sources import hiring_cafe as hc

LINK = "https://hiring.cafe/?searchState=%7B%22searchQuery%22%3A%22product+manager%22%7D"


def _hit(i, **kw):
    hit = {
        "id": f"id{i}", "apply_url": f"https://job-boards.greenhouse.io/acme/jobs/{1000 + i}", "is_expired": False,
        "job_information": {"title": f"Product Manager {i}"},
        "v5_processed_job_data": {
            "company_name": "Acme", "formatted_workplace_location": "New York, New York, United States",
            "workplace_type": "Hybrid", "yearly_min_compensation": 150000, "yearly_max_compensation": 190000,
            "listed_compensation_currency": "USD", "estimated_publish_date": "2026-12-04T12:00:00.000Z",
            "requirements_summary": "5+ years of product management in payments."},
    }
    hit.update(kw)
    return hit


def _page(hits, last=False, **props):
    data = {"props": {"pageProps": {"ssrHits": hits, "ssrIsLastPage": last, "ssrTotalCount": 999, **props}}}
    return f'<html><script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script></html>'


class FakeResponse:
    def __init__(self, status, text="", payload=None):
        self.status_code, self.text, self._payload = status, text, payload

    def json(self):
        return self._payload


class FakeSession:
    """Answers search pages from `pages` (page number -> (status, html)) and job texts from `texts`."""
    def __init__(self, pages, texts=None):
        self.pages, self.texts, self.calls = pages, texts or {}, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None, headers=None):
        self.calls.append((url, params))
        if url.endswith("/api/job-description"):
            body = self.texts.get(params["id"])
            return FakeResponse(200 if body else 404, payload={"job": {"job_information": {"description": body}}})
        page = int(parse_qs(urlparse(url).query).get("page", ["0"])[0])
        status, html = self.pages.get(page, (200, _page([], last=True)))
        return FakeResponse(status, html)


@pytest.fixture
def site(monkeypatch):
    fake = FakeSession({})
    monkeypatch.setattr(hc, "_session", lambda: fake)
    monkeypatch.setattr(hc, "_GAP", 0)
    return fake


@pytest.fixture
def quiet(monkeypatch):
    async def fake_analyze(job, db=None, arrangement=None):
        job.work_arrangement = arrangement
    monkeypatch.setattr(job_boards, "analyze_inline", fake_analyze)
    monkeypatch.setattr("backend.activity.log_activity", lambda *a, **k: None)


def _search(**kw):
    base = dict(name="t", search_mode="hiring_cafe", direct_url=LINK, hours_old=0, results_wanted=50,
                require_salary=False, company_filter=[], is_remote=None, location="")
    base.update(kw)
    return SimpleNamespace(**base)


def test_a_result_becomes_a_direct_row_with_pay_place_and_date():
    row = hc.parse_hit(_hit(1))
    assert (row["title"], row["company"]) == ("Product Manager 1", "Acme")
    assert row["url"] == row["apply_url"] == "https://job-boards.greenhouse.io/acme/jobs/1001"
    assert (row["salary_min"], row["salary_max"]) == (150000, 190000)
    assert row["arrangement"] == "hybrid" and row["location"] == "New York, New York, United States"
    assert row["posted"].startswith("2026-12-04") and row["ref"] == "id1"
    assert "payments" in row["description"]          # the summary, until the full text is read


def test_results_that_cannot_be_a_job_are_skipped_and_odd_pay_is_not_stored():
    assert hc.parse_hit(_hit(1, is_expired=True)) is None
    assert hc.parse_hit(_hit(1, apply_url="")) is None
    assert hc.parse_hit(_hit(1, apply_url="https://www.linkedin.com/jobs/view/1")) is None   # a board, not the employer
    euro = _hit(1)
    euro["v5_processed_job_data"]["listed_compensation_currency"] = "EUR"
    assert hc.parse_hit(euro)["salary_min"] is None
    remote = _hit(1)
    remote["v5_processed_job_data"].update(workplace_type="Remote", formatted_workplace_location="United States")
    assert hc.parse_hit(remote)["location"] == "United States (Remote)"


def test_page_links_and_page_data():
    assert hc.page_url(LINK, 0) == LINK
    assert parse_qs(urlparse(hc.page_url(LINK + "&page=3", 2)).query)["page"] == ["2"]
    assert hc.is_search_url(LINK) and hc.is_search_url("https://hiringcafe.com/?searchState=x")
    assert not hc.is_search_url("https://example.com/?searchState=x")
    with pytest.raises(BoardError, match="Cloudflare"):
        hc.page_data("<html>Just a moment...</html>")
    with pytest.raises(BoardError, match="hiring.cafe: boom"):
        hc.page_data(_page([], ssrError="boom"))


@pytest.mark.asyncio
async def test_listing_reads_pages_until_the_last_or_enough(site):
    site.pages = {0: (200, _page([_hit(i) for i in range(3)])),
                  1: (200, _page([_hit(i) for i in range(3, 5)], last=True)),
                  2: (200, _page([_hit(9)]))}
    rows = await hc._list(None, _search(), 50)
    assert [r["ref"] for r in rows] == ["id0", "id1", "id2", "id3", "id4"]   # page 2 is past the last page
    assert len(await hc._list(None, _search(), 2)) == 2


@pytest.mark.asyncio
async def test_a_refusal_fails_the_first_page_but_keeps_earlier_pages(site):
    site.pages = {0: (403, "<html>blocked</html>")}
    with pytest.raises(BoardError, match="HTTP 403"):
        await hc._list(None, _search(), 50)
    site.pages = {0: (200, _page([_hit(1)])), 1: (429, "")}
    assert len(await hc._list(None, _search(), 50)) == 1


@pytest.mark.asyncio
async def test_a_search_without_a_hiring_cafe_link_says_so(site):
    with pytest.raises(BoardError, match="Paste a hiring.cafe search link"):
        await hc._list(None, _search(direct_url="https://example.com/jobs"), 50)


@pytest.mark.asyncio
async def test_job_text_comes_from_hiring_cafe_else_the_employer(site, monkeypatch):
    site.texts = {"id1": "<p>Own the <b>payments</b> roadmap.</p>" + "<p>More.</p>" * 50}
    row = hc.parse_hit(_hit(1))
    await hc._detail(None, row)
    assert row["description"].startswith("Own the payments roadmap.")

    async def employer(url, job=None):
        return "Employer text " * 40
    monkeypatch.setattr("backend.scraper.ats._descriptions._fetch_job_description", employer)
    row = hc.parse_hit(_hit(2))                       # hiring.cafe has no text for id2
    await hc._detail(None, row)
    assert row["description"].startswith("Employer text")


def test_require_salary_drops_rows_without_pay():
    no_pay = hc.parse_hit(_hit(1, v5_processed_job_data={"company_name": "Acme"}))
    assert hc._check(no_pay, _search(require_salary=True)) == "No salary"
    assert hc._check(no_pay, _search()) is None


def test_industries_the_link_excludes_are_dropped_on_the_results_own_label():
    link = ("https://hiringcafe.com/classic?searchState=%7B%22excludedIndustries%22%3A%5B%22Consulting+Services"
            "%22%2C%22Healthcare%22%5D%7D")
    assert hc.excluded_industries(link) == {"consulting services", "healthcare"}
    assert hc.excluded_industries(LINK) == set() and hc.excluded_industries("not a link") == set()

    def row(industry):
        data = {**_hit(1)["v5_processed_job_data"], "company_sector_and_industry": industry}
        return hc.parse_hit(_hit(1, v5_processed_job_data=data))

    assert hc._check(row("Consulting Services"), _search(direct_url=link)) == "Industry excluded: Consulting Services"
    assert hc._check(row("Information Technology"), _search(direct_url=link)) is None
    assert hc._check(row("Consulting Services"), _search()) is None     # the link excludes nothing
    assert hc._check(row(None), _search(direct_url=link)) is None        # no label: kept


@pytest.mark.asyncio
async def test_test_lists_as_many_results_as_a_run_and_reads_twenty_texts(site, test_db):
    site.pages = {p: (200, _page([_hit(p * 40 + i) for i in range(40)])) for p in range(3)}
    search = Search(name="hc", search_mode="hiring_cafe", direct_url=LINK, results_wanted=100, hours_old=0,
                    company_exclude=[])
    out = await hc.preview(search, test_db)
    assert out["raw_count"] == 100 and out["after_filter"] == 100
    assert out["details_sampled"] == job_boards.PREVIEW_DETAIL_LIMIT and "20 of 100" in out["preview_note"]
    assert test_db.query(Job).count() == 0


@pytest.mark.asyncio
async def test_a_stored_job_is_direct_with_the_employer_link_and_its_text(site, quiet, test_db):
    site.pages = {0: (200, _page([_hit(1)], last=True))}
    site.texts = {"id1": "<p>Full posting text.</p>" * 20}
    search = Search(name="hc", search_mode="hiring_cafe", direct_url=LINK, results_wanted=10, hours_old=0,
                    company_exclude=[])
    test_db.add(search)
    test_db.commit()
    res = await hc.run(search)
    assert res["error"] is None and res["source_breakdown"]["hiring_cafe"]["new"] == 1
    test_db.expire_all()
    job = test_db.query(Job).one()
    assert (job.source, job.link_kind) == ("hiring_cafe", "direct")
    assert job.url == job.apply_url == "https://job-boards.greenhouse.io/acme/jobs/1001"
    assert job.description.startswith("Full posting text.")
    assert (job.salary_min, job.salary_max, job.salary_source) == (150000, 190000, "posting")
    assert (await hc.run(search))["new_jobs"] == 0           # the second run knows it


def test_config_error_needs_the_link():
    assert M.config_error(Search(search_mode="hiring_cafe")) is not None
    assert M.config_error(Search(search_mode="hiring_cafe", direct_url=LINK)) is None
