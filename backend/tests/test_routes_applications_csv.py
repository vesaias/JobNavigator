"""Tests for GET /api/applications/export.csv."""
import csv
import io
import uuid
from datetime import date, datetime, timezone

import pytest

from backend.api.routes_applications import CSV_COLUMNS
from backend.models.db import Application, Interview, Job, Setting


@pytest.fixture(autouse=True)
def _first_run(test_db):
    """Empty dashboard_api_key row → the auth middleware runs in first-run mode."""
    test_db.add(Setting(key="dashboard_api_key", value=""))
    test_db.commit()


def _make_app(test_db, title="Role", company="Acme", status="applied", day=1, job=None, **fields):
    row = Job(external_id=uuid.uuid4().hex, company=company, title=title,
              url=f"https://example.com/{uuid.uuid4().hex}", status="applied", **(job or {}))
    test_db.add(row)
    test_db.flush()
    app = Application(job_id=row.id, status=status, status_transitions=[],
                      applied_at=datetime(2026, 9, day, tzinfo=timezone.utc), **fields)
    test_db.add(app)
    test_db.commit()
    return app


def _export(api_client, **params):
    resp = api_client.get("/api/applications/export.csv", params=params)
    assert resp.status_code == 200, resp.text
    return resp, list(csv.DictReader(io.StringIO(resp.content.decode("utf-8-sig"))))


def test_export_headers_and_empty_list(api_client):
    resp, rows = _export(api_client)
    assert resp.headers["content-type"].startswith("text/csv")
    assert 'attachment; filename="jobnavigator-applications-' in resp.headers["content-disposition"]
    assert resp.content.startswith(b"\xef\xbb\xbf")   # Excel needs the mark to read UTF-8
    assert resp.content.decode("utf-8-sig").strip() == ",".join(CSV_COLUMNS)
    assert rows == []


def test_export_writes_every_field_newest_first(api_client, test_db):
    _make_app(test_db, title="Older", day=1)
    app = _make_app(test_db, title="Développeur, Backend", company='Société "Nord"', status="interview", day=5,
                    job={"location": "Paris", "salary_min": 50000, "salary_max": 60000,
                         "apply_url": "https://careers.nord.example/1"},
                    notes="Line one\nLine two", next_action="Send portfolio", next_action_date=date(2026, 9, 9))
    test_db.add_all([
        Interview(application_id=app.id, what="Phone screen",
                  when_at=datetime(2026, 9, 8, 14, 0, tzinfo=timezone.utc)),
        Interview(application_id=app.id, what="Onsite"),
    ])
    test_db.commit()

    _, rows = _export(api_client)
    assert [r["title"] for r in rows] == ["Développeur, Backend", "Older"]
    row = rows[0]
    assert row["company"] == 'Société "Nord"'
    assert row["status"] == "interview"
    assert row["applied_at"].startswith("2026-09-05")
    assert (row["location"], row["salary_min"], row["salary_max"]) == ("Paris", "50000", "60000")
    assert row["url"] == "https://careers.nord.example/1"   # the employer's link, as on the screen
    assert (row["next_action"], row["next_action_date"]) == ("Send portfolio", "2026-09-09")
    assert row["notes"] == "Line one\nLine two"
    assert row["interviews"].startswith("Phone screen (2026-09-08T14:00:00")
    assert row["interviews"].endswith("; Onsite")
    assert rows[1]["interviews"] == rows[1]["notes"] == ""


@pytest.mark.parametrize("text", ["=1+1", "+1", "-1", "@SUM(A1)", "\tx"])
def test_export_never_writes_a_formula(api_client, test_db, text):
    _make_app(test_db, title=text, notes=text)
    _, rows = _export(api_client)
    assert rows[0]["title"] == rows[0]["notes"] == "'" + text


def test_export_status_filter(api_client, test_db):
    _make_app(test_db, title="A")
    _make_app(test_db, title="B", status="offer")
    _, rows = _export(api_client, status="offer")
    assert [r["title"] for r in rows] == ["B"]
    assert api_client.get("/api/applications/export.csv", params={"status": "nope"}).status_code == 400
