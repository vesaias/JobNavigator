"""Google Careers job pages: the posting is read from the page's ds:0 data block, not from the page text,
which opens with the search results list."""
import json

import pytest

from backend.scraper.ats import google as g

URL = "https://www.google.com/about/careers/applications/jobs/results/132090068096426694-senior-product-manager"


def _record(job_id="132090068096426694"):
    rec = [None] * 21
    rec[0], rec[1] = job_id, "Senior Product Manager"
    rec[3] = [None, "<ul>\n<li>Lead the product strategy for digital identity credentials.<br></li>\n</ul>"]
    rec[4] = [None, "<h3>Minimum qualifications:</h3><ul>\n<li>8 years of experience in product management.<br></li>"
                    "</ul><br><h3>Preferred qualifications:</h3><ul>\n<li>Master's degree.<br></li></ul>"]
    rec[10] = [None, "<p>At Google, we put our users first.</p>The US base salary range for this full-time "
                     "position is $183,000-$271,000."]
    return rec


def _page(record, noise="Networking Silicon Architect, Google Cloud Haifa, Israel " * 60):
    data = json.dumps([record, None])
    return (f"<html><body><ul>{noise}</ul><script class=\"ds:0\" nonce=\"x\">AF_initDataCallback("
            f"{{key: 'ds:0', hash: '1', data:{data}, sideChannel: {{}}}});</script></body></html>")


def test_job_id_only_for_job_pages():
    assert g.google_job_id(URL) == "132090068096426694"
    assert g.google_job_id(URL + "?location=Germany") == "132090068096426694"
    assert g.google_job_id("https://www.google.com/about/careers/applications/jobs/results?q=pm") is None
    assert g.google_job_id("https://evil.example/about/careers/applications/jobs/results/123") is None


def test_reads_the_posting_sections_in_page_order_without_the_results_list():
    text = g.description_from_page(_page(_record()), "132090068096426694")
    assert "Networking Silicon Architect" not in text
    q, about, resp = (text.index("Minimum qualifications"), text.index("About the job"),
                      text.index("Responsibilities"))
    assert q < about < resp
    assert "Preferred qualifications" in text and "Master's degree." in text
    assert "digital identity credentials" in text and "$183,000-$271,000" in text
    assert "<li>" not in text and "<br>" not in text


@pytest.mark.parametrize("html", [
    "<html>no data block</html>",
    "<script>AF_initDataCallback({key: 'ds:0', hash: '1', data:[not json], sideChannel: {}});</script>",
])
def test_missing_or_broken_data_gives_none(html):
    assert g.description_from_page(html, "1") is None


def test_a_record_for_another_job_gives_none():
    assert g.description_from_page(_page(_record("999")), "132090068096426694") is None


@pytest.mark.asyncio
async def test_description_fetch_uses_the_google_reader(monkeypatch):
    import backend.scraper._shared.url_safety as us
    from backend.scraper.ats import _descriptions as d

    class Resp:
        status_code = 200
        text = _page(_record())

    async def fake_get(url, **kw):
        return Resp()

    async def public(url):
        return None
    monkeypatch.setattr(us, "safe_get", fake_get)
    monkeypatch.setattr(us, "assert_public_http_url_async", public)
    text = await d._fetch_job_description(URL)
    assert text.startswith("Minimum qualifications") and "Responsibilities" in text
