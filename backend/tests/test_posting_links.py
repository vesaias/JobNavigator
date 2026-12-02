"""posting_links.py: a new job that repeats a posting the feed has is stored as its duplicate."""
from datetime import datetime, timedelta, timezone

from backend.models.db import Account, Job
from backend.scraper._shared.dedup import make_content_hash, make_external_id
from backend.tests.test_same_role import BODY


def _job(db, url, company="Twitch", title="Sr. Product Manager, Commerce", source="jobright",
         status="new", apply_url=None, days_old=0, commit=True, description=None, location=None, city=None):
    job = Job(external_id=make_external_id(company, title, url), content_hash=make_content_hash(company, title),
              company=company, title=title, url=url, apply_url=apply_url, source=source, status=status,
              seen=False, saved=status == "saved", description=description, location=location)
    if city:
        job.loc_country, job.loc_region, job.loc_city = "US", city[1], city[0]
    if days_old:
        job.discovered_at = datetime.now(timezone.utc) - timedelta(days=days_old)
    db.add(job)
    if commit:
        db.commit()
    return job


def test_two_spellings_of_one_greenhouse_posting_are_one_job(test_db):
    first = _job(test_db, "https://job-boards.greenhouse.io/twitch/jobs/8686811002", source="levels_fyi")
    again = _job(test_db, "https://boards.greenhouse.io/embed/job_app?token=8686811002&utm_source=jobright")
    other = _job(test_db, "https://boards.greenhouse.io/embed/job_app?token=8686812002&utm_source=jobright")

    assert first.posting_key == again.posting_key == "greenhouse:8686811002"
    assert again.status == "ignored" and again.duplicate_of == first.id
    assert first.status == "new" and first.duplicate_of is None
    assert other.status == "new", "a different posting id is a different job"


def test_copies_in_one_flush_link_to_the_first(test_db):
    a = _job(test_db, "https://jobs.citi.com/job/new-york/ach-product-lead/287/96335791200", commit=False)
    b = _job(test_db, "https://jobs.citi.com/job/-/-/287/96335791200?source=APPLICANT_SOURCE-3-354", commit=False)
    test_db.commit()
    assert b.status == "ignored" and b.duplicate_of == a.id


def test_a_listing_with_the_postings_text_is_its_copy(test_db):
    """Rule 2: a LinkedIn listing, same company + title and the same text as an employer posting."""
    posting = _job(test_db, "https://jobs.ashbyhq.com/airwallex/1965a683-76f3-430a-9eb5-68456de0f121",
                   company="Airwallex", title="Senior Product Manager", source="direct", description=BODY)
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/senior-product-manager-at-airwallex-4445868057",
                   company="Airwallex", title="Senior Product Manager", source="levels_fyi", description=BODY)
    assert listing.posting_key == "linkedin:4445868057"
    assert listing.status == "ignored" and listing.duplicate_of == posting.id


def test_a_title_alone_proves_nothing(test_db):
    """Adobe: a LinkedIn "Senior Product Manager" without a text is not the Workday one; nor is a
    listing whose text differs (Capital One's two "Business Manager - US Card" roles)."""
    _job(test_db, "https://adobe.wd5.myworkdayjobs.com/x/job/San-Jose/Senior-Product-Manager_R170469-1",
         company="Adobe", title="Senior Product Manager", source="direct", description=BODY)
    bare = _job(test_db, "https://www.linkedin.com/jobs/view/4453748020", company="Adobe",
                title="Senior Product Manager", source="jobspy_linkedin")
    other = _job(test_db, "https://www.linkedin.com/jobs/view/4453748021", company="Adobe",
                 title="Senior Product Manager", source="levels_fyi",
                 description=BODY.replace("card issuing", "merchant onboarding"))
    assert bare.status == "new" and other.status == "new"


def test_a_role_is_not_matched_to_an_old_posting(test_db):
    _job(test_db, "https://jobs.lever.co/acme/1cafb489-9cae-4417-b272-832617484de0",
         company="Acme", title="PM", days_old=70, description=BODY)
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="Acme", title="PM",
                   description=BODY)
    assert listing.status == "new"


def test_one_role_listed_per_city_is_one_job(test_db):
    """Wells Fargo, Axon, Brex: the same text under a new id per city; and Amazon's several openings."""
    first = _job(test_db, "https://job-boards.greenhouse.io/axon/jobs/7805142003", company="Axon",
                 title="Senior Product Manager", location="Seattle, Washington, United States",
                 description=BODY + " Ref R-482211-8. Seattle, Washington. $205,200.")
    second = _job(test_db, "https://job-boards.greenhouse.io/axon/jobs/7805135003", company="Axon",
                  title="Senior Product Manager", location="New York, New York, United States",
                  description=BODY + " Ref R-482211-3. New York, New York. $171,000.")
    assert second.status == "ignored" and second.duplicate_of == first.id


def test_one_other_word_keeps_two_roles(test_db):
    """Apple's Employee Experience PMs differ only in the area they name; Cisco's in the years asked."""
    a = _job(test_db, "https://jobs.apple.com/en-us/details/200677442-0670/x", company="Apple", title="PM",
             description=BODY.replace("card issuing", "legal tooling"))
    b = _job(test_db, "https://jobs.apple.com/en-us/details/200677429-0670/x", company="Apple", title="PM",
             description=BODY.replace("card issuing", "music tooling"))
    c = _job(test_db, "https://jobs.apple.com/en-us/details/200677386-0670/x", company="Apple", title="PM",
             description=BODY.replace("card issuing", "legal tooling").replace("5+ years", "8+ years"))
    assert a.status == b.status == c.status == "new"


def test_a_company_template_is_not_proof(test_db):
    """Sierra uses one text for its Spanish- and Portuguese-speaking strategists, so the text tells
    nothing about two postings with one of those titles either."""
    _job(test_db, "https://jobs.ashbyhq.com/Sierra/83a88812-d488-4a24-bb39-e1b0aa6dd240", company="Sierra",
         title="Strategist (Spanish speaking)", description=BODY)
    a = _job(test_db, "https://jobs.ashbyhq.com/Sierra/d7febb53-07d2-44fb-8cd0-7e5a011fdf24", company="Sierra",
             title="Strategist (Portuguese speaking)", description=BODY)
    b = _job(test_db, "https://jobs.ashbyhq.com/Sierra/66165ead-ae40-420a-93ff-aa6a5864462a", company="Sierra",
             title="Strategist (Portuguese speaking)", description=BODY)
    assert a.status == b.status == "new"


def test_a_role_in_one_flush_links_to_the_first(test_db):
    a = _job(test_db, "https://www.amazon.jobs/en/jobs/10566262/x", company="Amazon", title="Sr. PM",
             description=BODY, commit=False)
    b = _job(test_db, "https://www.amazon.jobs/en/jobs/10566263/x", company="Amazon", title="Sr. PM",
             description=BODY, commit=False)
    test_db.commit()
    assert b.status == "ignored" and b.duplicate_of == a.id


def test_two_employer_postings_with_one_title_stay_two_jobs(test_db):
    """Adobe lists the same title under many requisitions; only the key says they are one."""
    a = _job(test_db, "https://adobe.wd5.myworkdayjobs.com/x/job/San-Jose/Senior-Product-Manager_R171155",
             company="Adobe", title="Senior Product Manager", source="direct")
    b = _job(test_db, "https://adobe.wd5.myworkdayjobs.com/x/job/San-Jose/Senior-Product-Manager_R167610",
             company="Adobe", title="Senior Product Manager", source="direct")
    assert a.status == b.status == "new"


def test_the_employer_posting_takes_over_an_untouched_listing(test_db):
    """Rule 3: the listing came first; when the employer's posting arrives, the listing is the copy."""
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="Acme", title="PM",
                   source="levels_fyi", description=BODY)
    bare = _job(test_db, "https://www.linkedin.com/jobs/view/4461186968", company="Acme", title="PM",
                source="jobspy_linkedin")
    posting = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM",
                   source="direct", description=BODY)
    test_db.refresh(bare)
    test_db.refresh(listing)
    assert bare.status == "new", "a listing without text is not proven a copy"
    assert posting.status == "new"
    assert listing.status == "ignored" and listing.duplicate_of == posting.id


def test_a_saved_listing_keeps_the_role(test_db):
    """The user saved the Indeed listing: the employer's posting of that role is its copy, and a row
    created saved (the extension's save) is never hidden itself."""
    saved = _job(test_db, "https://www.indeed.com/viewjob?jk=0362e90102d8ac2c", company="Acme", title="PM",
                 source="jobspy_indeed", status="saved", description=BODY)
    again = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="Acme", title="PM",
                 source="extension", status="saved", description=BODY)
    posting = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM",
                   source="direct", description=BODY)
    test_db.refresh(saved)
    assert saved.status == "saved" and saved.duplicate_of is None
    assert again.status == "saved" and again.duplicate_of is None
    assert posting.status == "ignored" and posting.duplicate_of == saved.id


def test_an_indeed_row_with_an_employer_link_joins_the_company_scrape(test_db):
    posting = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM",
                   source="direct")
    row = _job(test_db, "https://www.indeed.com/viewjob?jk=0362e90102d8ac2c", company="Acme Inc", title="PM",
               source="jobspy_indeed", apply_url="https://boards.greenhouse.io/acme/jobs/4012345?gh_src=x")
    assert row.posting_key == "greenhouse:4012345"
    assert row.duplicate_of == posting.id


def test_a_wrapped_link_gets_its_employer_link_and_key(test_db):
    job = _job(test_db, "https://ad.doubleclick.net/ddm/clk/464361346;269716711;m?"
                        "https://jobs.crateandbarrel.com/job/-/-/351/95352458448?utm_source=linkedin.com",
               company="Crate & Barrel", title="PM", source="linkedin_extension")
    assert job.posting_key == "talentbrew:351:95352458448"
    assert job.apply_url.startswith("https://jobs.crateandbarrel.com/job/-/-/351/95352458448")


def test_the_original_gets_the_employer_link_it_lacked(test_db):
    """The same Indeed listing again, now with the employer's link: it joins the listing, and the
    listing (saved, so it stays) takes the employer's link and key."""
    listing = _job(test_db, "https://www.indeed.com/viewjob?jk=0362e90102d8ac2c", company="Acme", title="PM",
                   source="jobspy_indeed", status="saved")
    again = _job(test_db, "https://www.indeed.com/viewjob?jk=0362E90102D8AC2C&vjs=3", company="Acme", title="PM",
                 source="jobspy_indeed", apply_url="https://jobs.lever.co/acme/1cafb489-9cae-4417-b272-832617484de0")
    test_db.refresh(listing)
    assert again.status == "ignored" and again.duplicate_of == listing.id
    assert listing.status == "saved"
    assert listing.apply_url == "https://jobs.lever.co/acme/1cafb489-9cae-4417-b272-832617484de0"
    assert listing.posting_key == "lever:1cafb489-9cae-4417-b272-832617484de0"
    assert listing.link_kind == "direct", "the original that takes its copy's employer link turns direct"


def test_filtered_rows_are_neither_linked_nor_targets(test_db):
    ignored = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", status="ignored")
    visible = _job(test_db, "https://boards.greenhouse.io/acme/jobs/4012345?gh_src=x")
    assert ignored.posting_key == "greenhouse:4012345", "an ignored row is still keyed"
    assert visible.status == "new" and visible.duplicate_of is None


def test_another_accounts_posting_is_never_the_original(test_db):
    from backend.accounts.context import use_account
    _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345")
    partner = Account(name="Partner", role="member")
    test_db.add(partner)
    test_db.commit()
    with use_account(partner.id, test_db):
        theirs = _job(test_db, "https://boards.greenhouse.io/acme/jobs/4012345?gh_src=x")
        assert theirs.account_id == partner.id
        assert theirs.status == "new" and theirs.duplicate_of is None


def test_the_api_lists_where_else_a_posting_was_found(test_db, api_client):
    from backend.models.db import Setting
    test_db.add(Setting(key="dashboard_api_key", value=""))
    test_db.commit()
    first = _job(test_db, "https://job-boards.greenhouse.io/twitch/jobs/8686811002", source="levels_fyi")
    _job(test_db, "https://boards.greenhouse.io/embed/job_app?token=8686811002", source="jobright")

    body = api_client.get(f"/api/jobs/{first.id}").json()
    assert body["posting_key"] == "greenhouse:8686811002"
    assert body["also_on"] == [{"source": "jobright", "url": "https://boards.greenhouse.io/embed/job_app?token=8686811002",
                                "location": None}]
    listed = api_client.get("/api/jobs?status=new&limit=50").json()["jobs"]
    assert [j["id"] for j in listed] == [str(first.id)], "the feed hides the duplicate"
    assert listed[0]["also_on"][0]["source"] == "jobright"


def test_saving_another_spelling_from_the_extension_finds_the_posting(test_db, api_client):
    from backend.models.db import Setting
    test_db.add(Setting(key="dashboard_api_key", value=""))
    test_db.commit()
    first = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM")
    out = api_client.post("/api/jobs/save-from-extension", json={
        "title": "Product Manager", "company": "Acme Corp",
        "url": "https://careers.acme.com/open-roles?gh_jid=4012345"}).json()
    assert out["id"] == str(first.id) and out["new"] is False


def test_counts_as_new():
    from backend.scraper._shared.posting_links import counts_as_new
    assert counts_as_new(Job(status="new"))
    assert not counts_as_new(Job(status="ignored"))


def test_backfill_keys_and_links_untouched_copies(test_db):
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    from backend.accounts.context import unscoped
    from backend.accounts.settings import install_row
    from backend.scraper._shared import posting_links

    # rows stored before 3.1: no keys, no linking (the listener is bypassed)
    saved_hook = posting_links.find_original
    posting_links.find_original = lambda *a, **k: (None, None)
    posting_links_listing = posting_links.listing_copies
    posting_links.listing_copies = lambda *a, **k: []
    try:
        old = _job(test_db, "https://job-boards.greenhouse.io/twitch/jobs/8686811002", days_old=5)
        applied = _job(test_db, "https://boards.greenhouse.io/embed/job_app?token=8686811002", status="applied")
        copy = _job(test_db, "https://job-boards.greenhouse.io/embed/job_app?for=twitch&token=8686811002")
    finally:
        posting_links.find_original = saved_hook
        posting_links.listing_copies = posting_links_listing
    for j in (old, applied, copy):
        j.posting_key = None
    test_db.commit()

    with unscoped():
        out = migrate_posting_keys(test_db)
        from backend.scraper._shared.postings import READER_VERSION
        assert install_row(test_db, POSTING_KEYS_MIGRATED_KEY).value == str(READER_VERSION)
        assert migrate_posting_keys(test_db) == {}, "runs once per reader version"
    assert out == {"rekeyed": 3, "unlinked": 0, "linked": 2}
    for j in (old, applied, copy):
        test_db.refresh(j)
    assert applied.status == "applied" and applied.duplicate_of is None, "the applied row keeps the posting"
    assert old.status == "ignored" and old.duplicate_of == applied.id
    assert copy.status == "ignored" and copy.duplicate_of == applied.id


def _stored(db, *jobs):
    """Store rows as an older version did: the listener's linking is bypassed."""
    from backend.scraper._shared import posting_links
    saved = posting_links.find_original, posting_links.listing_copies
    posting_links.find_original = lambda *a, **k: (None, None)
    posting_links.listing_copies = lambda *a, **k: []
    try:
        return [_job(db, *a, **k) for a, k in jobs]
    finally:
        posting_links.find_original, posting_links.listing_copies = saved


def test_backfill_v2_unlinks_title_only_copies_and_links_proven_roles(test_db):
    """3.1 linked a listing by title alone; 3.2 keeps that only with the same text, keys stored jobs
    again (Apple's role number, DocuSign's iCIMS id) and links untouched copies of one role."""
    from backend.accounts.context import unscoped
    from backend.models.db import Setting
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    posting, guess, nyc, cupertino, site, icims, per_city_a, per_city_b, acted = _stored(test_db,
        (("https://adobe.wd5.myworkdayjobs.com/x/job/San-Jose/Senior-Product-Manager_R170469-1",),
         dict(company="Adobe", title="SPM", description=BODY, days_old=3)),
        (("https://www.linkedin.com/jobs/view/4453748020",), dict(company="Adobe", title="SPM")),
        (("https://jobs.apple.com/en-us/details/200684524-2459/x",), dict(company="Apple", title="PPM", days_old=2)),
        (("https://jobs.apple.com/en-us/details/200684524-0836/x",), dict(company="Apple", title="PPM")),
        (("https://careers.docusign.com/jobs/30296",), dict(company="Docusign", title="GPM", days_old=2)),
        (("https://uscareers-docusign.icims.com/jobs/30296/x/job",), dict(company="Docusign", title="GPM")),
        (("https://www.linkedin.com/jobs/view/4464482250",),
         dict(company="Wells Fargo", title="LPM", description=BODY, location="Wilmington, DE", days_old=1)),
        (("https://www.linkedin.com/jobs/view/4464485175",),
         dict(company="Wells Fargo", title="LPM", description=BODY, location="Irving, TX")),
        (("https://www.linkedin.com/jobs/view/4464485176",),
         dict(company="Wells Fargo", title="LPM", description=BODY, location="Columbus, OH", status="skip")),
    )
    guess.status, guess.duplicate_of = "ignored", posting.id  # the 3.1 title-only link
    nyc.posting_key, cupertino.posting_key = "apple:200684524-2459", "apple:200684524-0836"  # 3.1 keys
    site.posting_key = "site:careers.docusign.com:30296"
    test_db.query(Setting).filter(Setting.key == POSTING_KEYS_MIGRATED_KEY).delete()
    test_db.add(Setting(key=POSTING_KEYS_MIGRATED_KEY, value="1"))
    test_db.commit()

    with unscoped():
        out = migrate_posting_keys(test_db)
    assert out["unlinked"] == 1 and out["linked"] == 3
    for j in (guess, nyc, cupertino, site, icims, per_city_a, per_city_b, acted):
        test_db.refresh(j)
    assert guess.status == "new" and guess.duplicate_of is None, "a title alone proves nothing"
    assert nyc.posting_key == cupertino.posting_key == "apple:200684524"
    assert cupertino.duplicate_of == nyc.id
    assert site.posting_key == icims.posting_key == "icims:uscareers-docusign:30296"
    assert icims.duplicate_of == site.id
    assert acted.status == "skip" and acted.duplicate_of is None, "a row the user acted on is never moved"
    # skipped in Columbus: Wilmington stays in the feed (and says so), Irving goes under Wilmington
    assert per_city_a.status == "new" and per_city_a.same_role_as == acted.id
    assert per_city_b.duplicate_of == per_city_a.id


def test_backfill_keeps_an_employer_key_taken_over_from_a_copy(test_db):
    from backend.accounts.context import unscoped
    from backend.seed import migrate_posting_keys
    (listing,) = _stored(test_db, (("https://www.linkedin.com/jobs/view/4461186967",), dict(company="Acme", title="PM")))
    listing.posting_key = "greenhouse:4012345"
    test_db.commit()
    with unscoped():
        migrate_posting_keys(test_db)
    test_db.refresh(listing)
    assert listing.posting_key == "greenhouse:4012345"


WD = "https://wf.wd1.myworkdayjobs.com/WellsFargoJobs/job/{}/Lead-Product-Manager_R-505105"


def test_a_role_skipped_in_one_city_shows_in_another(test_db):
    """You skipped the Seattle listing because of the city; the same requisition in New York may
    fit, so it stays in the feed and says where you skipped it. Seattle again stays hidden."""
    skipped = _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM", status="skip",
                   location="Seattle, WA", city=("Seattle", "WA"), days_old=5)
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"))
    again = _job(test_db, WD.format("Seattle-Washington"), company="Wells Fargo", title="LPM",
                 location="Seattle, Washington", city=("Seattle", "WA"))
    assert ny.status == "new" and ny.duplicate_of is None and ny.same_role_as == skipped.id
    assert again.status == "ignored", "the same place as the skipped row stays hidden"
    assert again.duplicate_of in (skipped.id, ny.id)


def test_a_role_skipped_elsewhere_by_text_too(test_db):
    """Rule 2 (same text, another id) follows the same rule; without parsed places any
    difference in the location text counts."""
    skipped = _job(test_db, "https://job-boards.greenhouse.io/axon/jobs/7805142003", company="Axon",
                   title="SPM", status="skip", location="Seattle, WA", description=BODY, days_old=3)
    ny = _job(test_db, "https://job-boards.greenhouse.io/axon/jobs/7805135003", company="Axon",
              title="SPM", location="New York, NY", description=BODY)
    assert ny.status == "new" and ny.same_role_as == skipped.id


def test_a_role_saved_or_applied_elsewhere_stays_hidden(test_db):
    """You are already on that role: another city's copy goes under it as before."""
    applied = _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM", status="applied",
                   location="Seattle, WA", city=("Seattle", "WA"))
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"))
    assert ny.status == "ignored" and ny.duplicate_of == applied.id and ny.same_role_as is None


def test_a_visible_copy_in_the_same_place_is_preferred_over_the_skip(test_db):
    """Skipped in Seattle, already shown in New York: a second New York copy goes under that one."""
    _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM", status="skip",
         location="Seattle, WA", city=("Seattle", "WA"), days_old=5)
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"), days_old=1)
    ny2 = _job(test_db, WD.format("New-York-City"), company="Wells Fargo", title="LPM",
               location="New York, NY", city=("New York", "NY"))
    assert ny2.status == "ignored" and ny2.duplicate_of == ny.id


GH = "https://job-boards.greenhouse.io/supabase/jobs/7001"
GH2 = "https://boards.greenhouse.io/embed/job_app?token=7001"


def test_one_posting_with_another_spelling_of_its_place_stays_skipped(test_db):
    """Supabase's own board says "Remote, Global", TrulyRemote says "Worldwide (Fully Remote)":
    one posting key, one application. The user skipped it, so the copy stays hidden."""
    skipped = _job(test_db, GH, company="Supabase", title="Platform Engineer", source="direct",
                   status="skip", location="Remote, Global", days_old=2)
    copy = _job(test_db, GH2, company="Supabase", title="Platform Engineer",
                source="trulyremote", location="Worldwide (Fully Remote)")
    assert copy.status == "ignored" and copy.duplicate_of == skipped.id and copy.same_role_as is None


def test_one_posting_named_by_country_on_one_board_and_city_on_another_stays_skipped(test_db):
    skipped = _job(test_db, GH, company="Empyrean", title="DevOps Engineer", source="jobspy_indeed",
                   status="skip", location="Remote, USA", days_old=2, commit=False)
    skipped.loc_country = "US"
    test_db.commit()
    copy = _job(test_db, GH2, company="Empyrean", title="DevOps Engineer",
                source="jobspy_indeed", location="Houston, TX, USA", city=("Houston", "TX"))
    assert copy.status == "ignored" and copy.duplicate_of == skipped.id


def test_backfill_hides_a_copy_of_the_skipped_posting_shown_by_v11(test_db):
    """Reader version 11 showed such copies with `same_role_as`; version 12 hides them again."""
    from backend.accounts.context import unscoped
    from backend.models.db import Setting
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    skipped, copy = _stored(test_db,
        ((GH,), dict(company="Supabase", title="Platform Engineer", source="direct", status="skip",
                     location="Remote, Global", days_old=2)),
        ((GH2,), dict(company="Supabase", title="Platform Engineer",
                                                 source="trulyremote", location="Worldwide (Fully Remote)")))
    copy.same_role_as = skipped.id
    test_db.query(Setting).filter(Setting.key == POSTING_KEYS_MIGRATED_KEY).delete()
    test_db.add(Setting(key=POSTING_KEYS_MIGRATED_KEY, value="11"))
    test_db.commit()
    with unscoped():
        out = migrate_posting_keys(test_db)
    test_db.refresh(copy)
    assert out["linked"] == 1
    assert copy.status == "ignored" and copy.duplicate_of == skipped.id


def test_backfill_shows_a_copy_hidden_under_a_role_skipped_elsewhere(test_db, api_client):
    from backend.accounts.context import unscoped
    from backend.models.db import Setting
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    test_db.add(Setting(key="dashboard_api_key", value=""))
    skipped, ny = _stored(test_db,
        ((WD.format("SEATTLE-WA"),), dict(company="Wells Fargo", title="LPM", status="skip",
                                          location="Seattle, WA", city=("Seattle", "WA"), days_old=2)),
        ((WD.format("NEW-YORK-NY"),), dict(company="Wells Fargo", title="LPM",
                                           location="New York, NY", city=("New York", "NY"))))
    ny.status, ny.duplicate_of = "ignored", skipped.id   # hidden by the 3.2 rules
    test_db.query(Setting).filter(Setting.key == POSTING_KEYS_MIGRATED_KEY).delete()
    test_db.add(Setting(key=POSTING_KEYS_MIGRATED_KEY, value="2"))
    test_db.commit()
    with unscoped():
        out = migrate_posting_keys(test_db)
    test_db.refresh(ny)
    assert out["unlinked"] == 1
    assert ny.status == "new" and ny.duplicate_of is None and ny.same_role_as == skipped.id
    body = api_client.get(f"/api/jobs/{ny.id}").json()
    assert body["same_role_skipped"] == {"id": str(skipped.id), "location": "Seattle, WA"}


def test_new_jobs_get_their_link_kind(test_db):
    posting = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM")
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="Acme", title="Other")
    ignored = _job(test_db, "https://www.linkedin.com/jobs/view/4461186968", company="Acme", title="X",
                   status="ignored")
    assert posting.link_kind == "direct" and listing.link_kind == "board" and ignored.link_kind == "board"


def test_backfill_keeps_easy_apply(test_db):
    from backend.accounts.context import unscoped
    from backend.models.db import Setting
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    easy, indeed = _stored(test_db,
        (("https://www.linkedin.com/jobs/view/4461186967",), dict(company="Acme", title="PM")),
        (("https://www.indeed.com/viewjob?jk=0362e90102d8ac2c",),
         dict(company="Acme", title="PM2", apply_url="https://boards.greenhouse.io/acme/jobs/4012345")))
    easy.link_kind, indeed.link_kind = "easy_apply", None
    test_db.query(Setting).filter(Setting.key == POSTING_KEYS_MIGRATED_KEY).delete()
    test_db.add(Setting(key=POSTING_KEYS_MIGRATED_KEY, value="3"))
    test_db.commit()
    with unscoped():
        migrate_posting_keys(test_db)
    test_db.refresh(easy)
    test_db.refresh(indeed)
    assert easy.link_kind == "easy_apply"
    assert indeed.link_kind == "direct"


# ── Task 10: three kinds of copies, each to Ignored (default) or New ─────────

def _copy_setting(db, kind, value):
    from backend.models.db import Setting
    db.add(Setting(key=f"dedup_copy_{kind}", value=value))
    db.commit()


def test_a_copy_in_the_same_city_is_ignored_and_listed(test_db, api_client):
    from backend.models.db import Setting
    test_db.add(Setting(key="dashboard_api_key", value=""))
    orig = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM",
                location="Seattle, WA", city=("Seattle", "WA"))
    copy = _job(test_db, "https://boards.greenhouse.io/embed/job_app?token=4012345", company="Acme", title="PM",
                location="Seattle, WA", city=("Seattle", "WA"))
    assert copy.status == "ignored" and copy.copy_kind == "link" and copy.duplicate_of == orig.id
    body = api_client.get(f"/api/jobs/{orig.id}").json()
    assert [a["url"] for a in body["also_on"]] == ["https://boards.greenhouse.io/embed/job_app?token=4012345"]


def test_another_city_is_its_own_kind_and_can_stay_in_the_feed(test_db):
    orig = _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM",
                location="Seattle, WA", city=("Seattle", "WA"), days_old=2)
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"))
    assert ny.status == "ignored" and ny.copy_kind == "city" and ny.duplicate_of == orig.id
    _copy_setting(test_db, "city", "new")
    austin = _job(test_db, WD.format("AUSTIN-TX"), company="Wells Fargo", title="LPM",
                  location="Austin, TX", city=("Austin", "TX"))
    assert austin.status == "new" and austin.copy_kind == "city" and austin.duplicate_of == orig.id


def test_a_repost_in_the_same_city_is_its_own_kind(test_db):
    _job(test_db, "https://www.amazon.jobs/en/jobs/10566262/x", company="Amazon", title="Sr. PM",
         description=BODY, location="Bellevue, WA", city=("Bellevue", "WA"))
    again = _job(test_db, "https://www.amazon.jobs/en/jobs/10566263/x", company="Amazon", title="Sr. PM",
                 description=BODY, location="Bellevue, WA", city=("Bellevue", "WA"))
    assert again.status == "ignored" and again.copy_kind == "repost"
    _copy_setting(test_db, "repost", "new")
    third = _job(test_db, "https://www.amazon.jobs/en/jobs/10566264/x", company="Amazon", title="Sr. PM",
                 description=BODY, location="Bellevue, WA", city=("Bellevue", "WA"))
    assert third.status == "new" and third.copy_kind == "repost"


def test_a_copy_left_in_the_feed_is_never_an_original(test_db):
    _copy_setting(test_db, "city", "new")
    orig = _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM",
                location="Seattle, WA", city=("Seattle", "WA"), days_old=2)
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"), days_old=1)
    ny2 = _job(test_db, WD.format("New-York-City"), company="Wells Fargo", title="LPM",
               location="New York, NY", city=("New York", "NY"))
    assert ny.status == "new" and ny.duplicate_of == orig.id
    assert ny2.duplicate_of == orig.id and ny2.copy_kind == "city"


def test_a_copy_counts_as_new_only_when_it_stays_in_the_feed():
    from backend.scraper._shared.posting_links import counts_as_new
    assert counts_as_new(Job(status="new")) and not counts_as_new(Job(status="ignored"))


def test_backfill_turns_old_duplicates_into_classified_copies(test_db):
    from backend.accounts.context import unscoped
    from backend.models.db import Setting
    from backend.seed import POSTING_KEYS_MIGRATED_KEY, migrate_posting_keys
    orig, old = _stored(test_db,
        (("https://job-boards.greenhouse.io/acme/jobs/4012345",), dict(company="Acme", title="PM", days_old=2,
                                                                        location="Seattle, WA", city=("Seattle", "WA"))),
        (("https://boards.greenhouse.io/embed/job_app?token=4012345",), dict(company="Acme", title="PM",
                                                                             location="Seattle, WA", city=("Seattle", "WA"))))
    old.status, old.duplicate_of = "duplicate", orig.id   # the 3.2-dev status
    test_db.query(Setting).filter(Setting.key == POSTING_KEYS_MIGRATED_KEY).delete()
    test_db.add(Setting(key=POSTING_KEYS_MIGRATED_KEY, value="5"))
    test_db.commit()
    with unscoped():
        migrate_posting_keys(test_db)
    test_db.refresh(old)
    assert old.status == "ignored" and old.copy_kind == "link" and old.duplicate_of == orig.id


def test_the_api_names_a_copys_original(test_db, api_client):
    from backend.models.db import Setting
    test_db.add(Setting(key="dashboard_api_key", value=""))
    _copy_setting(test_db, "city", "new")
    orig = _job(test_db, WD.format("SEATTLE-WA"), company="Wells Fargo", title="LPM",
                location="Seattle, WA", city=("Seattle", "WA"), days_old=1)
    ny = _job(test_db, WD.format("NEW-YORK-NY"), company="Wells Fargo", title="LPM",
              location="New York, NY", city=("New York", "NY"))
    body = api_client.get(f"/api/jobs/{ny.id}").json()
    assert body["copy_kind"] == "city"
    assert body["copy_of"] == {"id": str(orig.id), "location": "Seattle, WA", "source": "jobright"}
    assert api_client.get(f"/api/jobs/{orig.id}").json()["copy_of"] is None


def test_a_title_variant_with_the_same_text_is_the_same_role(test_db):
    """PayPal posted one role as "Senior Lead Product Manager" and "Sr Lead Product Manager";
    the other spelling is not a second title using the company's template."""
    a = _job(test_db, "https://paypal.eightfold.ai/careers/job/274911111", company="PayPal",
             title="Senior Lead Product Manager", description=BODY)
    b = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="PayPal",
             title="Sr Lead Product Manager", source="levels_fyi", description=BODY)
    assert b.status == "ignored" and b.duplicate_of == a.id
    assert a.role_hash == b.role_hash and a.content_hash != b.content_hash


def test_a_title_variant_with_other_text_stays_a_job(test_db):
    _job(test_db, "https://paypal.eightfold.ai/careers/job/274911111", company="PayPal",
         title="Senior Lead Product Manager", description=BODY)
    b = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="PayPal",
             title="Sr Lead Product Manager", source="levels_fyi",
             description=BODY.replace("card issuing", "merchant onboarding"))
    assert b.status == "new"


def test_backfill_links_stored_title_variants(test_db):
    from backend.accounts.context import unscoped
    from backend.seed import migrate_posting_keys
    a, b = _stored(test_db,
        (("https://job-boards.greenhouse.io/digitalocean/jobs/7001",),
         dict(company="DigitalOcean", title="Principal Product Manager - Inference Engine", description=BODY, days_old=2)),
        (("https://www.linkedin.com/jobs/view/4461186968",),
         dict(company="DigitalOcean", title="Principal Product Manager, Inference Engine", description=BODY,
              source="levels_fyi")))
    for j in (a, b):
        j.role_hash = None   # stored before role_hash existed
    test_db.commit()
    with unscoped():
        out = migrate_posting_keys(test_db)
    test_db.refresh(a)
    test_db.refresh(b)
    assert out["linked"] == 1
    assert b.status == "ignored" and b.duplicate_of == a.id


def _city_text(city):
    return BODY + f" This role is based in our {city} office."


def test_a_role_per_city_named_only_in_the_text_is_a_city_copy(test_db):
    boston = _job(test_db, "https://job-boards.greenhouse.io/digitalocean/jobs/7101", company="DigitalOcean",
                  title="Staff PM", location="United States", description=_city_text("Boston"))
    denver = _job(test_db, "https://job-boards.greenhouse.io/digitalocean/jobs/7102", company="DigitalOcean",
                  title="Staff PM", location="United States", description=_city_text("Denver"))
    assert denver.duplicate_of == boston.id and denver.copy_kind == "city"


def test_a_role_skipped_in_a_city_only_the_text_names_shows_in_another(test_db):
    skipped = _job(test_db, "https://job-boards.greenhouse.io/digitalocean/jobs/7101", company="DigitalOcean",
                   title="Staff PM", location="United States", description=_city_text("Boston"),
                   status="skip", days_old=2)
    denver = _job(test_db, "https://job-boards.greenhouse.io/digitalocean/jobs/7102", company="DigitalOcean",
                  title="Staff PM", location="United States", description=_city_text("Denver"))
    assert denver.status == "new" and denver.duplicate_of is None and denver.same_role_as == skipped.id


def test_a_skipped_posting_stored_without_a_place_stays_skipped(test_db):
    """Uber's old list stored no location; the same posting read again from jobs.uber.com names
    New York City. A posting with no place cannot be elsewhere: the copy stays hidden."""
    skipped = _job(test_db, "https://www.uber.com/careers/list/160013", company="Uber", title="Lead PM - Catalog",
                   status="skip", days_old=30)
    again = _job(test_db, "https://jobs.uber.com/en/jobs/160013/", company="Uber", title="Lead PM - Catalog",
                 location="New York City, New York, United States", city=("New York", "NY"))
    assert again.posting_key == skipped.posting_key == "site:uber.com:160013"
    assert again.status == "ignored" and again.duplicate_of == skipped.id and again.same_role_as is None


def test_an_office_list_in_the_text_does_not_overrule_the_location(test_db):
    """Intuit: both postings are in Mountain View; their texts list slightly different offices."""
    skipped = _job(test_db, "https://jobs.intuit.com/job/mountain-view/staff-pm/27595/1001", company="Intuit",
                   title="Staff PM", location="Mountain View, CA", city=("Mountain View", "CA"),
                   description=_city_text("Seattle"), status="skip", days_old=2)
    again = _job(test_db, "https://jobs.intuit.com/job/mountain-view/staff-pm/27595/1002", company="Intuit",
                 title="Staff PM", location="Mountain View, CA", city=("Mountain View", "CA"),
                 description=_city_text("Ottawa"))
    assert again.status == "ignored" and again.duplicate_of == skipped.id and again.same_role_as is None


# ── 2026-11-29: copies found only by hand (Cognizant, Orion Digital, Insight Global) ─────────

def test_a_board_that_writes_the_company_longer_finds_the_copy(test_db):
    """Glassdoor names Cognizant "Cognizant Technology Solutions Corporation"; Indeed names it
    "Cognizant". The text is the same, so the Glassdoor row is a copy."""
    indeed = _job(test_db, "https://ca.indeed.com/viewjob?jk=ea350c71cecaca20", company="Cognizant",
                  title="DevOps Architect (IBM Sterling OMS Cloud Engineering)", source="jobspy_indeed",
                  apply_url="https://careers.cognizant.com/global-en/jobs/00071349901/devops-architect/",
                  description=BODY)
    glassdoor = _job(test_db, "https://www.glassdoor.com/job-listing/j?jl=1010338088968",
                     company="Cognizant Technology Solutions Corporation",
                     title="DevOps Architect (IBM Sterling OMS Cloud Engineering)", source="apify_glassdoor",
                     description=BODY)
    assert glassdoor.status == "ignored" and glassdoor.duplicate_of == indeed.id


def test_a_company_whose_name_only_starts_alike_is_not_a_copy(test_db):
    _job(test_db, "https://www.linkedin.com/jobs/view/4490921503", company="Insight Global", title="AI Engineer",
         source="jobspy_linkedin", description=BODY)
    other = _job(test_db, "https://www.linkedin.com/jobs/view/4490921504", company="Insight Enterprises",
                 title="AI Engineer", source="jobspy_linkedin", description=BODY)
    assert other.status == "new" and other.duplicate_of is None


def test_a_listing_stored_without_text_links_when_its_text_arrives(test_db):
    """JobSpy's LinkedIn fetch stopped answering, so the LinkedIn row had no text when it was stored;
    tailoring fetched it later. Then the row is the copy of the Indeed one it repeats."""
    indeed = _job(test_db, "https://ca.indeed.com/viewjob?jk=ea350c71cecaca20", company="Cognizant",
                  title="DevOps Architect", source="jobspy_indeed", description=BODY)
    linkedin = _job(test_db, "https://www.linkedin.com/jobs/view/4495349095", company="Cognizant",
                    title="DevOps Architect", source="jobspy_linkedin")
    assert linkedin.status == "new"
    linkedin.description = BODY
    test_db.commit()
    test_db.refresh(linkedin)
    assert linkedin.status == "ignored" and linkedin.duplicate_of == indeed.id


def test_a_listing_whose_text_arrives_after_the_employer_posting_is_its_copy(test_db):
    """Orion Digital: the LinkedIn listing (no text) came an hour before the employer's posting."""
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/4495576327", company="Orion Digital",
                   title="Senior Full Stack AI Engineer", source="jobspy_linkedin")
    posting = _job(test_db, "https://mogo.applytojob.com/apply/xkQgKnsKF5/Senior-Full-Stack-AI-Engineer",
                   company="Orion Digital", title="Senior Full Stack AI Engineer", source="jobspy_indeed",
                   description=BODY)
    assert posting.posting_key == "jazzhr:xkQgKnsKF5" and listing.status == "new"
    listing.description = BODY
    test_db.commit()
    test_db.refresh(listing)
    assert listing.status == "ignored" and listing.duplicate_of == posting.id


def test_an_employer_posting_whose_text_arrives_takes_over_the_listing(test_db):
    """Rule 3 when the employer's posting is the row whose text came late."""
    listing = _job(test_db, "https://www.linkedin.com/jobs/view/4461186967", company="Acme", title="PM",
                   source="levels_fyi", description=BODY)
    posting = _job(test_db, "https://job-boards.greenhouse.io/acme/jobs/4012345", company="Acme", title="PM",
                   source="direct")
    assert listing.status == posting.status == "new"
    posting.description = BODY
    test_db.commit()
    test_db.refresh(listing)
    test_db.refresh(posting)
    assert posting.status == "new" and posting.duplicate_of is None
    assert listing.status == "ignored" and listing.duplicate_of == posting.id


def test_a_repost_of_an_applied_role_links_when_its_text_arrives(test_db):
    """Insight Global re-posted "AI Engineer" under a new LinkedIn id 11 days after the application."""
    applied = _job(test_db, "https://www.linkedin.com/jobs/view/4490921503", company="Insight Global",
                   title="AI Engineer", source="jobspy_linkedin", status="applied", description=BODY, days_old=11)
    repost = _job(test_db, "https://www.linkedin.com/jobs/view/4495328741", company="Insight Global",
                  title="AI Engineer", source="jobspy_linkedin")
    repost.description = BODY
    test_db.commit()
    test_db.refresh(repost)
    assert repost.duplicate_of == applied.id and repost.copy_kind == "repost"


def test_a_row_the_user_acted_on_is_not_moved_when_its_text_arrives(test_db):
    _job(test_db, "https://ca.indeed.com/viewjob?jk=ea350c71cecaca20", company="Cognizant",
         title="DevOps Architect", source="jobspy_indeed", description=BODY)
    saved = _job(test_db, "https://www.linkedin.com/jobs/view/4495349095", company="Cognizant",
                 title="DevOps Architect", source="jobspy_linkedin", status="saved")
    saved.description = BODY
    test_db.commit()
    test_db.refresh(saved)
    assert saved.status == "saved" and saved.duplicate_of is None


def test_backfill_links_a_copy_stored_under_a_longer_company_name(test_db):
    """READER_VERSION 11: stored rows get the new role_hash, and relink_account links them."""
    import hashlib

    from backend.accounts.context import unscoped
    from backend.scraper._shared.same_role import title_key
    from backend.seed import migrate_posting_keys
    a, b = _stored(test_db,
        (("https://ca.indeed.com/viewjob?jk=ea350c71cecaca20",),
         dict(company="Cognizant", title="DevOps Architect", source="jobspy_indeed", description=BODY, days_old=1)),
        (("https://www.glassdoor.com/job-listing/j?jl=1010338088968",),
         dict(company="Cognizant Technology Solutions Corporation", title="DevOps Architect",
              source="apify_glassdoor", description=BODY)))
    # the role_hash v10 stored: the whole lower-case company name
    b.role_hash = hashlib.sha256(f"{b.company.lower()}\n{title_key(b.title)}".encode()).hexdigest()
    test_db.commit()
    with unscoped():
        out = migrate_posting_keys(test_db)
    test_db.refresh(b)
    assert out["linked"] == 1
    assert b.status == "ignored" and b.duplicate_of == a.id


def test_saving_the_text_of_a_stored_copy_from_the_extension_answers_with_the_posting(test_db, api_client):
    """The extension saves a LinkedIn row that was stored without text; its text proves it a copy
    of the Indeed row, so the reply names the Indeed row, saved, not "filtered out"."""
    from backend.models.db import Setting
    test_db.add(Setting(key="dashboard_api_key", value=""))
    test_db.commit()
    # a title variant: another content_hash, so the save finds the LinkedIn row by its link only
    indeed = _job(test_db, "https://ca.indeed.com/viewjob?jk=ea350c71cecaca20", company="Cognizant",
                  title="Sr. DevOps Architect", source="jobspy_indeed", description=BODY)
    linkedin = _job(test_db, "https://www.linkedin.com/jobs/view/4495349095", company="Cognizant",
                    title="Senior DevOps Architect", source="jobspy_linkedin")
    out = api_client.post("/api/jobs/save-from-extension", json={
        "title": "Senior DevOps Architect", "company": "Cognizant",
        "url": "https://www.linkedin.com/jobs/view/4495349095", "description": BODY}).json()
    test_db.refresh(linkedin)
    assert linkedin.duplicate_of == indeed.id
    assert out["id"] == str(indeed.id) and out["saved"] is True and "reason" not in out
