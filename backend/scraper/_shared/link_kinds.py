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
    "dribbble.com", "artstation.com", "workwithindies.com", "himalayas.app", "eluta.ca",
    "welcometothejungle.com",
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
    """Set `job.link_kind` from its links; an Easy Apply row stays Easy Apply while its links say board."""
    kind = link_kind(job.url, job.apply_url)
    if kind == BOARD and job.link_kind == EASY_APPLY:
        return
    job.link_kind = kind


def job_link(job):
    """The link to open, fetch or cache for a job: the employer's (`apply_url`, which only ever
    holds an employer link: posting_links.employer_link and the LinkedIn lookup) when there is
    one, else the job's own. `url` itself is never rewritten; it stays the import and dedup identity."""
    if job is None:
        return None
    # a description fetch passes a stand-in (SimpleNamespace) that carries only `url`
    return getattr(job, "apply_url", None) or getattr(job, "url", None)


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
    "linkedin_easy_apply": True,   # the LinkedIn sign-in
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
    """Where a job's application goes, from its links alone (no fetch):

    - `apply_ats`: the applicant system (`taleo`, `workday`, `greenhouse`, `ashby`, `lever`, ...),
      `linkedin_easy_apply`, `board` (another board's own form), `company_site` (an employer site
      with no known system), or None when only a board listing is known (LinkedIn names the
      employer's link only to a signed-in session: the LinkedIn lookup finds it).
    - `needs_account`: True / False from NEEDS_ACCOUNT, None when not known.
    - `apply_link`: the link to open (job_link).
    """
    link = job_link(job)
    ats = _ats_of(getattr(job, "apply_url", None)) or _ats_of(getattr(job, "url", None))
    if ats is None and getattr(job, "link_kind", None) == EASY_APPLY:
        ats = "linkedin_easy_apply" if (posting_key(link) or "").startswith("linkedin:") else BOARD
    return {"apply_ats": ats, "needs_account": NEEDS_ACCOUNT.get(ats), "apply_link": link}
