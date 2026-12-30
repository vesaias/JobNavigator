"""Title searches against The Jobs API's daily US feed. Each result links to the original posting."""
import asyncio

import httpx

from backend.analyzer.work_arrangement import HYBRID, ONSITE, REMOTE
from backend.models.db import Search
from backend.scraper._shared import job_boards
from backend.scraper._shared.job_boards import Board, BoardError, annual_usd, make_row, term_of, too_old

_FEED = "https://api.thejobsapi.com/v1/demo/jobs"
_PAGE = 100
_MAX_PAGES = 5  # 500 postings in the daily feed


def _row(job: dict) -> dict:
    salary = job.get("salary") or {}
    period = "ANNUAL" if salary.get("period") == "YEAR" else salary.get("period")
    lo, hi = annual_usd(salary.get("min"), salary.get("max"), period, salary.get("currency"))
    places = [p["label"] for p in job.get("locations") or [] if p.get("label")]
    arrangement = job.get("work_arrangement")
    if arrangement not in (REMOTE, HYBRID, ONSITE):
        arrangement = REMOTE if job.get("remote") is True else None
    return make_row(
        title=job.get("title"), company=job.get("organization") or "", url=job.get("url") or "",
        location="; ".join(dict.fromkeys(places)), description=job.get("description_text") or "",
        salary_min=lo, salary_max=hi, arrangement=arrangement, posted=job.get("posted_at"))


async def _list(client: httpx.AsyncClient, search: Search, limit: int) -> list:
    params = {"title": term_of(search), "limit": _PAGE}
    rows = []
    for page in range(_MAX_PAGES):
        if page:
            await asyncio.sleep(1)
        resp = await client.get(_FEED, params=params)
        if resp.status_code >= 400:
            raise BoardError(f"HTTP {resp.status_code} from The Jobs API")
        data = resp.json()
        if not isinstance(data, dict) or not isinstance(data.get("jobs"), list):
            raise BoardError("Missing jobs list from The Jobs API")
        for job in data["jobs"]:
            row = _row(job)
            if row["title"] and row["url"].startswith(("https://", "http://")) and not too_old(row, search.hours_old):
                rows.append(row)
                if len(rows) >= limit:
                    return rows
        cursor = data.get("next_cursor")
        if not cursor or cursor == params.get("cursor"):
            break
        params["cursor"] = cursor
    return rows


BOARDS = {"thejobsapi": Board("The Jobs API", _list)}


async def run(search: Search) -> dict:
    return await job_boards.run(search, BOARDS)


async def preview(search: Search, db) -> dict:
    return await job_boards.preview(search, db, BOARDS)
