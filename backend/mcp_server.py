"""MCP server at /api/mcp: tools for MCP clients such as Claude Code.

Each tool is one request to this backend's own REST API, sent in-process (no socket) with
the caller's own credentials (`_FORWARDED`). The auth middleware in
`backend.main` therefore checks the tool call exactly as it checks a REST call: the
install password, the account, the account's data scope. A tool holds no query logic.
Read tools send a GET; the write tools send the POST, PATCH or DELETE that the dashboard
sends for the same action.

Transport: streamable HTTP, stateless, plain JSON replies (no SSE stream, no session).
See docs/MCP.md for the client setup.
"""
import copy
import json
from contextlib import asynccontextmanager
from typing import Literal, Optional

import httpx
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations

PATH = "/api/mcp"
# Every header the auth middleware reads: the two of an API client and the cookies of
# a browser session. Whatever let the MCP request in must also let the tool's request
# in; a subset made the tool fail with a 401 after the MCP request itself passed.
_FORWARDED = ("x-api-key", "x-account-token", "cookie")
_ERROR_CHARS = 500

server = MCPServer(
    "JobNavigator",
    instructions=(
        "A JobNavigator install: jobs, searches, applications, resumes, "
        "cover letters, scrape runs and logs. All data belongs to the account of the "
        "X-Account-Token header. Most tools only read; the tools that change data are "
        "marked as not read-only. For "
        "more than one job use generate_for_jobs: its queue is on the server and holds "
        "the limit of LLM runs. With tailor_resume and generate_cover_letter, start at "
        "most 2 runs, then wait with get_run."
    ),
)


def _tool(**hints):
    # structured_output=False: the reply is the API's JSON text, sent one time.
    return server.tool(annotations=ToolAnnotations(**{"openWorldHint": False, **hints}),
                       structured_output=False)


_read_tool = _tool(readOnlyHint=True)


def _present(values: dict) -> dict:
    return {k: v for k, v in values.items() if v is not None}


async def _request(ctx: Context, method: str, path: str, *, params=None, body=None) -> str:
    """The JSON text of `method path` on this backend, as the caller of the tool."""
    from backend.main import app  # at call time: backend.main imports this module

    sent = ctx.headers or {}
    headers = {name: sent[name] for name in _FORWARDED if sent.get(name)}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://jobnavigator") as client:
        resp = await client.request(method, path, params=params, json=body, headers=headers)
    if resp.status_code >= 400:
        raise ToolError(f"{method} {path} returned {resp.status_code}: {resp.text[:_ERROR_CHARS]}")
    return resp.text


async def _get(ctx: Context, path: str, **params) -> str:
    return await _request(ctx, "GET", path, params=_present(params))


async def _post(ctx: Context, path: str, **body) -> str:
    return await _request(ctx, "POST", path, body=_present(body))


# ── Read tools ───────────────────────────────────────────────────────────────

@_read_tool
async def get_stats(ctx: Context) -> str:
    """Counts of jobs (total, new, saved) and of applications by status."""
    return await _get(ctx, "/api/stats")


@_read_tool
async def list_jobs(
    ctx: Context,
    status: Optional[str] = None,
    company: Optional[str] = None,
    min_score: Optional[int] = None,
    max_score: Optional[int] = None,
    search_id: Optional[str] = None,
    source: Optional[str] = None,
    saved: Optional[bool] = None,
    remote: Optional[bool] = None,
    location: Optional[str] = None,
    title_search: Optional[str] = None,
    open_state: Optional[Literal["open", "closed"]] = None,
    apply_ats: Optional[str] = None,
    needs_account: Optional[bool] = None,
    sort_by: Literal["date", "score", "salary", "company"] = "date",
    fields: Optional[str] = None,
    limit: int = 20,
    offset: int = 0,
) -> str:
    """Job listings without the long text fields, plus the total count of matches.

    `status`, `company` and `source` accept comma-separated values. `min_score` and
    `max_score` filter on the best resume score (0-100). `search_id` is the id of a
    search from `list_searches`. `title_search` is a substring of the title.
    `limit` is 200 at most. A row has `tailored_resume_id` when the job has a tailored
    resume. Use `get_job` for the description and the scoring report.

    Triage before documents: `open_state=closed` keeps the postings a check found closed,
    `open` keeps all others (open, unknown, never checked). `apply_ats` and `needs_account`
    are stored on the job from its links (see `check_job_open`), so they need no check:
    `apply_ats` is a comma list (`greenhouse,lever,ashby`; `none` = no system known), and
    `needs_account=false` keeps forms that usually need no account. A row also has
    `needs_linkedin_session`.

    A full row is about 1.2 KB. For more than 20 rows, give `fields`: a comma-separated
    list of the row keys to keep, for example
    `id,company,title,best_score,status,link,apply_ats,needs_account,open_state,discovered_at`.
    """
    return await _get(ctx, "/api/jobs", brief=True, status=status, company=company,
                      min_score=min_score, max_score=max_score, search_id=search_id,
                      source=source, saved=saved, remote=remote, location=location,
                      title_search=title_search, open_state=open_state, apply_ats=apply_ats,
                      needs_account=needs_account, sort_by=sort_by, fields=fields,
                      limit=limit, offset=offset)


@_read_tool
async def get_job(ctx: Context, job_id: str) -> str:
    """One job with all fields: description, scores, scoring report, H-1B data."""
    return await _get(ctx, f"/api/jobs/{job_id}")


@_read_tool
async def list_searches(ctx: Context, brief: bool = True) -> str:
    """All job-board searches with their configuration and the result of the last run.

    `brief=false` adds the title and company filter lists of each search; they are long
    and often the same on each search.
    """
    return await _get(ctx, "/api/searches", brief=brief)


@_read_tool
async def list_applications(
    ctx: Context,
    status: Optional[Literal["applied", "interview", "offer", "rejected"]] = None,
    limit: int = 50,
    offset: int = 0,
) -> str:
    """Job applications, most recently updated first, plus the total count."""
    return await _get(ctx, "/api/applications", status=status, limit=limit, offset=offset)


@_read_tool
async def list_scheduled_jobs(ctx: Context, overrides: bool = False) -> str:
    """Scheduler jobs (scrapes, email check, digest, backup): schedule, next run, state.

    `overrides=true` adds one row for each search and each company that has its own
    interval; an install can have more than 100 of them.
    """
    return await _get(ctx, "/api/scheduler/jobs", overrides=overrides)


@_read_tool
async def list_active_runs(ctx: Context) -> str:
    """Background runs in progress now (scrapes, scoring, email check), with elapsed time."""
    return await _get(ctx, "/api/monitor/active")


@_read_tool
async def list_run_history(ctx: Context, job_type: Optional[str] = None,
                           status: Optional[str] = None, limit: int = 30,
                           offset: int = 0) -> str:
    """Finished and running background runs, newest first.

    `job_type` is an exact run type such as `scrape_all` or `email_check`.
    """
    return await _get(ctx, "/api/monitor/history", job_type=job_type, status=status,
                      limit=limit, offset=offset)


@_read_tool
async def get_scrape_log(ctx: Context, errors_only: bool = False,
                         warnings_only: bool = False, limit: int = 30) -> str:
    """Scrape history per search and company, with the counts per job board.

    `errors_only` keeps the failed scrapes. `warnings_only` keeps the scrapes that
    returned 0 results.
    """
    return await _get(ctx, "/api/scrape-log", errors_only=errors_only,
                      warnings_only=warnings_only, limit=limit)


@_read_tool
async def list_failing_sources(ctx: Context, window: int = 3) -> str:
    """Active companies and searches whose last `window` scrapes all failed or returned 0 results."""
    return await _get(ctx, "/api/health/entities", window=window)


@_read_tool
async def get_activity_log(ctx: Context, type: Optional[str] = None,
                           company: Optional[str] = None, limit: int = 50,
                           offset: int = 0) -> str:
    """Activity log entries, newest first. `type` is exact; `company` is a substring."""
    return await _get(ctx, "/api/activity-log", type=type, company=company,
                      limit=limit, offset=offset)


@_read_tool
async def list_runners(ctx: Context) -> str:
    """State of the CLI runner containers (Claude Code, Codex, Antigravity)."""
    return await _get(ctx, "/api/llm/runners")


@_read_tool
async def list_in_flight(ctx: Context, job_ids: Optional[str] = None) -> str:
    """Runs in progress per job: {job_id: [{job_type, meta}]}, for example `tailor_resume`.

    `job_ids` is a comma-separated list of job ids. A job that is absent has no run now.
    """
    return await _get(ctx, "/api/monitor/in-flight", job_ids=job_ids, detail=True)


@_read_tool
async def get_run(ctx: Context, run_id: str) -> str:
    """One background run by its `run_id`: status, times and the error text of a failure.

    `status` is `running`, `completed` or `failed`; a run that a backend restart ended
    is `failed` with the error `Process restarted`. A completed run has what it created
    in `meta.created`: `resume_id` and `chained_run_id` (the scoring run that follows)
    for `tailor_resume`, `cover_letter_id` for `generate_cover_letter`.
    """
    return await _get(ctx, f"/api/monitor/run/{run_id}")


@_read_tool
async def list_resumes(ctx: Context, is_base: Optional[bool] = None,
                       job_id: Optional[str] = None, created_after: Optional[str] = None,
                       limit: Optional[int] = None) -> str:
    """Resumes without their content, most recently updated first.

    `is_base=true` keeps the base resumes. `is_base=false` keeps the copies tailored
    for a job (they have `job_id`). `job_id` keeps the copies for one job.
    `created_after` is an ISO time. An install can have hundreds of tailored copies,
    so give `job_id`, `created_after` or `limit` (500 at most) with `is_base=false`.
    """
    return await _get(ctx, "/api/resumes", is_base=is_base, job_id=job_id,
                      created_after=created_after, limit=limit)


@_read_tool
async def list_cover_letters(ctx: Context, job_id: Optional[str] = None) -> str:
    """Cover letters, most recently updated first, optionally for one job."""
    return await _get(ctx, "/api/cover-letters", job_id=job_id)


@_read_tool
async def get_resume(ctx: Context, resume_id: str) -> str:
    """One resume with its content (`json_data`: header, summary, experience, skills)."""
    return await _get(ctx, f"/api/resumes/{resume_id}")


@_read_tool
async def get_cover_letter(ctx: Context, cover_letter_id: str) -> str:
    """One cover letter with its text (`json_data`), for a form that takes text, not a file."""
    return await _get(ctx, f"/api/cover-letters/{cover_letter_id}")


@_read_tool
async def get_persona(ctx: Context) -> str:
    """The Persona of the account: contact data and career facts for application forms."""
    return await _get(ctx, "/api/persona")


@_read_tool
async def get_pdf_link(ctx: Context, resume_id: Optional[str] = None,
                       cover_letter_id: Optional[str] = None) -> str:
    """A link that downloads the PDF of a resume or a cover letter. With both ids, the
    reply has one link for each: `{"resume": {...}, "cover_letter": {...}}`.

    Save it with `curl -fsSLOJ -w '%{filename_effective}\\n' '<url>'`: the file gets the
    name that the dashboard gives it, and curl prints that name (it does not overwrite a
    file of the same name; use `-o <file>.pdf` for your own name). The link needs no
    header. It opens that one PDF only and expires after `expires_in` seconds (5
    minutes), so get a new link for each download. `url` uses the host of this MCP
    request; when that host is wrong (a proxy that changes it), join `path` to the
    dashboard address.
    """
    ids = _present({"resume_id": resume_id, "cover_letter_id": cover_letter_id})
    if len(ids) < 2:
        return await _signed_link(ctx, "/api/auth/download-link", **ids)
    return json.dumps({key[:-3]: json.loads(await _signed_link(ctx, "/api/auth/download-link",
                                                                **{key: value}))
                       for key, value in ids.items()})


async def _signed_link(ctx: Context, path: str, **body) -> str:
    """The reply of a signed-link endpoint plus `url`: its `path` on the host of this request."""
    link = json.loads(await _post(ctx, path, **body))
    sent = ctx.headers or {}
    host = sent.get("x-forwarded-host") or sent.get("host")
    if host:
        scheme = sent.get("x-forwarded-proto") or "http"
        link["url"] = f"{scheme}://{host}{link['path']}"
    return json.dumps(link)


# ── Write tools ──────────────────────────────────────────────────────────────

@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True)
async def update_jobs(ctx: Context, job_ids: list[str], status: Optional[str] = None,
                      saved: Optional[bool] = None, seen: Optional[bool] = None) -> str:
    """Set `status`, `saved` or `seen` on many jobs in one call.

    Usual `status` values: `new`, `saved`, `applied`, `skip`. The reply has `updated`
    (a count), `not_found` (ids) and `previous` ({job_id: the values before this call}).
    Keep `previous` to undo the change. For an application that was sent, use
    `mark_job_applied`: this tool sets the status only and creates no application.
    """
    updates = _present({"status": status, "saved": saved, "seen": seen})
    if not updates:
        raise ToolError("Give at least one of status, saved, seen")
    return await _post(ctx, "/api/jobs/bulk-update", job_ids=job_ids, updates=updates)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True)
async def mark_job_applied(ctx: Context, job_id: str) -> str:
    """Record that the application for one job was sent: status `applied`.

    As in the dashboard, this creates the application (and the company when it is new).
    The reply has the job's `id`, `company`, `title`, `status`, and
    `created_application_id` and `created_company_id` (null when the job had its
    application or company already).
    """
    job = json.loads(await _request(ctx, "PATCH", f"/api/jobs/{job_id}", body={"status": "applied"}))
    return json.dumps({key: job.get(key) for key in ("id", "company", "title", "status",
                                                     "created_application_id", "created_company_id")})


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_application(ctx: Context, application_id: str) -> str:
    """Delete an application, for example one that `mark_job_applied` created by mistake.

    As in the dashboard, a job in status `applied` goes back to `saved` (not to the
    status it had before); set it with `update_jobs` when needed. A company that
    `mark_job_applied` created stays. The interviews and status history of the
    application are deleted with it.
    """
    return await _request(ctx, "DELETE", f"/api/applications/{application_id}")


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=True)
async def check_job_open(ctx: Context, job_id: str, force: bool = False) -> str:
    """Is the posting still open, and where does the application go? Call it before you
    generate documents for a job and before you fill its form.

    The server fetches the job link (or uses the LinkedIn lookup) and stores the answer
    on the job: `open_state`, `open_reason`, `open_checked_at`. An answer under a day old
    is returned without a new fetch, unless `force`. The check changes no status and no
    application.

    The reply also says where the application goes, from the job's links (the same
    values are stored on the job, so `list_jobs` can filter on them):
    - `apply_ats`: `taleo`, `workday`, `greenhouse`, `lever`, `ashby`, `icims`, ... (the
      applicant system), `linkedin_easy_apply`, `linkedin_offsite` (LinkedIn sends you to
      the company's site and names that link only to a signed-in session), `board`
      (another board's own form), `company_site` (no known system), or null: only a board
      listing is known. Open `apply_link` in a browser to see the form before you generate
      documents when it is null, `linkedin_offsite` or `company_site`; `apply_reason` says why.
    - `needs_account`: true when the system usually asks you to create an account or sign
      in to it first (Taleo, Workday, SuccessFactors, iCIMS), false when it usually does not
      (Greenhouse, Lever, Ashby, LinkedIn Easy Apply, ...), null when not known. Ask the
      user before you make an account.
    - `needs_linkedin_session`: true for `linkedin_easy_apply` and `linkedin_offsite`: you
      apply through LinkedIn signed in as the user (Easy Apply is the shortest path).
    - `apply_link`: the link to open.
    """
    return await _request(ctx, "POST", f"/api/jobs/{job_id}/open-check",
                          params=_present({"force": force or None}))


def _steps(data, path: str):
    """(the container, the last key or index) of a dot path in `data`, or ToolError."""
    *steps, last = path.split(".")
    node = data
    try:
        for step in steps:
            node = node[int(step)] if isinstance(node, list) else node[step]
        if isinstance(node, list):
            last = int(last)
            node[last]  # noqa: B018 — an index past the end is refused, not appended
        elif not isinstance(node, dict):
            raise TypeError
    except (KeyError, IndexError, ValueError, TypeError):
        raise ToolError(f"No such place in json_data: {path}")
    return node, last


def _with_changes(data, changes: dict) -> dict:
    """A copy of `data` with each `path: value` of `changes` set."""
    data = copy.deepcopy(data or {})
    for path, value in changes.items():
        node, last = _steps(data, path)
        node[last] = value
    return data


async def _update_document(ctx: Context, path: str, body: dict, changes: Optional[dict],
                           check=None) -> str:
    """PATCH a resume or a cover letter. `changes` ({path: value}) are set on its stored
    `json_data`, and the reply is then short: `id`, `name` and the stored values of the
    changed paths. `check(document)` runs on the stored document first."""
    body = _present(body)
    if changes and "json_data" in body:
        raise ToolError("Give json_data or changes, not both")
    if not body and not changes:
        raise ToolError("Give at least one field to change")
    if changes or check:
        stored = json.loads(await _get(ctx, path))
        if check:
            check(stored)
        if changes:
            body["json_data"] = _with_changes(stored.get("json_data"), changes)
    reply = await _request(ctx, "PATCH", path, body=body)
    if not changes:
        return reply
    saved = json.loads(reply)
    values = {}
    for changed in changes:
        node, last = _steps(saved.get("json_data") or {}, changed)
        values[changed] = node[last]
    return json.dumps({"id": saved.get("id"), "name": saved.get("name"), "changed": values})


def _resume_kind(base: bool):
    def check(resume: dict) -> None:
        if bool(resume.get("is_base")) != base:
            raise ToolError("This is a tailored copy; use update_resume" if base
                            else "This is a base resume; use update_base_resume")
    return check


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_resume(ctx: Context, resume_id: str, changes: Optional[dict] = None,
                        json_data: Optional[dict] = None, name: Optional[str] = None) -> str:
    """Change a tailored resume (a copy for one job), for example a wrong claim in it.

    `changes` sets single values and keeps the rest: `{path: new value}`, where a path is
    the dot-separated keys and list indexes in `json_data` (from 0), for example
    `{"summary": "...", "experience.0.bullets.2": "..."}`. The reply then has only the
    changed values. Every step of a path must exist; to add or remove a list item, set
    the whole list. `json_data` replaces all the content instead.

    A base resume is refused: use `update_base_resume`. A new tailor of the job replaces
    this copy and the change.
    """
    return await _update_document(ctx, f"/api/resumes/{resume_id}",
                                  {"json_data": json_data, "name": name}, changes,
                                  _resume_kind(False))


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_base_resume(ctx: Context, resume_id: str, changes: Optional[dict] = None,
                             json_data: Optional[dict] = None, name: Optional[str] = None,
                             template: Optional[str] = None,
                             page_format: Optional[Literal["letter", "a4"]] = None) -> str:
    """Change a base resume. WARNING: each later tailor and score starts from it.

    An error here goes into every new tailored copy and every new score, and the copies
    made before keep the old text. Show the user the change before you send it.
    `changes` and `json_data` work as in `update_resume`. `template` is a name from the
    resume template list of the dashboard. A tailored copy is refused: use
    `update_resume`.
    """
    return await _update_document(ctx, f"/api/resumes/{resume_id}",
                                  {"json_data": json_data, "name": name, "template": template,
                                   "page_format": page_format}, changes, _resume_kind(True))


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def create_base_resume(ctx: Context, name: str, json_data: dict,
                             template: Optional[str] = None) -> str:
    """Create a base resume from structured content (`json_data`, the shape that
    `get_resume` shows: header, summary, experience, skills). To start from a PDF, use
    `get_upload_link` with target `resume` instead.
    """
    return await _post(ctx, "/api/resumes", name=name, json_data=json_data, template=template,
                       is_base=True)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def copy_resume_for_job(ctx: Context, base_resume_id: str, job_id: str) -> str:
    """Copy a base resume for a job without an LLM: an exact tailored copy to edit with
    `update_resume`. Use `tailor_resume` for a copy that the LLM adapts to the job."""
    return await _post(ctx, "/api/resumes/copy", base_resume_id=base_resume_id, job_id=job_id)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_resume(ctx: Context, resume_id: str) -> str:
    """Delete a resume. WARNING: deleting a base resume also deletes all its tailored
    copies. The cover letters stay, without their resume. There is no undo."""
    return await _request(ctx, "DELETE", f"/api/resumes/{resume_id}")


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=False)
async def get_upload_link(ctx: Context, target: Literal["resume", "persona"]) -> str:
    """A link to send one PDF resume to the server with `curl`, with no header.

    Send it with `curl -fsS -F 'file=@<file>.pdf' '<url>'` (a multipart POST; the file
    name must end in `.pdf`). `resume` makes a new base resume; `persona` replaces the
    contact and resume content of the Persona (its other parts stay). The server parses
    the PDF with one LLM call, so the reply can take a minute. The link allows that one
    POST only and expires after `expires_in` seconds (5 minutes).
    """
    return await _signed_link(ctx, "/api/auth/upload-link", target=target)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_persona(ctx: Context, updates: dict) -> str:
    """Replace one or more parts of the Persona (the keys of `get_persona`, for example
    `contact`, `resume_content`, `qa_bank`).

    Each part in `updates` is replaced as a whole: read it with `get_persona`, change it,
    and send all of that part. A part that is not in `updates` stays. An unknown key
    gives a 400.
    """
    if not updates:
        raise ToolError("Give at least one part in updates")
    return await _request(ctx, "PATCH", "/api/persona", body=updates)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def import_persona_from_resume(ctx: Context, resume_id: str) -> str:
    """Fill the Persona from a base resume: its contact and resume content are replaced,
    its other parts stay. For a PDF, use `get_upload_link` with target `persona`."""
    return await _post(ctx, "/api/persona/import", resume_id=resume_id)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_cover_letter(ctx: Context, cover_letter_id: str) -> str:
    """Delete a cover letter. There is no undo."""
    return await _request(ctx, "DELETE", f"/api/cover-letters/{cover_letter_id}")


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_cover_letter(ctx: Context, cover_letter_id: str,
                              changes: Optional[dict] = None,
                              json_data: Optional[dict] = None,
                              name: Optional[str] = None) -> str:
    """Change a cover letter: its text, the greeting or the recipient.

    `changes` and `json_data` work as in `update_resume`; for example
    `{"body_paragraphs.1": "..."}` replaces the second paragraph only. A new
    `generate_cover_letter` run with this id rewrites the letter and the change.
    """
    return await _update_document(ctx, f"/api/cover-letters/{cover_letter_id}",
                                  {"json_data": json_data, "name": name}, changes)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def create_search(ctx: Context, search: dict) -> str:
    """Create a job-board search. `search` has the fields of a `list_searches` row.

    `name` is required. Usual fields: `search_mode` (`keyword` by default; for example
    `creative`, `thejobsapi`, `himalayas`, `eluta`, `hiring_cafe`, `remote_rocketship`, `linkedin_personal`), `search_term`, `direct_url`,
    `location`, `country`, `is_remote`, `sources`, `title_include_keywords`,
    `title_exclude_keywords` (default `intern`, `junior`, `associate`), `hours_old`,
    `results_wanted`, `run_interval_minutes`, `auto_scoring_depth`, `active`. A field
    that is not given gets its default; a paid mode (`apify`) starts paused. The API
    refuses an unknown mode, board or country with a 400.
    """
    return await _request(ctx, "POST", "/api/searches", body=search)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_search(ctx: Context, search_id: str, updates: dict) -> str:
    """Change the fields in `updates` on one search (the same fields as `create_search`).

    A list field such as `title_include_keywords` is replaced, not merged. `active=false`
    pauses the search. The reply is the search after the change.
    """
    if not updates:
        raise ToolError("Give at least one field in updates")
    return await _request(ctx, "PATCH", f"/api/searches/{search_id}", body=updates)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=True)
async def run_search(ctx: Context, search_id: str) -> str:
    """Start one search now in the background. The reply has `run_id`; wait with `get_run`.

    A paid mode (`apify`) costs money on each run. A search whose run is in progress,
    or a scheduled scrape in progress, gives a 409.
    """
    return await _request(ctx, "POST", f"/api/searches/{search_id}/run")


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=False)
async def tailor_resume(ctx: Context, base_resume_id: str, job_id: str) -> str:
    """Start a background LLM run that tailors a base resume for a job.

    For the usual flow (a tailored resume and a letter for one or more jobs), use
    `generate_for_jobs`; this tool is for one new tailor of one job.

    The run replaces the tailored copy that the job already has. The reply has `run_id`
    and `chain_score`: a scoring run of that depth follows the tailor and also uses the
    runner. Wait with `get_run`: when it is `completed`, `meta.created` has the new
    `resume_id` and the `chained_run_id` of that scoring run. A run for the same pair
    that is in progress gives a 409.
    """
    return await _post(ctx, "/api/resumes/tailor", base_resume_id=base_resume_id, job_id=job_id)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def generate_cover_letter(ctx: Context, resume_id: str, job_id: str,
                                cover_letter_id: Optional[str] = None,
                                length: Optional[str] = None,
                                voice: Optional[str] = None) -> str:
    """Start a background LLM run that writes a cover letter from a resume for a job.
    `generate_for_jobs` writes the letters of a batch; use this tool for one new letter.

    Use the tailored copy of the job as `resume_id` when it exists. With
    `cover_letter_id` the run rewrites that letter; without it the run creates a letter.
    The reply has `run_id`. Wait with `get_run`: when it is `completed`,
    `meta.created.cover_letter_id` is the letter.
    """
    return await _post(ctx, "/api/cover-letters/generate", resume_id=resume_id,
                       job_id=job_id, cover_letter_id=cover_letter_id, length=length,
                       voice=voice)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=False)
async def generate_for_jobs(ctx: Context, job_ids: list[str], base_resume_id: str,
                            cover_letter: bool = True, only_missing: bool = False) -> str:
    """Start a batch on the server: for each job, tailor the base resume, wait for the
    scoring run that follows, then write the cover letter (`cover_letter=false` skips it).
    This is the usual way to prepare applications, for one job or many.

    `base_resume_id`: find the base resumes with `list_resumes` and `is_base=true`.

    200 jobs at most; one batch at a time (a second one gives a 409). The server works on
    2 jobs at a time (the tailoring limit in Settings), so the batch needs no pacing by
    the caller. Each tailor replaces the tailored copy that the job has, and the letter
    of a job that has one is rewritten. The reply has `batch_id`; read the progress with
    `get_batch`. The batch does not depend on this session: it runs to its end on the
    server. A backend restart ends it; then start a new batch with the same jobs and
    `only_missing=true`.

    `only_missing=true` keeps what a job has: a job that has a tailored resume (of any
    base) gets no tailor run, only the letter when it has none; a job that has both is
    `skipped` with no LLM call. The reply has the number of `skipped` jobs.
    """
    return await _post(ctx, "/api/generate-batches", job_ids=job_ids,
                       base_resume_id=base_resume_id, cover_letter=cover_letter,
                       only_missing=only_missing)


@_read_tool
async def get_batch(ctx: Context, batch_id: str, state: str = "none") -> str:
    """A batch of `generate_for_jobs`: `status` (`running`, `completed`, `failed`),
    `stopped` (a stop request cancelled its queue), `counts` for each job state, and the
    jobs of one state.

    Without `state` the reply has the counts only, and `jobs` is empty: that does not
    mean that the batch has no jobs. Give `state` to get the job rows.

    `state` chooses the jobs in the reply: `none` (the default: counts only), `done`,
    `failed`, `cancelled`, `skipped`, `queued`, `tailoring`, `scoring`, `cover_letter`.
    A `done` or `skipped` job has `resume_id` and `cover_letter_id`; a `failed` job has
    `step` and `error`; a started job has `started_at`, and each job in a final state
    has `finished_at`. A job with `letter_only` had its resume (`only_missing`) and got
    the letter only. When `status` is not `running`, a job that is not `done` or
    `skipped` got no result.

    `average_job_seconds` is the mean time of a `done` job that went through the tailor
    (`letter_only` jobs are not counted; they take about a third of it). Estimate of the
    time left: jobs not final x `average_job_seconds` / 2 (the jobs in progress at a time).
    """
    return await _get(ctx, f"/api/generate-batches/{batch_id}", state=state)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True)
async def stop_batch(ctx: Context, batch_id: str) -> str:
    """Stop a batch: the queued jobs become `cancelled` at once. A job in progress is not
    interrupted: it goes through all its steps (tailor, score, cover letter), which can
    take 1 to 2 minutes; then the batch ends as `completed` with `stopped` true.

    The reply has `cancelled_now`, `in_progress` and the `counts`."""
    return await _request(ctx, "POST", f"/api/generate-batches/{batch_id}/stop")


# ── Applications, interviews, jobs, searches ─────────────────────────────────

@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True)
async def update_application(ctx: Context, application_id: str,
                             status: Optional[Literal["applied", "interview", "offer", "rejected"]] = None,
                             notes: Optional[str] = None, next_action: Optional[str] = None,
                             next_action_date: Optional[str] = None) -> str:
    """Change an application after the submit: its status, notes or next action.

    A status change is written to the status history of the application, as in the
    dashboard. `notes` replaces the notes; read them first with `list_applications`.
    `next_action_date` is an ISO date.
    """
    body = _present({"status": status, "notes": notes, "next_action": next_action,
                     "next_action_date": next_action_date})
    if not body:
        raise ToolError("Give at least one of status, notes, next_action, next_action_date")
    return await _request(ctx, "PATCH", f"/api/applications/{application_id}", body=body)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def add_interview(ctx: Context, application_id: str, what: str,
                        when_at: Optional[str] = None, where_text: Optional[str] = None,
                        prep: Optional[str] = None) -> str:
    """Add an interview round to an application. `what` names the round (for example
    "Portfolio review"); `when_at` is an ISO date and time; `where_text` is the place
    or the call link. `list_applications` shows the interviews of each application."""
    return await _post(ctx, f"/api/applications/{application_id}/interviews", what=what,
                       when_at=when_at, where_text=where_text, prep=prep)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True)
async def update_interview(ctx: Context, interview_id: str, what: Optional[str] = None,
                           when_at: Optional[str] = None, where_text: Optional[str] = None,
                           status: Optional[str] = None, prep: Optional[str] = None) -> str:
    """Change an interview round, for example `status` `done` or `cancelled`, a new
    `when_at`, or the `prep` notes (replaced as a whole)."""
    body = _present({"what": what, "when_at": when_at, "where_text": where_text,
                     "status": status, "prep": prep})
    if not body:
        raise ToolError("Give at least one field to change")
    return await _request(ctx, "PATCH", f"/api/applications/interviews/{interview_id}", body=body)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_interview(ctx: Context, interview_id: str) -> str:
    """Delete an interview round. There is no undo."""
    return await _request(ctx, "DELETE", f"/api/applications/interviews/{interview_id}")


@_read_tool
async def get_interview_prep(ctx: Context, application_id: str) -> str:
    """The interview preparation of an application: the role, the resume that was sent,
    the posting text and a closing question. Use it as context to prepare the user."""
    return await _get(ctx, f"/api/applications/{application_id}/prep")


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=True)
async def add_job(ctx: Context, title: str, company: str, url: str,
                  location: Optional[str] = None,
                  status: Literal["new", "saved"] = "saved") -> str:
    """Add one job by hand, for example a posting that the user found outside the
    searches. The server then reads the posting page for the description.

    A posting that the account has already is not added again: the reply has its `id`,
    `created` false and its current status.
    """
    return await _post(ctx, "/api/jobs/manual", title=title, company=company, url=url,
                       location=location, status=status)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def score_job(ctx: Context, job_id: str, depth: Literal["light", "full"] = "full") -> str:
    """Start a background LLM run that scores the base resumes against one job again.

    The reply has `run_id`; wait with `get_run`, then read the scores with `get_job`.
    The new scores replace the old ones. A scoring run of the same job in progress gives
    a 409.
    """
    return await _request(ctx, "POST", f"/api/analyze/{job_id}", params={"depth": depth})


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_search(ctx: Context, search_id: str) -> str:
    """Delete a search. Its jobs and run history stay, without the search. To stop it
    for a while, use `update_search` with `active=false` instead. There is no undo."""
    return await _request(ctx, "DELETE", f"/api/searches/{search_id}")


# ── Companies (career pages that the scheduler scrapes) ──────────────────────

_COMPANY_FIELDS = ("id,name,active,tier,scrape_urls,scrape_interval_minutes,open_jobs,"
                   "last_error,last_scraped_at")


@_read_tool
async def list_companies(ctx: Context, active: Optional[bool] = None,
                         fields: str = _COMPANY_FIELDS) -> str:
    """The companies whose career pages the account scrapes, with the last scrape result.

    `fields` is a comma-separated list of the row keys to keep; a full row is about
    1.5 KB, so keep the default for a long list. Other keys: `aliases`,
    `title_include_expr`, `title_exclude_keywords`, `selected_resume_ids`,
    `auto_scoring_depth`, `application_count`, `open_jobs_week`, `avg_fit`, `notes`.
    """
    return await _get(ctx, "/api/companies", active=active, fields=fields)


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False)
async def create_company(ctx: Context, company: dict) -> str:
    """Add a company to scrape. `company` has `name` (required) and, for example,
    `scrape_urls` (career page links), `tier` (a number; tier 1 sorts first),
    `title_include_expr`, `title_exclude_keywords`, `scrape_interval_minutes`,
    `auto_scoring_depth`, `notes`.

    A name that the account has already gives a 409. Start a first scrape with
    `scrape_company`.
    """
    return await _request(ctx, "POST", "/api/companies", body=company)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def update_company(ctx: Context, company_id: str, updates: dict) -> str:
    """Change the fields in `updates` on one company (the same fields as
    `create_company`, plus `active`). A list field is replaced, not merged."""
    if not updates:
        raise ToolError("Give at least one field in updates")
    return await _request(ctx, "PATCH", f"/api/companies/{company_id}", body=updates)


@_tool(readOnlyHint=False, destructiveHint=True, idempotentHint=True)
async def delete_company(ctx: Context, company_id: str) -> str:
    """Delete a company. Its jobs stay in the feed. To stop its scrapes for a while, use
    `update_company` with `active=false` instead. There is no undo."""
    return await _request(ctx, "DELETE", f"/api/companies/{company_id}")


@_tool(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=True)
async def scrape_company(ctx: Context, company_id: str) -> str:
    """Start a scrape of one company's career pages now. The reply has `run_id`; wait
    with `get_run`. A scrape of the same company in progress gives a 409."""
    return await _request(ctx, "POST", f"/api/scrape/company/{company_id}")


# ── ASGI endpoint ────────────────────────────────────────────────────────────

class _Endpoint:
    """The ASGI app behind the `/api/mcp` route.

    The SDK's session manager starts one time per instance, and the app lifespan starts
    more than one time in a test run. `run()` therefore builds a new HTTP app for each
    lifespan, and this object stays the stable route target.
    """

    def __init__(self):
        self._app = None

    async def __call__(self, scope, receive, send):
        if self._app is None:  # the app lifespan did not start (some test clients)
            await send({"type": "http.response.start", "status": 503,
                        "headers": [(b"content-type", b"text/plain")]})
            await send({"type": "http.response.body", "body": b"MCP server is not started"})
            return
        await self._app(scope, receive, send)

    @asynccontextmanager
    async def run(self):
        app = server.streamable_http_app(
            streamable_http_path=PATH, stateless_http=True, json_response=True,
            # The SDK's Host and Origin allowlist guards servers that have no auth on
            # localhost. Here the auth middleware rejects each request without the
            # install password header, and the public host name is not known in advance.
            transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
        )
        async with server.session_manager.run():
            self._app = app
            try:
                yield
            finally:
                self._app = None


endpoint = _Endpoint()
