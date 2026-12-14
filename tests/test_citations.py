"""Numbered sources in bot answers: only what the answer really cites, one number per page."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeDoc
from app.models.project import Project
from app.services.bot.citations import cite, strip_citations
from app.services.bot.engine import BotReply
from app.services.bot.knowledge import Entry, Match


async def _docs(db: AsyncSession) -> tuple[KnowledgeDoc, KnowledgeDoc]:
    project = Project(name="Shop")
    db.add(project)
    await db.flush()
    faq = KnowledgeDoc(
        project_id=project.id,
        filename="Shipping FAQ",
        source_url="https://help.shop.com/shipping",
        created_at_ms=1,
    )
    file = KnowledgeDoc(project_id=project.id, filename="returns.pdf", created_at_ms=1)
    db.add_all([faq, file])
    await db.commit()
    return faq, file


def _chunk(item_id: int, doc_id: int | None) -> Match:
    return Match(Entry(item_id, "chunk", None, "text", doc_id=doc_id), 0.9)


def _reply(text: str, used: list[Match]) -> BotReply:
    return BotReply("answer", text, 0.9, "ai", used, used)


async def test_numbers_follow_reading_order_one_per_page(db_session: AsyncSession) -> None:
    faq, file = await _docs(db_session)
    # Knowledge items 1 and 3 are two parts of the same FAQ page; item 2 is the PDF.
    used = [_chunk(1, faq.id), _chunk(2, file.id), _chunk(3, faq.id)]
    text, sources = await cite(
        db_session, _reply("Returns take 7 days [2]. We ship free [3][1]. Over 50 only [1].", used)
    )
    assert text == "Returns take 7 days. [1] We ship free. Over 50 only. [2]"
    assert sources == [
        {"type": "source", "n": 1, "label": "returns.pdf"},
        {"type": "source", "n": 2, "label": "Shipping FAQ", "url": "https://help.shop.com/shipping"},
    ]


async def test_greeting_and_uncited_answers_get_no_sources(db_session: AsyncSession) -> None:
    faq, _ = await _docs(db_session)
    text, sources = await cite(
        db_session, _reply("Namaste! Kaise madad kar sakta hoon?", [_chunk(1, faq.id)])
    )
    assert (text, sources) == ("Namaste! Kaise madad kar sakta hoon?", [])


async def test_bad_numbers_and_typed_answers_are_dropped(db_session: AsyncSession) -> None:
    faq, _ = await _docs(db_session)
    used = [_chunk(1, None), _chunk(2, faq.id)]  # item 1 is a typed Q&A: nothing to link
    text, sources = await cite(
        db_session, _reply("Open 9 to 5 [1]. See [our page](https://x.com) [2]. Odd [7].", used)
    )
    assert text == "Open 9 to 5. See [our page](https://x.com). [1] Odd."
    assert [s["label"] for s in sources] == ["Shipping FAQ"]


def test_plain_channels_lose_the_numbers() -> None:
    assert strip_citations("Free shipping [1]. Returns [2][3].") == "Free shipping. Returns."
    assert strip_citations("See [guide](https://x.com)") == "See [guide](https://x.com)"


async def test_same_page_in_a_row_shows_its_number_once(db_session: AsyncSession) -> None:
    faq, file = await _docs(db_session)
    used = [_chunk(1, faq.id), _chunk(2, file.id)]
    text, _ = await cite(
        db_session, _reply("- Fast [1]\n- Free [1]\n- Easy [1]\nReturns [2]. Both [1] [2].", used)
    )
    assert text == "- Fast\n- Free\n- Easy [1]\nReturns. [2] Both. [1] [2]"


async def test_numbers_listed_in_one_bracket(db_session: AsyncSession) -> None:
    faq, file = await _docs(db_session)
    used = [_chunk(1, faq.id), _chunk(2, file.id)]
    text, sources = await cite(db_session, _reply("Pick a path in Idea Labs [1, 2].", used))
    assert text == "Pick a path in Idea Labs. [1][2]"
    assert [s["n"] for s in sources] == [1, 2]
    assert strip_citations("Idea Labs [1, 2].") == "Idea Labs."
