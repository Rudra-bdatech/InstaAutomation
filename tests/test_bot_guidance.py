"""Bot guidance rules (how the bot behaves) and batch testing (many questions at once)."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis.aioredis
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.project import Project
from app.services.bot import embedder as embedder_mod
from app.services.bot import guidance, knowledge
from app.services.bot.engine import answer
from tests.test_bot import WordHashEmbedder, _project, _qa
from tests.test_bot import admin as admin  # noqa: F401 - shared signed-in client fixture

GEMINI = "app.services.bot.engine.generate_ai_reply"
CHECK_GEMINI = "app.services.bot.guidance.generate_ai_reply"


@pytest.fixture(autouse=True)
def fake_embedder() -> Any:
    embedder_mod.set_embedder(WordHashEmbedder())
    knowledge.clear_cache()
    yield
    embedder_mod.set_embedder(None)
    knowledge.clear_cache()


@pytest.fixture
def gemini_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key123")


@pytest.fixture
def arq_pool(api_client: AsyncClient) -> MagicMock:
    pool = MagicMock()
    job = MagicMock()
    job.result = AsyncMock(return_value={"status": "ok", "message": "", "source": ""})
    pool.enqueue_job = AsyncMock(return_value=job)
    transport: Any = api_client._transport
    transport.app.state.arq = pool
    return pool


# --- rules reach the bot -----------------------------------------------------------------------


async def test_rules_are_sent_to_gemini_and_close_qa_goes_through_it(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(
        db_session,
        bot_guidance=[
            {"id": "a", "text": "Ask for the order number before talking about refunds.",
             "enabled": True},
            {"id": "b", "text": "Talk like a pirate.", "enabled": False},
        ],
    )
    await _qa(db_session, project, "can i get a refund", "Refunds within 30 days.")

    with patch(GEMINI, new=AsyncMock(return_value="Sure! What's your order number? [1]")) as gen:
        reply = await answer(db_session, project, [], "Can I get a refund?")
    # Without rules this exact Q&A match is sent word for word; with rules Gemini applies them.
    assert reply is not None and (reply.kind, reply.source) == ("answer", "ai")
    prompt = gen.await_args.kwargs["system_prompt"]
    assert "Ask for the order number before talking about refunds." in prompt
    assert "pirate" not in prompt  # switched-off rules are left out
    assert "never change WHAT is true" in prompt
    assert prompt.index("Ask for the order number") < prompt.index("using ONLY the knowledge")


async def test_without_rules_close_qa_is_still_word_for_word(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session, bot_guidance=[{"text": "  ", "enabled": True}])
    await _qa(db_session, project, "can i get a refund", "Refunds within 30 days.")
    with patch(GEMINI, new=AsyncMock()) as gen:
        reply = await answer(db_session, project, [], "Can I get a refund?")
        gen.assert_not_called()
    assert reply is not None and reply.text == "Refunds within 30 days."


async def test_rules_without_gemini_fall_back_to_stored_answer(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _project(db_session, bot_guidance=[{"text": "Be brief.", "enabled": True}])
    await _qa(db_session, project, "can i get a refund", "Refunds within 30 days.")
    reply = await answer(db_session, project, [], "Can I get a refund?")
    assert reply is not None and reply.text == "Refunds within 30 days."


# --- saving rules and checking them ------------------------------------------------------------


async def test_guidance_api_saves_cleaned_rules(
    admin: AsyncClient, project: Project, db_session: AsyncSession
) -> None:
    resp = await admin.put(
        "/api/knowledge/guidance",
        json={"rules": [
            {"text": "  Always   be polite.  "},
            {"id": "keep", "text": "Never promise dates.", "enabled": False},
        ]},
    )
    assert resp.status_code == 200
    rules = resp.json()["rules"]
    assert [r["text"] for r in rules] == ["Always be polite.", "Never promise dates."]
    assert rules[0]["id"] and rules[0]["enabled"] is True
    assert (rules[1]["id"], rules[1]["enabled"]) == ("keep", False)

    got = (await admin.get("/api/knowledge/guidance")).json()
    assert got["rules"] == rules and got["test_questions"] == []

    too_long = await admin.put(
        "/api/knowledge/guidance", json={"rules": [{"text": "x" * 301}]}
    )
    assert too_long.status_code == 422


async def test_check_endpoint_runs_on_worker(
    admin: AsyncClient, arq_pool: MagicMock, project: Project
) -> None:
    resp = await admin.post("/api/knowledge/guidance/check", json={"text": "Be polite."})
    assert resp.json()["status"] == "ok"
    arq_pool.enqueue_job.assert_awaited_with("check_guidance_job", project.id, "Be polite.")


async def test_check_rule_reports_a_clash_with_the_knowledge(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    project = await _project(db_session)
    await _qa(db_session, project, "what is the return policy", "Returns within 30 days.")
    rule = "Tell customers the return policy is 15 days."

    said = "CONFLICT [1]: The rule says returns within 15 days, but the knowledge says 30 days."
    with patch(CHECK_GEMINI, new=AsyncMock(return_value=said)) as gen:
        result = await guidance.check_rule(db_session, project, rule)
    assert result == {
        "status": "conflict",
        "message": "The rule says returns within 15 days, but the knowledge says 30 days.",
        "source": "Q&A: what is the return policy",
    }
    sent = gen.await_args.kwargs["conversation_history"][0]["text"]
    assert rule in sent and "Returns within 30 days." in sent

    with patch(CHECK_GEMINI, new=AsyncMock(return_value="OK")):
        assert (await guidance.check_rule(db_session, project, "Be polite."))["status"] == "ok"
    with patch(CHECK_GEMINI, new=AsyncMock(return_value=None)):
        assert (await guidance.check_rule(db_session, project, "Be polite."))["status"] == "error"


async def test_check_rule_without_gemini_or_knowledge(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project = await _project(db_session)
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "")
    assert (await guidance.check_rule(db_session, project, "Be polite."))["status"] == "no_ai"
    monkeypatch.setattr(get_settings(), "GEMINI_API_KEY", "key123")
    with patch(CHECK_GEMINI, new=AsyncMock()) as gen:
        assert (await guidance.check_rule(db_session, project, "Be polite."))["status"] == "ok"
        gen.assert_not_called()  # nothing to compare against


# --- batch testing -----------------------------------------------------------------------------


async def test_batch_test_api_saves_questions_and_queues_one_run(
    admin: AsyncClient, arq_pool: MagicMock, project: Project, db_session: AsyncSession
) -> None:
    resp = await admin.post(
        "/api/knowledge/batch-test",
        json={"questions": ["Is delivery free?", " is delivery   free? ", "", "Refunds?"]},
    )
    assert resp.status_code == 202
    run = resp.json()["run"]
    assert (run["state"], run["total"], run["questions"]) == (
        "running", 2, ["Is delivery free?", "Refunds?"]
    )
    arq_pool.enqueue_job.assert_awaited_with("batch_test_job", project.id, run["id"])
    await db_session.refresh(project)
    assert project.bot_test_questions == ["Is delivery free?", "Refunds?"]

    busy = await admin.post("/api/knowledge/batch-test", json={"questions": ["Hi?"]})
    assert busy.status_code == 409

    stopped = (await admin.post("/api/knowledge/batch-test/stop")).json()["run"]
    assert stopped["state"] == "stopped"
    assert (await admin.get("/api/knowledge/batch-test")).json()["run"]["state"] == "stopped"

    empty = await admin.post("/api/knowledge/batch-test", json={"questions": ["  "]})
    assert empty.status_code == 422


async def test_batch_run_answers_each_question_without_sending(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guidance, "BATCH_PAUSE_SECONDS", 0)
    project = await _project(db_session)
    await _qa(db_session, project, "what are your opening hours", "We're open 9am to 6pm.")
    questions = ["What are your opening hours?", "Do you sell boats?", "hi"]
    run = guidance.new_batch(questions)
    await guidance.set_batch(project.id, run)

    # Gemini reads "boats" against the loosely related Q&A and answers anyway: that answer
    # is not trusted (only a polite off-topic line is), so the team gets it.
    with patch(GEMINI, new=AsyncMock(return_value="We're open 9am to 6pm.")):
        await guidance.run_batch(db_session, project.id, run["id"])

    state = await guidance.get_batch(project.id)
    assert state is not None and state["state"] == "done"
    got = [(r["question"], r["kind"], r["source"]) for r in state["results"]]
    assert got == [
        ("What are your opening hours?", "answer", "qa"),
        ("Do you sell boats?", "handoff", "handoff"),
        ("hi", "greeting", "greeting"),
    ]
    assert state["results"][0]["text"] == "We're open 9am to 6pm."
    assert state["results"][0]["sources"] == ["Q&A: what are your opening hours"]


async def test_stopped_or_replaced_batch_stops_running(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _project(db_session)
    run = guidance.new_batch(["a?", "b?"])
    run["state"] = "stopped"
    await guidance.set_batch(project.id, run)
    await guidance.run_batch(db_session, project.id, run["id"])
    state = await guidance.get_batch(project.id)
    assert state is not None and state["results"] == []

    await guidance.run_batch(db_session, project.id, "someone-else")  # an old job: no-op


async def test_stop_pressed_while_a_question_is_answered_sticks(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis
) -> None:
    project = await _project(db_session)
    run = guidance.new_batch(["a?", "b?", "c?"])
    await guidance.set_batch(project.id, run)

    async def answer_then_stop(*_: Any) -> dict[str, Any]:
        state = await guidance.get_batch(project.id)
        assert state is not None
        state["state"] = "stopped"  # the team clicks Stop while Gemini is thinking
        await guidance.set_batch(project.id, state)
        return {"question": "a?", "kind": "answer", "source": "qa", "text": "x", "sources": []}

    with patch.object(guidance, "_one", new=answer_then_stop):
        await guidance.run_batch(db_session, project.id, run["id"])
    state = await guidance.get_batch(project.id)
    assert state is not None and state["state"] == "stopped" and state["results"] == []


# --- a rule that clashes with the knowledge is paused ------------------------------------------


async def test_clashing_rule_is_left_out_until_fixed_or_kept(
    db_session: AsyncSession, fake_redis: fakeredis.aioredis.FakeRedis, gemini_key: None
) -> None:
    clash = {"id": "c", "text": "Delivery is free on every order.", "enabled": True,
             "conflict": "Knowledge says free only above Rs 999."}
    polite = {"id": "p", "text": "Be polite.", "enabled": True}
    project = await _project(db_session, bot_guidance=[clash, polite])
    await _qa(db_session, project, "is delivery free", "Free above Rs 999.")

    with patch(GEMINI, new=AsyncMock(return_value="Free above Rs 999. [1]")) as gen:
        await answer(db_session, project, [], "Is delivery free for a small order?")
    prompt = gen.await_args.kwargs["system_prompt"]
    assert "Be polite." in prompt and "every order" not in prompt

    project.bot_guidance = [{**clash, "use_anyway": True}, polite]
    await db_session.commit()
    with patch(GEMINI, new=AsyncMock(return_value="Free above Rs 999. [1]")) as gen:
        await answer(db_session, project, [], "Is delivery free for a small order?")
    assert "every order" in gen.await_args.kwargs["system_prompt"]


async def test_check_result_is_saved_on_the_rule_and_editing_clears_it(
    admin: AsyncClient, arq_pool: MagicMock, project: Project, db_session: AsyncSession
) -> None:
    saved = (await admin.put(
        "/api/knowledge/guidance", json={"rules": [{"text": "Delivery is free on every order."}]}
    )).json()["rules"]
    rid = saved[0]["id"]

    arq_pool.enqueue_job.return_value.result = AsyncMock(return_value={
        "status": "conflict", "message": "Knowledge says above Rs 999.", "source": "faq.md",
    })
    resp = (await admin.post(
        "/api/knowledge/guidance/check",
        json={"id": rid, "text": "Delivery is free on every order."},
    )).json()
    assert resp["status"] == "conflict"
    assert resp["rules"][0]["conflict"] == "Knowledge says above Rs 999."
    assert resp["rules"][0]["conflict_source"] == "faq.md"

    # A client can't set or clear the warning itself, but can keep the rule anyway.
    kept = (await admin.put("/api/knowledge/guidance", json={"rules": [
        {"id": rid, "text": "Delivery is free on every order.", "use_anyway": True},
    ]})).json()["rules"][0]
    assert kept["conflict"] and kept["use_anyway"] is True

    # Changing the text clears the warning (the new text gets checked again).
    edited = (await admin.put("/api/knowledge/guidance", json={"rules": [
        {"id": rid, "text": "Delivery is free above Rs 999.", "use_anyway": True},
    ]})).json()["rules"][0]
    assert "conflict" not in edited and "use_anyway" not in edited

    # A check for text that has since changed is not saved on the rule.
    stale = (await admin.post(
        "/api/knowledge/guidance/check",
        json={"id": rid, "text": "Delivery is free on every order."},
    )).json()
    assert "conflict" not in stale["rules"][0]

    # "OK" clears an earlier warning.
    await admin.post("/api/knowledge/guidance/check",
                     json={"id": rid, "text": "Delivery is free above Rs 999."})
    arq_pool.enqueue_job.return_value.result = AsyncMock(
        return_value={"status": "ok", "message": "", "source": ""}
    )
    cleared = (await admin.post("/api/knowledge/guidance/check",
                                json={"id": rid, "text": "Delivery is free above Rs 999."})).json()
    assert "conflict" not in cleared["rules"][0]
