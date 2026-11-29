"""A Telegram text over 4096 characters goes as several messages instead of a 400
"message is too long" (seen 2026-11-29: the scrape health alert listed 155 sources)."""
import json
import re
from datetime import datetime, timedelta, timezone

import pytest

import backend.notifier.telegram as tg
from backend.notifier.telegram import TELEGRAM_MAX_TEXT, split_message

pytestmark = pytest.mark.asyncio


def _u16(s):
    return len(s.encode("utf-16-le")) // 2


def _visible(part):
    """Text after HTML parsing, as Telegram counts it."""
    import html
    return html.unescape(re.sub(r"<[^<>]*>", "", part))


def _balanced(part):
    """Every tag in `part` is closed in order, and no `<` or `&` is left dangling."""
    stack = []
    for close, name in re.findall(r"<(/?)([a-z]+)[^<>]*>", part):
        if close:
            assert stack and stack[-1] == name, part
            stack.pop()
        else:
            stack.append(name)
    assert not stack, part
    rest = re.sub(r"<[^<>]*>|&#?\w+;", "", part)
    assert "<" not in rest and ">" not in rest and "&" not in rest, part


def _job(n):
    return (f"🏢 <b>Company {n}</b> · Senior Engineer &amp; Lead\n"
            f"📍 Remote\n💰 Not listed\n📋 Resumes: A:70  B:65")


async def test_short_text_is_one_part():
    assert split_message("<b>hi</b>\nthere") == ["<b>hi</b>\nthere"]


async def test_long_text_splits_on_job_boundaries_in_order():
    jobs = [_job(n) for n in range(80)]
    text = "📊 <b>Scoring</b>\n\n" + "\n\n".join(jobs)
    assert _u16(text) > TELEGRAM_MAX_TEXT
    parts = split_message(text)
    assert len(parts) > 1
    for p in parts:
        assert _u16(p) <= TELEGRAM_MAX_TEXT
        _balanced(p)
    # No job block is cut: each part is whole blocks, and together they keep every job in order.
    blocks = [b for p in parts for b in p.split("\n\n")]
    assert blocks == ["📊 <b>Scoring</b>"] + jobs


async def test_lines_without_blank_gap_split_on_line_breaks():
    lines = [f"• playwright_Company{n:03d}: 3 consecutive failures/empty results" for n in range(155)]
    text = "⚠️ Scrape health alert:\n" + "\n".join(lines)
    parts = split_message(text)
    assert len(parts) >= 2
    assert all(_u16(p) <= TELEGRAM_MAX_TEXT for p in parts)
    assert "\n".join(parts) == text


async def test_one_block_over_the_limit_is_cut_outside_tags_and_entities():
    body = ("word &amp; <a href=\"https://example.com/a?x=1&amp;y=2\">link</a> " * 400)
    text = f"<b>Title</b>\n<i>{body}</i>"
    parts = split_message(text)
    assert len(parts) > 1
    for p in parts:
        assert _u16(p) <= TELEGRAM_MAX_TEXT
        _balanced(p)
    # The open <i> is closed at each cut and opened again in the next part.
    assert all(p.startswith("<i>") for p in parts[1:])
    # A cut inside the long line falls after a space, not inside a word.
    assert all(_visible(p).endswith(" ") for p in parts[1:-1])
    assert "".join(_visible(p) for p in parts).replace("\n", "") == _visible(text).replace("\n", "")


async def test_limit_counts_utf16_units():
    text = "😀" * 3000          # 3000 characters, 6000 UTF-16 units
    parts = split_message(text)
    assert len(parts) == 2
    assert all(_u16(p) <= TELEGRAM_MAX_TEXT for p in parts)
    assert "".join(parts) == text


async def test_plain_mode_cuts_anywhere_and_keeps_text():
    text = "a<b" * 2000
    parts = split_message(text, parse_mode=None)
    assert all(len(p) <= TELEGRAM_MAX_TEXT for p in parts)
    assert "".join(parts) == text


async def test_send_message_posts_parts_in_order_with_buttons_on_the_last(monkeypatch, mock_telegram):
    monkeypatch.setattr(tg, "TELEGRAM_BOT_TOKEN", "fake-bot-token", raising=False)
    text = "\n\n".join(_job(n) for n in range(80))
    markup = {"inline_keyboard": [[{"text": "💾 Save", "callback_data": "save_x"}]]}
    assert await tg._send_message("123", text, markup) is True
    assert len(mock_telegram) == len(split_message(text)) > 1
    assert [m["json"]["text"] for m in mock_telegram] == split_message(text)
    assert all("reply_markup" not in m["json"] for m in mock_telegram[:-1])
    assert json.loads(mock_telegram[-1]["json"]["reply_markup"]) == markup


async def test_send_message_stops_at_the_first_failed_part(monkeypatch, mock_telegram):
    from unittest.mock import MagicMock
    import httpx
    monkeypatch.setattr(tg, "TELEGRAM_BOT_TOKEN", "fake-bot-token", raising=False)
    client = httpx.AsyncClient()
    calls = []

    async def fail_post(url, json=None, **kw):
        calls.append(json)
        resp = MagicMock()
        resp.status_code = 400
        resp.text = '{"ok":false}'
        return resp
    client.post.side_effect = fail_post
    text = "\n\n".join(_job(n) for n in range(80))
    assert await tg._send_message("123", text) is False
    assert len(calls) == 1


async def test_scrape_health_alert_of_many_sources_is_delivered(test_db, monkeypatch, mock_telegram):
    from backend.models.db import ScrapeLog
    from backend.scheduler import check_scrape_health
    monkeypatch.setattr(tg, "TELEGRAM_BOT_TOKEN", "fake-bot-token", raising=False)
    monkeypatch.setattr(tg, "_is_enabled", lambda: True, raising=False)
    monkeypatch.setattr(tg, "_get_chat_id", lambda: "123", raising=False)
    now = datetime.now(timezone.utc)
    for n in range(155):
        for h in range(3):
            test_db.add(ScrapeLog(source=f"playwright_R&D Company {n:03d}", jobs_found=0, new_jobs=0,
                                  error="boom", ran_at=now - timedelta(minutes=h)))
    test_db.commit()
    await check_scrape_health(since=now - timedelta(hours=1))
    texts = [m["json"]["text"] for m in mock_telegram]
    assert len(texts) > 1
    assert all(_u16(t) <= TELEGRAM_MAX_TEXT for t in texts)
    joined = "\n".join(texts)
    assert joined.count("R&amp;D Company") == 155
    assert "R&D" not in joined
