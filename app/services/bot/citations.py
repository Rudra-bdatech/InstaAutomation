"""Numbered citations: [1] after a sentence points at the help page it came from.

Gemini is asked to put the knowledge number after each sentence it took from the knowledge.
Here those numbers are checked against what Gemini was really shown, turned into one number per
help page (1, 2, ... in reading order), and the matching sources are attached to the message.
A reply that cites nothing (a greeting, thanks, small talk) gets no sources at all.
"""

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeDoc
from app.services.bot.engine import BotReply

MAX_SOURCES = 5
# "[2]" but not a Markdown link "[label](url)"; the space before it goes too when it is removed.
_MARK = re.compile(r"[ \t]?\[(\d{1,2})\](?!\()")
_REPEAT = re.compile(r"(\[(\d{1,2})\])(?:\s?\[\2\])+")  # "[1][1]" -> "[1]"
# "posts [1]." reads better as "posts. [1]", like a footnote.
_BEFORE_STOP = re.compile(r"[ \t]?((?:\[\d{1,2}\][ \t]?)*\[\d{1,2}\])([.,;:!?])")


# "[1, 2]" or "[1,2]" means "[1][2]".
_LIST = re.compile(r"\[(\d{1,2}(?:\s*,\s*\d{1,2})+)\](?!\()")


def _split_lists(text: str) -> str:
    return _LIST.sub(lambda m: "".join(f"[{n.strip()}]" for n in m.group(1).split(",")), text)


def strip_citations(text: str) -> str:
    """Plain text for channels that can't show numbered sources (Instagram, email, tests)."""
    return _MARK.sub("", _split_lists(text)).strip()


async def cite(db: AsyncSession, reply: BotReply) -> tuple[str, list[dict[str, Any]]]:
    """The reply text with its numbers renumbered per help page, and those pages as sources."""
    if reply.kind != "answer" or reply.source != "ai" or not reply.used:
        return strip_citations(reply.text), []
    raw = _split_lists(reply.text)
    wanted = [int(n) for n in _MARK.findall(raw)]
    doc_ids = {
        m.entry.doc_id for i, m in enumerate(reply.used, start=1) if i in wanted and m.entry.doc_id
    }
    docs = {
        d.id: d
        for d in (
            await db.scalars(select(KnowledgeDoc).where(KnowledgeDoc.id.in_(doc_ids)))
        ).all()
    } if doc_ids else {}

    number_of_doc: dict[int, int] = {}
    sources: list[dict[str, Any]] = []

    def renumber(match: re.Match[str]) -> str:
        n = int(match.group(1))
        if not 1 <= n <= len(reply.used):
            return ""
        doc = docs.get(reply.used[n - 1].entry.doc_id or 0)
        if doc is None:  # a typed Q&A or an unknown number: nothing to link to
            return ""
        if doc.id not in number_of_doc:
            if len(sources) >= MAX_SOURCES:
                return ""
            number_of_doc[doc.id] = len(sources) + 1
            item: dict[str, Any] = {
                "type": "source",
                "n": number_of_doc[doc.id],
                "label": doc.filename,
            }
            if doc.source_url:
                item["url"] = doc.source_url
            sources.append(item)
        lead = " " if match.group(0)[0] in " \t" else ""
        return f"{lead}[{number_of_doc[doc.id]}]"

    text = _MARK.sub(renumber, raw)
    text = _REPEAT.sub(r"\1", text)
    text = _BEFORE_STOP.sub(r"\2 \1", text).strip()
    return _once_per_run(text), sources


def _once_per_run(text: str) -> str:
    """Several sentences in a row from the same page show its number once, after the last."""
    marks = list(_MARK.finditer(text))
    drop: list[re.Match[str]] = []
    for here, after in zip(marks, marks[1:], strict=False):
        alone = not any(
            other.end() == here.start() or other.start() == here.end()
            for other in marks
            if other is not here
        )
        if alone and here.group(1) == after.group(1) and after.start() != here.end():
            drop.append(here)
    for m in reversed(drop):
        text = text[: m.start()] + text[m.end() :]
    return text
