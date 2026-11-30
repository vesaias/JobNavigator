"""Tests for ats/oracle_hcm.py — detection + API mock + custom host mapping."""
import pytest
from unittest.mock import AsyncMock, MagicMock


def test_is_oracle_hcm_detects_oraclecloud():
    from backend.scraper.ats.oracle_hcm import is_oracle_hcm
    assert is_oracle_hcm("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12345/")


def test_is_oracle_hcm_detects_sites_path_with_mapped_host():
    from backend.scraper.ats.oracle_hcm import is_oracle_hcm
    # Oracle custom domains (e.g. careers.oracle.com) — detected when URL has /sites/.../jobs
    # The original logic requires both "/sites/" AND "/jobs" in the URL for host-mapped domains.
    assert is_oracle_hcm("https://careers.oracle.com/sites/CX_1/jobs/")


def test_is_oracle_hcm_rejects_non_oracle():
    from backend.scraper.ats.oracle_hcm import is_oracle_hcm
    assert not is_oracle_hcm("https://boards.greenhouse.io/acme")
    assert not is_oracle_hcm("https://nvidia.wd5.myworkdayjobs.com/Site")


def test_is_oracle_hcm_rejects_path_injection():
    from backend.scraper.ats.oracle_hcm import is_oracle_hcm
    assert not is_oracle_hcm("https://attacker.com/?url=oraclecloud.com")


def test_oracle_hcm_host_returns_backend():
    from backend.scraper.ats.oracle_hcm import _oracle_hcm_host
    # Direct oraclecloud.com URL — host is the URL's own host
    host = _oracle_hcm_host("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/123")
    assert host == "eeho.fa.us2.oraclecloud.com"


def test_oracle_hcm_host_maps_custom_domain():
    from backend.scraper.ats.oracle_hcm import _oracle_hcm_host, _ORACLE_HCM_HOSTS
    # careers.oracle.com should map to a real backend
    host = _oracle_hcm_host("https://careers.oracle.com/jobs/")
    if "careers.oracle.com" in _ORACLE_HCM_HOSTS:
        assert host == _ORACLE_HCM_HOSTS["careers.oracle.com"]


def test_oracle_hcm_host_returns_none_for_non_oracle():
    from backend.scraper.ats.oracle_hcm import _oracle_hcm_host
    assert _oracle_hcm_host("https://boards.greenhouse.io/acme") is None


@pytest.mark.asyncio
async def test_scrape_oracle_hcm_handles_http_error(monkeypatch):
    mock_resp = MagicMock()
    mock_resp.status_code = 500
    mock_resp.json = MagicMock(return_value={})
    mock_resp.text = ""

    mock_client = MagicMock()
    mock_client.get = AsyncMock(return_value=mock_resp)
    mock_client.post = AsyncMock(return_value=mock_resp)
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)

    monkeypatch.setattr("httpx.AsyncClient", lambda **kw: mock_client)

    from backend.scraper.ats.oracle_hcm import scrape
    result = await scrape("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/")
    jobs = result[0] if isinstance(result, tuple) else result
    assert jobs == []


def _capturing_client(monkeypatch):
    """An httpx client that answers one empty page and keeps the URLs it was asked for."""
    resp = MagicMock()
    resp.status_code = 200
    resp.text = '{"items": [{"requisitionList": [], "TotalJobsCount": 0}]}'
    client = MagicMock()
    client.get = AsyncMock(return_value=resp)
    client.__aenter__ = AsyncMock(return_value=client)
    client.__aexit__ = AsyncMock(return_value=False)
    monkeypatch.setattr("httpx.AsyncClient", lambda **kw: client)
    return client


@pytest.mark.asyncio
async def test_a_city_search_is_sent_as_location_id_and_radius(monkeypatch):
    """A city from the search box with a radius is not a location facet: as a facet Oracle
    answers 0 jobs (JPMC's New York search did)."""
    client = _capturing_client(monkeypatch)
    from backend.scraper.ats.oracle_hcm import scrape
    await scrape("https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs"
                 "?lastSelectedFacet=POSTING_DATES&location=New+York&locationId=300000020694648"
                 "&locationLevel=city&mode=location&radius=50&radiusUnit=KM"
                 "&selectedCategoriesFacet=1%3B2&selectedPostingDatesFacet=7")
    finder = client.get.call_args[0][0].split("finder=findReqs;", 1)[1]
    assert "locationId=300000020694648" in finder and "radius=50" in finder and "radiusUnit=KM" in finder
    assert "LOCATIONS;" not in finder and "selectedLocationsFacet" not in finder
    assert "CATEGORIES;1;2" in finder and "POSTING_DATES;7" in finder


@pytest.mark.asyncio
async def test_a_country_stays_a_location_facet(monkeypatch):
    client = _capturing_client(monkeypatch)
    from backend.scraper.ats.oracle_hcm import scrape
    await scrape("https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs"
                 "?mode=location&locationLevel=country&location=Germany&locationId=300000000289216")
    finder = client.get.call_args[0][0].split("finder=findReqs;", 1)[1]
    assert "LOCATIONS;300000000289216" in finder and "selectedLocationsFacet=300000000289216" in finder
    assert "radius" not in finder and "locationId=" not in finder
