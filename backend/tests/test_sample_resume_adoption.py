"""#63: the seeded "Sample PM" résumé stops being the scoring default once the user adds their own
base résumé — at creation, and once at startup for an install that already has both."""
import pytest

from backend import seed
from backend.models.db import Company, Resume, Setting


@pytest.fixture
def open_auth(test_db):
    """First-run mode: an empty dashboard_api_key row means no key is required."""
    test_db.add(Setting(key="dashboard_api_key", value=""))
    test_db.commit()


def _seeded(db):
    """A fresh install: the sample is the default and every company's pick."""
    db.add(Setting(key="default_resume_id", value=""))
    db.add(Company(name="Acme"))
    db.add(Company(name="Beta"))
    db.commit()
    seed.seed_mock_resume(db)
    sample = db.query(Resume).filter(Resume.name == "Sample PM").one()
    db.query(Company).filter(Company.name == "Beta").one().selected_resume_ids = ["persona", str(sample.id)]
    db.commit()
    return sample


def _default(db):
    return db.query(Setting).filter(Setting.key == "default_resume_id").one().value


def _picks(db):
    return {c.name: c.selected_resume_ids for c in db.query(Company).all()}


def test_the_first_own_resume_replaces_the_sample(api_client, test_db, open_auth):
    sample = _seeded(test_db)
    assert _picks(test_db)["Acme"] == [str(sample.id)]

    mine = api_client.post("/api/resumes", json={"name": "Mine", "is_base": True,
                                                 "json_data": {"summary": "Me."}}).json()["id"]

    test_db.expire_all()
    assert _default(test_db) == mine
    assert _picks(test_db) == {"Acme": [mine], "Beta": ["persona", mine]}
    assert test_db.get(Resume, sample.id) is not None          # the sample itself stays


def test_a_second_own_resume_changes_nothing(api_client, test_db, open_auth):
    _seeded(test_db)
    first = api_client.post("/api/resumes", json={"name": "Mine", "json_data": {}}).json()["id"]
    api_client.post("/api/resumes", json={"name": "Other", "json_data": {}})

    test_db.expire_all()
    assert _default(test_db) == first
    assert _picks(test_db)["Acme"] == [first]


def test_a_tailored_copy_or_an_edited_sample_is_not_adopted(api_client, test_db, open_auth):
    sample = _seeded(test_db)
    api_client.post("/api/resumes", json={"name": "Copy", "is_base": False, "json_data": {}})
    test_db.expire_all()
    assert _default(test_db) == str(sample.id)

    # the user made the sample their own: it is no longer the demo, so a new résumé leaves it be
    sample = test_db.get(Resume, sample.id)
    sample.json_data = {**sample.json_data, "header": {"name": "Viktor"}}
    test_db.commit()
    api_client.post("/api/resumes", json={"name": "Mine", "json_data": {}})
    test_db.expire_all()
    assert _default(test_db) == str(sample.id)


def test_a_chosen_default_other_than_the_sample_is_kept(api_client, test_db, open_auth):
    sample = _seeded(test_db)
    row = test_db.query(Setting).filter(Setting.key == "default_resume_id").one()
    row.value = "persona"
    test_db.commit()

    mine = api_client.post("/api/resumes", json={"name": "Mine", "json_data": {}}).json()["id"]

    test_db.expire_all()
    assert _default(test_db) == "persona"
    assert _picks(test_db)["Acme"] == [mine]
    assert str(sample.id) not in str(_picks(test_db))


def test_startup_moves_an_existing_install_off_the_sample_once(test_db):
    sample = _seeded(test_db)
    test_db.add(Resume(name="Mine", is_base=True, json_data={"summary": "Me."}))
    test_db.commit()
    mine = test_db.query(Resume).filter(Resume.name == "Mine").one()

    assert seed.migrate_sample_resume_pins(test_db) == 1
    assert _default(test_db) == str(mine.id)
    assert _picks(test_db) == {"Acme": [str(mine.id)], "Beta": ["persona", str(mine.id)]}

    # a later choice of the sample is the user's: the next start leaves it
    test_db.query(Setting).filter(Setting.key == "default_resume_id").one().value = str(sample.id)
    test_db.commit()
    assert seed.migrate_sample_resume_pins(test_db) == 0
    assert _default(test_db) == str(sample.id)


def test_startup_with_only_the_sample_changes_nothing(test_db):
    sample = _seeded(test_db)
    assert seed.migrate_sample_resume_pins(test_db) == 0
    assert _default(test_db) == str(sample.id)
