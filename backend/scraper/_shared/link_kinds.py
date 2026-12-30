"""Whether a job's link reaches the employer's own site.

Every job gets a `link_kind`:

- `direct`: its link (or the employer link beside it, `apply_url`) names an employer posting, is a
  company's own site, or is a short link that lands on one (grnh.se, prng.co, appcast).
- `board`: only a job board or aggregator listing is known (LinkedIn, Indeed, Glassdoor,
  ZipRecruiter, WhatJobs, Telegram, ...). Dedup can't safely tell two board listings of one job apart,
  and you apply through the board.
- `easy_apply`: a board listing known to have no employer link at all, applied to on the board itself:
  LinkedIn Easy Apply (found by the LinkedIn lookup), a levels.fyi job whose page data names no
  apply link (levels_jobs.py), and Behance, Hollylist and Wana Create postings with no employer link
  (job_boards.py). Kept when the links alone would say `board`. The dashboard shows it as Direct.

A host not in `BOARD_HOSTS` counts as the company's own site: a board found in the data that is
missing from the list is added to it.
"""
from urllib.parse import urlparse

from backend.scraper._shared.postings import _host, _is, is_employer_key, is_short_link, posting_key, unwrap

DIRECT = "direct"
BOARD = "board"
EASY_APPLY = "easy_apply"

BOARD_HOSTS = (
    "linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com", "levels.fyi", "jobright.ai",
    "caribbeanjobs.com", "trulyremotework.com", "whatjobs.com", "t.me", "hackajob.com", "haystack.cv",
    "swooped.co", "jobsyn.org", "dice.com", "monster.com", "simplyhired.com", "builtin.com",
    "wellfound.com", "remocate.app", "teletype.in", "behance.net", "hollylist.com", "wanacreate.art",
    "dribbble.com", "artstation.com", "workwithindies.com", "thejobsapi.com", "himalayas.app", "eluta.ca",
    "welcometothejungle.com", "hiring.cafe", "hiringcafe.com", "remoterocketship.com",
    "lnkd.in",   # LinkedIn's short link lands on LinkedIn
)


def _on_board(url: str) -> bool:
    try:
        host = _host(urlparse(unwrap(url)))
    except Exception:
        return True
    return not host or any(_is(host, b) for b in BOARD_HOSTS)


def link_kind(url, apply_url) -> str:
    """`direct` or `board` for a job's links (see the module docstring)."""
    for link in (apply_url, url):
        if link and is_employer_key(posting_key(link)):
            return DIRECT
    # `apply_url` only ever holds the employer's link: a company site without a known system counts
    if apply_url and not _on_board(apply_url):
        return DIRECT
    if not url or _on_board(url):
        return BOARD
    return DIRECT   # a company's own site, or a short link (grnh.se, prng.co, appcast) that lands on one


def classify(job) -> None:
    """Set `job.link_kind` from its links (an Easy Apply row stays Easy Apply while its links say
    board), and the stored apply target (store_apply_target)."""
    kind = link_kind(job.url, job.apply_url)
    if not (kind == BOARD and job.link_kind == EASY_APPLY):
        job.link_kind = kind
    store_apply_target(job)


def note_linkedin_apply(job, mode) -> None:
    """What LinkedIn's page says about a LinkedIn row with no employer link: `onsite` (Easy Apply)
    makes it `easy_apply`; `offsite` (the company's site, its link hidden) stores `linkedin_offsite`."""
    if job.apply_url or job.link_kind not in (BOARD, EASY_APPLY, None):
        return
    if mode == "onsite":
        job.link_kind = EASY_APPLY
    elif mode == "offsite" and job.link_kind != EASY_APPLY:
        job.apply_ats = LINKEDIN_OFFSITE
    store_apply_target(job)


def mark_easy_apply(job) -> None:
    """A board listing that has no employer link: you apply on the board itself."""
    job.link_kind = EASY_APPLY
    store_apply_target(job)


def job_link(job):
    """The link to open, fetch or cache for a job: the employer's (`apply_url`, which only ever
    holds an employer link: posting_links.employer_link and the LinkedIn lookup) when there is
    one, else the job's own. `url` itself is never rewritten; it stays the import and dedup identity."""
    if job is None:
        return None
    # a description fetch passes a stand-in (SimpleNamespace) that carries only `url`
    return getattr(job, "apply_url", None) or getattr(job, "url", None)


# Raise when apply_target changes: seed.migrate_apply_targets stores every job again.
APPLY_TARGETS_VERSION = 1
LINKEDIN_OFFSITE = "linkedin_offsite"   # LinkedIn's page says "Apply on company website"

# Posting key kinds of first-party career sites (postings.py), not of an applicant system.
_OWN_SITE_KINDS = {"site", "amazon", "apple", "google", "microsoft", "meta"}
# Applicant systems known by their host alone, for a link whose posting key is unknown.
_ATS_HOSTS = {
    "taleo.net": "taleo", "myworkdayjobs.com": "workday", "myworkdaysite.com": "workday",
    "greenhouse.io": "greenhouse", "lever.co": "lever", "ashbyhq.com": "ashby",
    "icims.com": "icims", "smartrecruiters.com": "smartrecruiters", "workable.com": "workable",
    "jobvite.com": "jobvite", "successfactors.com": "successfactors", "oraclecloud.com": "oracle",
    "dayforcehcm.com": "dayforce", "ultipro.com": "ultipro", "applytojob.com": "jazzhr",
    "bamboohr.com": "bamboohr", "recruitee.com": "recruitee", "teamtailor.com": "teamtailor",
    "personio.de": "personio", "personio.com": "personio", "breezy.hr": "breezy",
    "rippling.com": "rippling", "eightfold.ai": "eightfold",
}
# Whether the system asks you to sign in or create an account before you can apply ("usually":
# an employer can change it). A system missing here is not known: None.
NEEDS_ACCOUNT = {
    "taleo": True, "workday": True, "successfactors": True, "icims": True,
    "linkedin_easy_apply": False,   # it needs the LinkedIn sign-in: needs_linkedin_session
    "greenhouse": False, "lever": False, "ashby": False, "smartrecruiters": False,
    "workable": False, "jobvite": False, "jazzhr": False, "bamboohr": False, "recruitee": False,
    "teamtailor": False, "personio": False, "breezy": False, "rippling": False, "gem": False,
}


def _ats_of(link):
    """The applicant system a link names (`taleo`), `company_site`, or None for a board."""
    if not link or _on_board(link):
        return None
    kind = (posting_key(link) or ":").split(":", 1)[0]
    if kind and kind not in _OWN_SITE_KINDS:
        return kind
    host = _host(urlparse(unwrap(link)))
    if is_short_link(link):   # where a tracker lands is not known until it is followed
        return "greenhouse" if host == "grnh.se" else None
    return next((ats for domain, ats in _ATS_HOSTS.items() if _is(host, domain)), "company_site")


def apply_target(job) -> dict:
    """Where a job's application goes, from its links (no fetch):

    - `apply_ats`: the applicant system (`taleo`, `workday`, `greenhouse`, `ashby`, `lever`, ...),
      `linkedin_easy_apply`, `linkedin_offsite` (LinkedIn's page sends you to the company's site
      and names that link only to a signed-in session; kept from the open check), `board` (another
      board's own form), `company_site` (an employer site with no known system), or None when only
      a board listing is known.
    - `needs_account`: True / False from NEEDS_ACCOUNT, None when not known.
    - `needs_linkedin_session`: True when you apply through LinkedIn's signed-in page.
    - `apply_link`: the link to open (job_link).
    """
    link = job_link(job)
    ats = _ats_of(getattr(job, "apply_url", None)) or _ats_of(getattr(job, "url", None))
    on_linkedin = (posting_key(link) or "").startswith("linkedin:")
    if ats is None and getattr(job, "link_kind", None) == EASY_APPLY:
        ats = "linkedin_easy_apply" if on_linkedin else BOARD
    if ats is None and on_linkedin and getattr(job, "apply_ats", None) == LINKEDIN_OFFSITE:
        ats = LINKEDIN_OFFSITE
    return {"apply_ats": ats, "needs_account": NEEDS_ACCOUNT.get(ats),
            "needs_linkedin_session": ats in ("linkedin_easy_apply", LINKEDIN_OFFSITE),
            "apply_link": link}


def store_apply_target(job) -> None:
    """Keep `apply_ats` and `needs_account` on the job, for list filters."""
    target = apply_target(job)
    job.apply_ats, job.needs_account = target["apply_ats"], target["needs_account"]


def apply_reason(job, ats, lookup_problem=None):
    """Why `apply_ats` names no system, for the open check's reply; None when it names one."""
    if ats not in (None, LINKEDIN_OFFSITE, "company_site"):
        return None
    link = job_link(job)
    if ats == "company_site":
        return "an employer site with no known applicant system: open apply_link to see the form"
    if ats == LINKEDIN_OFFSITE or (posting_key(link) or "").startswith("linkedin:"):
        why = ("LinkedIn sends you to the company's website" if ats == LINKEDIN_OFFSITE
               else "LinkedIn's page has not said yet how you apply")
        found = (f"the LinkedIn lookup, which finds the employer's link, is off: {lookup_problem}"
                 if lookup_problem else "the LinkedIn lookup has not found the employer's link yet")
        return f"{why}; LinkedIn names that link only to a signed-in session, and {found}"
    if not link:
        return "the job has no link"
    if is_short_link(link):
        return "a tracking link: where it lands is not known until it is followed"
    host = _host(urlparse(unwrap(link)))
    return f"only a job board listing is known ({host}): open apply_link to find the employer's form"
