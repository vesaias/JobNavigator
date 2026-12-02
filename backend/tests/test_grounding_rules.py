"""The fact-grounding rules reach the system prompt of the cover-letter and tailor calls,
whatever template the account stores (seed_settings never rewrites a stored template)."""
import uuid
import pytest

from backend.analyzer.grounding_rules import COVER_LETTER_GROUNDING, TAILOR_GROUNDING
from backend.models.db import Job, Resume, Setting

RESUME = {
    "summary": "Engineer.",
    "experience": [{"company": "Acme", "title": "SRE", "date": "2021 - 2024",
                    "bullets": ["Closed post-mortem action items"]}],
    "skills": {"Core": "PyTorch"},
}


@pytest.mark.asyncio
async def test_cover_letter_system_prompt_carries_grounding_rules(monkeypatch):
    from backend.analyzer import cover_letter_generator as gen
    captured = {}

    async def fake_llm(prompt, system, max_tokens=1500, cached_prefix=None):
        captured["system"] = system
        return {"text": '{"body_paragraphs": ["P1"]}', "usage": {}}

    monkeypatch.setattr(gen, "call_cover_letter_llm", fake_llm)
    # A bare stored template with no rules of its own: the rules still go out.
    await gen.generate_cover_letter_body(RESUME, {}, "JD", "v", "standard", "{job_description}")

    assert COVER_LETTER_GROUNDING in captured["system"]
    assert "tenure" in COVER_LETTER_GROUNDING
    assert "Name only tools and systems the resume names" in COVER_LETTER_GROUNDING


@pytest.mark.asyncio
async def test_tailor_system_prompt_carries_grounding_rules(test_db, monkeypatch):
    from backend.api import routes_resumes
    base = Resume(id=uuid.uuid4(), name="SRE", is_base=True, json_data=RESUME)
    job = Job(id=uuid.uuid4(), title="ML Eng", company="Beta", description="JD",
              external_id="ext-grounding")
    test_db.add_all([base, job])
    test_db.add(Setting(key="cv_tailor_prompt", value="P {resume_json} {job_description}"))
    test_db.add(Setting(key="tailor_auto_quick_score", value="false"))
    test_db.commit()
    captured = {}

    async def fake_call(prompt, system, max_tokens=3000):
        captured["system"] = system
        return {"text": '{"summary": "x", "experience": [], "skills": {}}', "usage": {}}

    monkeypatch.setattr("backend.analyzer.llm_client.call_cv_tailor_llm", fake_call)
    await routes_resumes._tailor_impl(str(base.id), str(job.id), None)

    assert TAILOR_GROUNDING in captured["system"]
    assert "Keep the facts of each bullet" in TAILOR_GROUNDING
    assert "Add no tools, systems or domains" in TAILOR_GROUNDING
    # The old line that licensed the drift is gone.
    assert "closest truthful concept" not in captured["system"]
