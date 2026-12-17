"""Two saves to one chat's details at once must not erase each other's changes."""

from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.database import Base
from app.models.lead import Lead
from app.models.project import Project
from app.services.conversations import lock_lead


async def test_a_stale_copy_does_not_erase_a_newer_note(tmp_path: Path) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'db.sqlite'}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(bind=engine, expire_on_commit=False)

    async with sessions() as db:
        project = Project(name="Shop")
        db.add(project)
        await db.flush()
        db.add(Lead(project_id=project.id, subscriber_id="web:1", channel="web"))
        await db.commit()
        pid = project.id

    async with sessions() as inbox, sessions() as rule:
        # The Inbox loads the chat (no notes yet)...
        seen_lead = await inbox.get(Lead, (pid, "web:1"))
        assert seen_lead is not None and not seen_lead.metadata_json

        # ...meanwhile a chatbot rule adds a note and saves.
        rule_lead = await rule.get(Lead, (pid, "web:1"))
        assert rule_lead is not None
        await lock_lead(rule, rule_lead)
        rule_lead.metadata_json = {"notes": [{"text": "Check the order"}]}
        await rule.commit()

        # Then the Inbox saves "seen" from its old copy: the note must survive.
        await lock_lead(inbox, seen_lead)
        meta = dict(seen_lead.metadata_json or {})
        meta["agent_seen_at_ms"] = 123
        seen_lead.metadata_json = meta
        await inbox.commit()

    async with sessions() as db:
        final = await db.get(Lead, (pid, "web:1"))
        assert final is not None
        assert final.metadata_json == {
            "notes": [{"text": "Check the order"}],
            "agent_seen_at_ms": 123,
        }
    await engine.dispose()
