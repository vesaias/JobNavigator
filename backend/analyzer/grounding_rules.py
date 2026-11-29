"""Fact-grounding rules that the code puts in the system prompt of every cover-letter and
tailor call. The editable templates are per-account settings and seed_settings never
rewrites a stored one, so a rule that lives only in a template never reaches an existing
install."""

COVER_LETTER_GROUNDING = (
    "Grounding rules (they override any other instruction):\n"
    "- Claim no tenure, years of experience or career span beyond what the resume dates "
    "show (no 'for the past decade', no 'my whole career').\n"
    "- Claim no scope the resume does not state: team size, scale, ownership, domains or "
    "systems (no 'serving infrastructure' unless the resume says serving).\n"
    "- Name only tools and systems the resume names, in the use the resume gives them "
    "(a tool the resume lists for training stays training).\n"
    "- If the job asks for something the resume lacks, leave it out. Do not imply it."
)

TAILOR_GROUNDING = (
    "Grounding rules for the summary and the main bullets (they override any other "
    "instruction to map, reframe or align):\n"
    "- Claim no tenure, years of experience or scope beyond the dates and facts of the "
    "source resume.\n"
    "- Keep the facts of each bullet: its action, object, numbers and outcome. Change the "
    "wording, not the meaning ('post-mortem action items' must not become "
    "'failure-mode findings').\n"
    "- Add no tools, systems or domains that the source resume does not name.\n"
    "- If the job asks for something the resume lacks, leave it out."
)
