"""MCP server at /api/mcp: the tool list, the read tools, and the auth of a tool call
(install password and account are the caller's, checked by the same middleware)."""
import json

from backend.tests.r4_support import ACT_AS, API_KEY, _no_outbound, client, make_job  # noqa: F401 — fixtures

MCP = "/api/mcp"
_ACCEPT = {"Accept": "application/json, text/event-stream"}


def _rpc(c, method, params=None, **headers):
    return c.post(MCP, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
                  headers={**_ACCEPT, **headers})


def _call(c, tool, args=None, **headers):
    resp = _rpc(c, "tools/call", {"name": tool, "arguments": args or {}}, **headers)
    assert resp.status_code == 200, resp.text
    return resp.json()["result"]


def _data(result):
    assert not result.get("isError"), result
    return json.loads(result["content"][0]["text"])


def _member(db):
    import backend.models.db as db_mod
    member = db_mod.Account(name="Member", role="member", color=db_mod.ACCOUNT_COLORS[1])
    db.add(member)
    db.commit()
    return member


def test_initialize_handshake(client):
    resp = _rpc(client, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                       "clientInfo": {"name": "test", "version": "0"}})
    assert resp.status_code == 200, resp.text
    result = resp.json()["result"]
    assert result["serverInfo"]["name"] == "JobNavigator"
    assert "tools" in result["capabilities"]


WRITE_TOOLS = {"update_jobs", "mark_job_applied", "tailor_resume", "generate_cover_letter",
               "generate_for_jobs", "stop_batch", "delete_application", "check_job_open",
               "update_resume", "update_cover_letter", "create_search", "update_search",
               "run_search", "update_base_resume", "create_base_resume", "copy_resume_for_job",
               "delete_resume", "get_upload_link", "update_persona", "import_persona_from_resume",
               "delete_cover_letter", "update_application", "add_interview", "update_interview",
               "delete_interview", "add_job", "score_job", "delete_search", "create_company",
               "update_company", "delete_company", "scrape_company"}


def _tools(c):
    return _rpc(c, "tools/list").json()["result"]["tools"]


def test_tool_list_marks_the_write_tools(client):
    tools = _tools(client)
    names = {t["name"] for t in tools}
    assert {"get_stats", "list_jobs", "get_job", "list_searches",
            "list_applications", "list_scheduled_jobs", "list_active_runs",
            "list_run_history", "get_scrape_log", "list_failing_sources",
            "get_activity_log", "list_runners", "list_in_flight", "get_run",
            "list_resumes", "list_cover_letters", "get_resume", "get_cover_letter",
            "get_persona", "get_batch", "get_pdf_link", "get_interview_prep", "list_companies"} | WRITE_TOOLS == names
    assert {t["name"] for t in tools if not t["annotations"]["readOnlyHint"]} == WRITE_TOOLS
    # The request context is not a tool argument.
    assert all("ctx" not in t["inputSchema"].get("properties", {}) for t in tools)


def test_every_read_tool_reaches_its_endpoint(client, test_db):
    from backend.models.db import JobRun
    job = make_job(test_db)
    run = JobRun(job_type="tailor_resume", trigger="manual", status="failed", error="runner lost")
    test_db.add(run)
    test_db.commit()
    from backend.models.db import CoverLetter, Resume
    resume = Resume(name="Base", is_base=True, json_data={"summary": "s"})
    test_db.add(resume)
    test_db.commit()
    letter = CoverLetter(name="Letter", job_id=job.id, resume_id=resume.id, json_data={"paragraphs": ["p"]})
    test_db.add(letter)
    test_db.commit()
    batch = JobRun(job_type="generate_batch", trigger="manual", status="completed",
                   meta={"jobs": {str(job.id): {"state": "done"}}})
    test_db.add(batch)
    from backend.models.db import Application
    application = Application(job_id=job.id)
    test_db.add(application)
    test_db.commit()
    args = {"get_job": {"job_id": str(job.id)}, "get_run": {"run_id": str(run.id)},
            "get_resume": {"resume_id": str(resume.id)},
            "get_cover_letter": {"cover_letter_id": str(letter.id)},
            "get_batch": {"batch_id": str(batch.id)},
            "get_pdf_link": {"resume_id": str(resume.id)},
            "get_interview_prep": {"application_id": str(application.id)}}
    for tool in (t["name"] for t in _tools(client) if t["name"] not in WRITE_TOOLS):
        _data(_call(client, tool, args.get(tool)))
    assert _data(_call(client, "get_run", args["get_run"]))["error"] == "runner lost"


def test_update_jobs_returns_the_previous_values(client, test_db):
    from backend.models.db import Job
    a, b = make_job(test_db), make_job(test_db, status="saved")
    out = _data(_call(client, "update_jobs", {"job_ids": [str(a.id), str(b.id)], "status": "skip"}))
    assert out["updated"] == 2
    assert out["previous"] == {str(a.id): {"status": "new"}, str(b.id): {"status": "saved"}}
    test_db.expire_all()
    assert {test_db.get(Job, a.id).status, test_db.get(Job, b.id).status} == {"skip"}


def test_update_jobs_needs_a_field(client, test_db):
    job = make_job(test_db)
    assert _call(client, "update_jobs", {"job_ids": [str(job.id)]})["isError"]


def test_batch_tools_reach_their_endpoints(client, test_db):
    from backend.models.db import JobRun
    job = make_job(test_db)
    batch = JobRun(job_type="generate_batch", trigger="manual", status="completed",
                   meta={"jobs": {str(job.id): {"state": "failed", "step": "tailoring", "error": "x"}}})
    test_db.add(batch)
    test_db.commit()
    counts_only = _data(_call(client, "get_batch", {"batch_id": str(batch.id)}))
    assert counts_only["counts"]["failed"] == 1 and counts_only["jobs"] == {}
    failed = _data(_call(client, "get_batch", {"batch_id": str(batch.id), "state": "failed"}))
    assert list(failed["jobs"]) == [str(job.id)]
    # No LLM here: the endpoint's own checks prove that the POST arrived.
    missing = "00000000-0000-0000-0000-000000000000"
    start = _call(client, "generate_for_jobs", {"job_ids": [str(job.id)], "base_resume_id": missing})
    assert start["isError"] and "404" in start["content"][0]["text"]
    start = _call(client, "generate_for_jobs", {"job_ids": [str(job.id)], "base_resume_id": missing,
                                                "only_missing": True})
    assert start["isError"] and "404" in start["content"][0]["text"]
    stop = _call(client, "stop_batch", {"batch_id": str(batch.id)})
    assert stop["isError"] and "409" in stop["content"][0]["text"]


def test_mark_job_applied_creates_the_application(client, test_db):
    from backend.models.db import Application
    job = make_job(test_db)
    out = _data(_call(client, "mark_job_applied", {"job_id": str(job.id)}))
    assert out["status"] == "applied" and out["created_application_id"]
    assert test_db.query(Application).filter(Application.job_id == job.id).count() == 1


def test_run_tools_post_to_their_endpoints(client, test_db):
    """No LLM here: an unknown resume proves that the POST reached the endpoint's checks."""
    job = make_job(test_db, description="text")
    missing = "00000000-0000-0000-0000-000000000000"
    for tool, key in (("tailor_resume", "base_resume_id"), ("generate_cover_letter", "resume_id")):
        result = _call(client, tool, {key: missing, "job_id": str(job.id)})
        assert result["isError"] and "404" in result["content"][0]["text"], result


def test_list_jobs_filters_and_is_brief(client, test_db):
    make_job(test_db, title="Art Director", company="Acme", description="x" * 5000)
    make_job(test_db, title="Illustrator", company="Globex")
    out = _data(_call(client, "list_jobs", {"title_search": "art dir"}))
    assert out["total"] == 1
    assert out["jobs"][0]["title"] == "Art Director"
    assert "description" not in out["jobs"][0]


def test_list_jobs_triages_by_where_the_application_goes(client, test_db):
    make_job(test_db, company="Acme", url="https://job-boards.greenhouse.io/acme/jobs/4012345")
    make_job(test_db, company="Beta", url="https://cognizant.taleo.net/careersection/x/jobdetail.ftl?job=001")
    shut = make_job(test_db, company="Gamma", url="https://jobs.ashbyhq.com/gamma/1cafb489-9cae-4417-b272-832617484de0")
    shut.open_state = "closed"
    test_db.commit()
    out = _data(_call(client, "list_jobs", {"needs_account": False, "open_state": "open",
                                            "fields": "company,apply_ats,needs_account,open_state"}))
    assert out["jobs"] == [{"company": "Acme", "apply_ats": "greenhouse", "needs_account": False, "open_state": None}]
    out = _data(_call(client, "list_jobs", {"apply_ats": "taleo", "fields": "company"}))
    assert out["jobs"] == [{"company": "Beta"}]


def test_get_job_has_description(client, test_db):
    job = make_job(test_db, description="full text")
    assert _data(_call(client, "get_job", {"job_id": str(job.id)}))["description"] == "full text"


def test_api_error_is_a_tool_error(client):
    result = _call(client, "get_job", {"job_id": "00000000-0000-0000-0000-000000000000"})
    assert result["isError"]
    assert "404" in result["content"][0]["text"]


def test_wrong_install_password_is_refused(client):
    assert _rpc(client, "tools/list", **{"X-API-Key": "wrong"}).status_code == 401


def test_tool_call_is_scoped_to_the_token_account(client, test_db):
    from backend.accounts.context import use_account
    make_job(test_db, title="Owner job")
    member = _member(test_db)
    with use_account(member.id):
        make_job(test_db, title="Member job")

    as_member = _data(_call(client, "list_jobs", **{ACT_AS: str(member.id)}))
    assert [j["title"] for j in as_member["jobs"]] == ["Member job"]
    as_owner = _data(_call(client, "list_jobs"))
    assert [j["title"] for j in as_owner["jobs"]] == ["Owner job"]


def test_browser_session_cookies_reach_the_tool(client, test_db):
    """A client that is let in by its cookies (no API headers) gets the same account in the tool."""
    from backend.accounts.context import use_account
    make_job(test_db, title="Owner job")
    member = _member(test_db)
    with use_account(member.id):
        make_job(test_db, title="Member job")
    client.headers.pop("X-API-Key")
    client.headers.pop(ACT_AS)
    assert client.post("/api/auth/set-session", json={"api_key": API_KEY}).status_code == 200
    assert client.post("/api/auth/switch", json={"account_id": str(member.id)}).status_code == 200
    out = _data(_call(client, "list_jobs"))
    assert [j["title"] for j in out["jobs"]] == ["Member job"]


def test_two_accounts_need_a_token(client, test_db):
    _member(test_db)
    resp = _rpc(client, "tools/list", **{ACT_AS: ""})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "account_required"}


def test_not_started_without_lifespan(test_db):
    from fastapi.testclient import TestClient
    from backend.main import app
    from backend.models.db import Setting
    # A keyed request, so an install whose .env sets a dashboard key answers 503, not 401.
    test_db.add(Setting(key="dashboard_api_key", value=API_KEY))
    test_db.commit()
    resp = TestClient(app).post(MCP, json={}, headers={**_ACCEPT, "X-API-Key": API_KEY})  # no `with`: no lifespan
    assert resp.status_code == 503


def test_delete_application_releases_the_job(client, test_db):
    from backend.models.db import Application, Job
    job = make_job(test_db)
    app_id = _data(_call(client, "mark_job_applied", {"job_id": str(job.id)}))["created_application_id"]
    assert _data(_call(client, "delete_application", {"application_id": app_id})) == {"deleted": True}
    test_db.expire_all()
    assert test_db.query(Application).filter(Application.job_id == job.id).count() == 0
    assert test_db.get(Job, job.id).status == "saved"


def test_check_job_open_stores_the_answer(client, test_db, monkeypatch):
    import backend.scraper._shared.still_open as still_open

    async def _closed(url, fetch=None):
        return still_open.CLOSED, "page says closed"
    monkeypatch.setattr(still_open, "check_link", _closed)
    job = make_job(test_db)
    out = _data(_call(client, "check_job_open", {"job_id": str(job.id)}))
    assert out["open_state"] == "closed" and out["open_reason"] == "page says closed"
    assert {"apply_ats", "needs_account", "needs_linkedin_session", "apply_link", "apply_reason"} <= out.keys()
    assert out["apply_ats"] == "company_site" and out["apply_link"] == job.url
    tool = next(t for t in _tools(client) if t["name"] == "check_job_open")
    assert tool["annotations"]["openWorldHint"] is True


def _documents(db, job):
    from backend.models.db import CoverLetter, Resume
    base = Resume(name="Base", is_base=True, json_data={"summary": "base"})
    db.add(base)
    db.commit()
    tailored = Resume(name="Tailored", is_base=False, parent_id=base.id, job_id=job.id,
                      json_data={"summary": "12 years"})
    db.add(tailored)
    db.commit()
    letter = CoverLetter(name="Letter", job_id=job.id, resume_id=tailored.id,
                         json_data={"greeting": "Dear Hiring Manager,", "paragraphs": ["p"]})
    db.add(letter)
    db.commit()
    return base, tailored, letter


def test_update_resume_changes_a_tailored_copy_only(client, test_db):
    from backend.models.db import Resume
    base, tailored, _ = _documents(test_db, make_job(test_db))
    out = _data(_call(client, "update_resume", {"resume_id": str(tailored.id),
                                                "json_data": {"summary": "8 years"}}))
    assert out["json_data"] == {"summary": "8 years"}
    refused = _call(client, "update_resume", {"resume_id": str(base.id), "json_data": {"summary": "x"}})
    assert refused["isError"] and "base resume" in refused["content"][0]["text"]
    assert _call(client, "update_resume", {"resume_id": str(tailored.id)})["isError"]
    test_db.expire_all()
    assert test_db.get(Resume, base.id).json_data == {"summary": "base"}


def test_update_cover_letter_replaces_the_text(client, test_db):
    _, _, letter = _documents(test_db, make_job(test_db))
    new = {"greeting": "Dear Ms. Smith,", "paragraphs": ["q"]}
    out = _data(_call(client, "update_cover_letter", {"cover_letter_id": str(letter.id), "json_data": new}))
    assert out["json_data"] == new
    assert _call(client, "update_cover_letter", {"cover_letter_id": str(letter.id)})["isError"]


def test_search_tools_reach_their_endpoints(client):
    created = _data(_call(client, "create_search", {"search": {
        "name": "Illustrator", "search_mode": "creative", "search_term": "illustrator"}}))
    assert created["search_mode"] == "creative"
    updated = _data(_call(client, "update_search", {"search_id": created["id"],
                                                    "updates": {"active": False}}))
    assert updated["active"] is False
    bad = _call(client, "create_search", {"search": {"name": "x", "search_mode": "nope"}})
    assert bad["isError"] and "400" in bad["content"][0]["text"]
    missing = _call(client, "run_search", {"search_id": "00000000-0000-0000-0000-000000000000"})
    assert missing["isError"] and "404" in missing["content"][0]["text"]


def test_pdf_link_opens_one_pdf_without_secrets(client, test_db, monkeypatch):
    import backend.api.routes_resumes as routes_resumes
    from backend.accounts import auth as acct_auth
    from backend.accounts.context import use_account

    async def _pdf(html, **options):
        return b"%PDF-1.4 /Type /Page"
    monkeypatch.setattr(routes_resumes, "_render_pdf", _pdf)
    _, tailored, letter = _documents(test_db, make_job(test_db))
    member = _member(test_db)
    with use_account(member.id):
        _, foreign, _ = _documents(test_db, make_job(test_db))

    link = _data(_call(client, "get_pdf_link", {"resume_id": str(tailored.id)}))
    assert link["expires_in"] == 300
    assert link["url"] == "http://testserver" + link["path"]
    token = link["path"].split("?link=")[1]
    other = _data(_call(client, "get_pdf_link", {"cover_letter_id": str(letter.id)}))
    assert other["path"].startswith(f"/api/cover-letters/{letter.id}/pdf?link=")
    assert _call(client, "get_pdf_link", {"resume_id": str(foreign.id)})["isError"]
    assert _call(client, "get_pdf_link")["isError"]

    client.headers.pop("X-API-Key")
    client.headers.pop(ACT_AS)
    resp = client.get(link["path"])
    assert resp.status_code == 200 and resp.content.startswith(b"%PDF")
    # The link opens its own path only, for GET only, and not after 5 minutes.
    assert client.get(f"/api/resumes/{foreign.id}/pdf?link={token}").status_code == 401
    assert client.get(f"/api/resumes/{tailored.id}?link={token}").status_code == 401
    assert client.patch(link["path"], json={"name": "x"}).status_code == 401
    assert client.get(link["path"][:-3] + "abc").status_code == 401
    now = acct_auth._now()
    monkeypatch.setattr(acct_auth, "_now", lambda: now + 301)
    assert client.get(link["path"]).status_code == 401


def _upload(c, path, name="cv.pdf"):
    return c.post(path, files={"file": (name, b"%PDF-1.4 text", "application/pdf")})


def test_upload_link_sends_one_pdf_without_secrets(client, test_db, monkeypatch):
    import backend.api.routes_resumes as routes_resumes
    from backend.models.db import Resume

    async def _parse(pdf_bytes, db):
        return {"header": {"name": "Ann Lee", "email": "ann@example.com"}, "summary": "from pdf"}
    monkeypatch.setattr(routes_resumes, "parse_resume_pdf", _parse)
    resume_link = _data(_call(client, "get_upload_link", {"target": "resume"}))
    persona_link = _data(_call(client, "get_upload_link", {"target": "persona"}))
    assert resume_link["path"].startswith("/api/resumes/import-pdf?link=")
    assert resume_link["url"] == "http://testserver" + resume_link["path"]
    assert _call(client, "get_upload_link", {"target": "job"})["isError"]

    client.headers.pop("X-API-Key")
    client.headers.pop(ACT_AS)
    resp = _upload(client, resume_link["path"])
    assert resp.status_code == 201, resp.text
    assert resp.json()["is_base"] and resp.json()["json_data"]["summary"] == "from pdf"
    # The link allows its own method and path only.
    assert client.get(resume_link["path"]).status_code == 401
    token = persona_link["path"].split("?link=")[1]
    assert _upload(client, f"/api/resumes/import-pdf?link={token}").status_code == 401
    assert _upload(client, persona_link["path"]).status_code == 200
    test_db.expire_all()
    assert test_db.query(Resume).filter(Resume.is_base == True).count() == 1  # noqa: E712


def test_base_resume_tools(client, test_db):
    from backend.models.db import Resume
    job = make_job(test_db)
    base, tailored, _ = _documents(test_db, job)
    refused = _call(client, "update_base_resume", {"resume_id": str(tailored.id), "name": "x"})
    assert refused["isError"] and "update_resume" in refused["content"][0]["text"]
    out = _data(_call(client, "update_base_resume", {"resume_id": str(base.id),
                                                     "json_data": {"summary": "new"},
                                                     "page_format": "a4"}))
    assert out["json_data"] == {"summary": "new"} and out["page_format"] == "a4"
    created = _data(_call(client, "create_base_resume", {"name": "Art", "json_data": {"summary": "s"}}))
    assert created["is_base"]
    copy = _data(_call(client, "copy_resume_for_job", {"base_resume_id": created["id"],
                                                       "job_id": str(job.id)}))
    assert not copy["is_base"] and copy["json_data"] == {"summary": "s"}
    assert _data(_call(client, "delete_resume", {"resume_id": created["id"]}))["deleted"] is True
    test_db.expire_all()
    # The tailored copy of the deleted base went with it.
    assert test_db.query(Resume).filter(Resume.parent_id == created["id"]).count() == 0


def test_persona_tools(client, test_db):
    base, _, _ = _documents(test_db, make_job(test_db))
    base.json_data = {"header": {"name": "Ann Lee", "email": "ann@example.com"}, "summary": "s"}
    test_db.commit()
    out = _data(_call(client, "import_persona_from_resume", {"resume_id": str(base.id)}))
    assert out["persona"]["contact"]["first_name"] == "Ann"
    bank = [{"question": "Notice period?", "answer": "Two weeks"}]
    out = _data(_call(client, "update_persona", {"updates": {"qa_bank": bank}}))
    assert out["qa_bank"] == bank and out["contact"]["first_name"] == "Ann"
    bad = _call(client, "update_persona", {"updates": {"nope": 1}})
    assert bad["isError"] and "400" in bad["content"][0]["text"]


def test_delete_cover_letter(client, test_db):
    from backend.models.db import CoverLetter
    _, _, letter = _documents(test_db, make_job(test_db))
    letter_id = letter.id
    assert _data(_call(client, "delete_cover_letter", {"cover_letter_id": str(letter_id)}))
    test_db.expire_all()
    assert test_db.get(CoverLetter, letter_id) is None


def test_application_and_interview_tools(client, test_db):
    from backend.models.db import Application
    job = make_job(test_db, description="text")
    app_id = _data(_call(client, "mark_job_applied", {"job_id": str(job.id)}))["created_application_id"]
    out = _data(_call(client, "update_application", {"application_id": app_id, "status": "interview",
                                                     "notes": "Recruiter called"}))
    assert out["status"] == "interview" and out["notes"] == "Recruiter called"
    assert _call(client, "update_application", {"application_id": app_id})["isError"]
    iv = _data(_call(client, "add_interview", {"application_id": app_id, "what": "Portfolio review",
                                               "when_at": "2026-12-01T15:00"}))
    assert _data(_call(client, "update_interview", {"interview_id": iv["id"], "status": "done"}))["status"] == "done"
    assert _data(_call(client, "get_interview_prep", {"application_id": app_id}))
    assert _data(_call(client, "delete_interview", {"interview_id": iv["id"]})) == {"deleted": True}
    test_db.expire_all()
    assert test_db.query(Application).filter(Application.id == app_id).one().interviews == []


def test_job_and_search_tools(client, test_db, monkeypatch):
    import backend.main as main_mod
    out = _data(_call(client, "add_job", {"title": "Illustrator", "company": "Studio",
                                          "url": "https://studio.example/jobs/1"}))
    assert out["created"] and out["status"] == "saved"
    again = _data(_call(client, "add_job", {"title": "Illustrator", "company": "Studio",
                                            "url": "https://studio.example/jobs/1"}))
    assert again == {"id": out["id"], "created": False, "status": "saved"}
    monkeypatch.setattr(main_mod, "launch_background", lambda *a, **k: "run-1")
    assert _data(_call(client, "score_job", {"job_id": out["id"], "depth": "light"}))["run_id"] == "run-1"
    search = _data(_call(client, "create_search", {"search": {"name": "S", "search_term": "art"}}))
    assert _data(_call(client, "delete_search", {"search_id": search["id"]})) == {"deleted": True}


def test_company_tools(client, monkeypatch):
    import backend.main as main_mod
    created = _data(_call(client, "create_company", {"company": {
        "name": "Pixel Studio", "scrape_urls": ["https://pixel.example/careers"]}}))
    assert _call(client, "create_company", {"company": {"name": "Pixel Studio"}})["isError"]
    rows = _data(_call(client, "list_companies"))
    assert len(rows) == 1 and rows[0]["name"] == "Pixel Studio"
    assert set(rows[0]) == {"id", "name", "active", "tier", "scrape_urls", "scrape_interval_minutes",
                            "open_jobs", "last_error", "last_scraped_at"}
    bad = _call(client, "list_companies", {"fields": "id,nope"})
    assert bad["isError"] and "422" in bad["content"][0]["text"]
    out = _data(_call(client, "update_company", {"company_id": created["id"], "updates": {"active": False}}))
    assert out["active"] is False
    monkeypatch.setattr(main_mod, "launch_background", lambda *a, **k: "run-2")
    assert _data(_call(client, "scrape_company", {"company_id": created["id"]}))["run_id"] == "run-2"
    assert _data(_call(client, "delete_company", {"company_id": created["id"]}))
    assert _data(_call(client, "list_companies")) == []


def test_mark_job_applied_reply_is_short(client, test_db):
    job = make_job(test_db, description="x" * 5000)
    out = _data(_call(client, "mark_job_applied", {"job_id": str(job.id)}))
    assert set(out) == {"id", "company", "title", "status", "created_application_id", "created_company_id"}
    again = _data(_call(client, "mark_job_applied", {"job_id": str(job.id)}))
    assert again["created_application_id"] is None


def test_changes_set_single_values(client, test_db):
    from backend.models.db import CoverLetter, Resume
    base, tailored, letter = _documents(test_db, make_job(test_db))
    tailored.json_data = {"summary": "12 years", "experience": [{"bullets": ["a", "b", "c"]}]}
    test_db.commit()
    out = _data(_call(client, "update_resume", {"resume_id": str(tailored.id), "changes": {
        "summary": "8 years", "experience.0.bullets.2": "c fixed"}}))
    assert out == {"id": str(tailored.id), "name": "Tailored",
                   "changed": {"summary": "8 years", "experience.0.bullets.2": "c fixed"}}
    out = _data(_call(client, "update_cover_letter", {"cover_letter_id": str(letter.id),
                                                      "changes": {"paragraphs.0": "q"}}))
    assert out["changed"] == {"paragraphs.0": "q"}
    for bad in ({"experience.0.bullets.9": "x"}, {"nope.1": "x"}, {"summary.x": "y"}):
        result = _call(client, "update_resume", {"resume_id": str(tailored.id), "changes": bad})
        assert result["isError"] and "No such place" in result["content"][0]["text"], bad
    both = _call(client, "update_resume", {"resume_id": str(tailored.id), "changes": {"summary": "x"},
                                           "json_data": {"summary": "y"}})
    assert both["isError"]
    refused = _call(client, "update_base_resume", {"resume_id": str(tailored.id), "changes": {"summary": "x"}})
    assert refused["isError"]
    test_db.expire_all()
    assert test_db.get(Resume, tailored.id).json_data == {
        "summary": "8 years", "experience": [{"bullets": ["a", "b", "c fixed"]}]}
    assert test_db.get(CoverLetter, letter.id).json_data == {"greeting": "Dear Hiring Manager,",
                                                             "paragraphs": ["q"]}
    assert test_db.get(Resume, base.id).json_data == {"summary": "base"}


def test_pdf_link_for_both_documents(client, test_db):
    _, tailored, letter = _documents(test_db, make_job(test_db))
    out = _data(_call(client, "get_pdf_link", {"resume_id": str(tailored.id),
                                               "cover_letter_id": str(letter.id)}))
    assert set(out) == {"resume", "cover_letter"}
    assert out["resume"]["path"].startswith(f"/api/resumes/{tailored.id}/pdf?link=")
    assert out["cover_letter"]["url"].startswith(f"http://testserver/api/cover-letters/{letter.id}/pdf?link=")
