"""feed-triage-paging — scrolling after triage reaches every job, and never brings a triaged one back.

The feed used to page from the number of rows it had fetched. Rows that leave the view
(skip, apply, ...) are taken off the list, and the server's list shrinks by the same rows,
so every later page started one job too far per triaged row: skipping 30 jobs hid the next
30 and ended the list early. It now pages from the rows it holds and keeps the rows that
left out of later pages (a page asked for before their PATCH lands still has them).

The job list is SIMULATED in the browser (page.route): /api/jobs answers from 200 in-memory
New jobs ordered like routes_jobs.list_jobs, PATCH /api/jobs/<id> writes there, every other
write is refused. Nothing on the install changes.
"""
import json
import re
import threading
import time
from urllib.parse import parse_qs, urlparse

from _suite import case
import _common as C
import h

N = 200
SCROLL_JS = "() => { const el = document.querySelector('[data-row]').closest('.v2-scroll'); el.scrollTop = el.scrollHeight }"
TITLES_JS = "() => [...document.querySelectorAll('[data-row]')].map(e => (e.innerText.match(/Job \\d{3}/) || [''])[0])"


class FakeJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.patch_delay = 0.0
        self.jobs = {}
        for i in range(N):
            jid = f"00000000-0000-4000-8000-{i:012d}"
            self.jobs[jid] = {"id": jid, "title": f"Job {i:03d}", "company": f"Co {i % 17}", "status": "new",
                              "discovered_at": f"2026-12-05T{23 - i // 60:02d}:{59 - i % 60:02d}:00+00:00",
                              "url": f"https://example.com/{i}", "location": "Remote", "source": "jobspy",
                              "cv_scores": {}, "best_cv_score": float((i * 37) % 100), "link_kind": "direct",
                              "saved": False}

    def titles(self, status="new"):
        with self.lock:
            return {j["title"] for j in self.jobs.values() if j["status"] == status}

    def listing(self, qs):
        status = (qs.get("status") or [""])[0]
        off, lim = int((qs.get("offset") or ["0"])[0]), int((qs.get("limit") or ["50"])[0])
        with self.lock:
            rows = [dict(j) for j in self.jobs.values() if not status or j["status"] in status.split(",")]
        rows.sort(key=lambda j: j["id"])
        if (qs.get("sort_by") or ["date"])[0] == "score":
            rows.sort(key=lambda j: -(j["best_cv_score"] or -1))
        else:
            rows.sort(key=lambda j: j["discovered_at"], reverse=True)
        time.sleep(0.15)
        return {"jobs": rows[off:off + lim], "total": len(rows)}

    def route(self, route, request):
        u = urlparse(request.url)
        reply = lambda body: route.fulfill(status=200, content_type="application/json", body=json.dumps(body))  # noqa: E731
        if u.path == "/api/jobs" and request.method == "GET":
            return reply(self.listing(parse_qs(u.query)))
        m = re.fullmatch(r"/api/jobs/([0-9a-f-]{36})", u.path)
        if m and m.group(1) in self.jobs:
            if request.method == "PATCH":
                if self.patch_delay:
                    time.sleep(self.patch_delay)
                with self.lock:
                    self.jobs[m.group(1)].update(json.loads(request.post_data or "{}"))
            with self.lock:
                row = dict(self.jobs[m.group(1)])
            # answered outside the lock: fulfil() serves other routed requests on this thread
            return reply(row)
        if re.match(r"/api/jobs/[0-9a-f-]{36}/", u.path):
            return route.fulfill(status=404, content_type="application/json", body="{}")
        if request.method != "GET":
            return reply({})
        return route.continue_()


def scroll_to_end(pg, rounds=40):
    last = -1
    for _ in range(rounds):
        pg.evaluate(SCROLL_JS)
        pg.wait_for_timeout(700)
        n = pg.locator('[data-row]').count()
        if n == last:
            break
        last = n
    return pg.evaluate(TITLES_JS)


def check(c, label, got, expect):
    c.eq(f'{label}: no row twice', len(got) - len(set(got)), 0)
    c.eq(f'{label}: missing jobs', sorted(expect - set(got))[:10], [])
    c.eq(f'{label}: rows that left the view', sorted(set(got) - expect)[:10], [])


@case('feed-triage-paging')
def _feed_triage_paging(c):
    with h.browser() as b:
        pg = C.mpage(b, extra={'v2_feed_filters': json.dumps({'status': ['new']}), 'v2_feed_sort': 'score'})
        try:
            fake = FakeJobs()
            pg.route('**/api/**', lambda r, q: fake.route(r, q))
            C.go(pg, '/feed')
            pg.wait_for_selector('[data-row]', timeout=15000)
            pg.click("[data-row='0']")
            for _ in range(30):
                pg.keyboard.press('x')
                pg.wait_for_timeout(120)
            pg.wait_for_timeout(800)
            check(c, 'skip 30 then scroll', scroll_to_end(pg), fake.titles())

            fake = FakeJobs()
            fake.patch_delay = 1.2
            C.go(pg, '/feed')
            pg.wait_for_selector('[data-row]', timeout=15000)
            pg.click("[data-row='0']")
            for _ in range(12):
                pg.keyboard.press('x')
                pg.wait_for_timeout(60)
                pg.evaluate(SCROLL_JS)
            pg.wait_for_timeout(3000)
            fake.patch_delay = 0
            check(c, 'skip with a slow PATCH while scrolling', scroll_to_end(pg), fake.titles())
        finally:
            pg.context.close()
