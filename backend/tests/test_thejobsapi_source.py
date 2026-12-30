"""The Jobs API feed, direct links and repeat searches. No network."""
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.models.db import Job, Search
from backend.scraper import search_modes
from backend.scraper._shared import job_boards
from backend.scraper.sources import thejobsapi as feed


def _search():
    return Search(name="US jobs", search_mode="thejobsapi", search_term="engineer", hours_old=0,
                  results_wanted=10, company_exclude=[])


def _job(i=1, **kwargs):
    return dict(title="Software Engineer", organization="Acme", description_text="Build tools",
                url=f"https://job-boards.greenhouse.io/acme/jobs/{i}", **kwargs)


def test_feed_fields():
    job = _job(salary=dict(min=90000, max=120000, currency="USD", period="YEAR"),
               locations=[{"label": "Boston, MA"}, {"label": "New York, NY"}],
               work_arrangement="hybrid")
    row = feed._row(job)
    assert (row["salary_min"], row["salary_max"]) == (90000, 120000)
    assert row["location"] == "Boston, MA; New York, NY"
    assert row["arrangement"] == "hybrid"
    job["salary"]["period"] = "WEEK"
    assert feed._row(job)["salary_min"] is None
    assert feed._row(_job(remote=False))["arrangement"] is None


@pytest.mark.asyncio
async def test_feed_pages_past_old_and_incomplete_jobs(monkeypatch):
    monkeypatch.setattr(feed.asyncio, "sleep", AsyncMock())
    seen = []

    def respond(req):
        seen.append(dict(req.url.params))
        if len(seen) == 1:
            return httpx.Response(200, json={"jobs": [{}, _job(posted_at="2000-01-01T00:00:00Z")],
                                             "next_cursor": "day.100"})
        return httpx.Response(200, json={"jobs": [_job(2), _job(3)], "next_cursor": "day.200"})

    search = _search()
    search.hours_old = 24
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        rows = await feed._list(client, search, 1)
    assert [r["url"] for r in rows] == [_job(2)["url"]]
    assert seen == [{"title": "engineer", "limit": "100"}, {**seen[0], "cursor": "day.100"}]


@pytest.mark.asyncio
async def test_feed_error_is_not_an_empty_search():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda req: httpx.Response(429))) as client:
        with pytest.raises(job_boards.BoardError, match="HTTP 429"):
            await feed._list(client, _search(), 10)


@pytest.mark.asyncio
async def test_preview_and_repeat_run(test_db, monkeypatch):
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json={"jobs": [_job(), _job()]}))
    monkeypatch.setattr(job_boards, "http_client", lambda mounts=None: httpx.AsyncClient(transport=transport))
    monkeypatch.setattr(job_boards, "analyze_inline", AsyncMock())
    monkeypatch.setattr("backend.activity.log_activity", lambda *a, **k: None)
    search = _search()
    assert search_modes.config_error(search) is None
    test_db.add(search)
    test_db.commit()
    preview = await feed.preview(search, test_db)
    assert len(preview["jobs"]) == 1
    assert test_db.query(Job).count() == 0
    for expected in (1, 0):
        result = await feed.run(search)
        assert result["error"] is None
        assert result["source_breakdown"]["thejobsapi"]["new"] == expected
    test_db.expire_all()
    job = test_db.query(Job).one()
    assert (job.source, job.url, job.link_kind) == ("thejobsapi", _job()["url"], "direct")
