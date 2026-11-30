"""Oracle HCM job texts carry the site's own fields: JPMorgan Chase puts the pay in a
"Base Pay/Salary" field outside the description, so it was never read and the job kept an
H-1B estimate."""
import json

import pytest

from backend.analyzer.salary_extractor import extract_salary
from backend.scraper.ats import _descriptions as d

URL = "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/210812889"


class _Resp:
    def __init__(self, url, text):
        self.url, self.status_code, self.text = url, 200, text


def _fake_api(monkeypatch, item):
    class Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url):
            return _Resp(url, json.dumps({"items": [item]}))
    monkeypatch.setattr(d.httpx, "AsyncClient", Client)


@pytest.mark.asyncio
async def test_the_pay_field_follows_the_description_and_is_read_as_posting_pay(monkeypatch):
    _fake_api(monkeypatch, {
        "ExternalDescriptionStr": "<p>Wealth Management, with client assets of $2.8 trillion.</p>",
        "requisitionFlexFields": [{"Prompt": "Base Pay/Salary", "Value": "New York,NY $150,000.00-$285,000.00"},
                                  {"Prompt": "Empty", "Value": None}, "junk"],
    })
    text = await d._fetch_description_ats(URL)
    assert text.startswith("Wealth Management")
    assert text.endswith("Base Pay/Salary: New York,NY $150,000.00-$285,000.00")
    assert "Empty" not in text
    assert extract_salary(text, h1b_median_salary=140000) == {
        "salary_min": 150000, "salary_max": 285000, "salary_source": "posting"}


@pytest.mark.asyncio
async def test_a_posting_without_fields_reads_as_before(monkeypatch):
    _fake_api(monkeypatch, {"ExternalDescriptionStr": "<p>Build payments.</p>"})
    assert await d._fetch_description_ats(URL) == "Build payments."
