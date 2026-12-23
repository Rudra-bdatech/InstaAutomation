"""The editor's Test button: walks an automation with a made-up person.

Nothing is sent, saved or changed. The person exists only in memory and is never added to the
database. It uses the same rules as a real run (words, checks, answer validation, Instagram's
24-hour limit). The browser keeps the list of what was said and sends all of it each time, so
there is no test state to clean up."""

import random
import time
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.inbox_team import InboxTeam
from app.models.knowledge import KnowledgeItem
from app.models.lead import Lead
from app.models.project import Project
from app.services import custom_fields as cf
from app.services.flow import steps, talk
from app.services.flow.chat import CHAT_TRIGGERS, picked_option
from app.services.flow.matcher import matches_keyword

MAX_STEPS = 60
TEST_TICKET = "#TEST-1"

# (question, use Gemini) -> {"outcome", "text", "options"}, worked out by the worker.
AnswerFn = Callable[[str, bool], Awaitable[dict[str, Any]]]


class _Person:
    """Made-up contact: what a real run would read from and write to the chat."""

    def __init__(self, project: Project, channel: str) -> None:
        self.lead = Lead(
            project_id=project.id, subscriber_id="test", channel=channel, status="active",
            metadata_json={},
        )
        self.tags: set[str] = set()
        self.first = self.last = ""
        self.ticket = False
        self.replied = False

    def variables(self, project: Project) -> dict[str, str]:
        out = {
            "message": self.last,
            "question": self.first,
            "ticket": TEST_TICKET if self.ticket else "",
        }
        stored = (self.lead.metadata_json or {}).get("fields") or {}
        for field in cf.definitions(project.custom_fields, "chat"):
            value = stored.get(field["id"])
            out[str(field["label"]).lower()] = "" if value is None else cf.display(field, value)
        return out


class DryRun:
    def __init__(
        self,
        db: AsyncSession,
        project: Project,
        graph: dict[str, Any],
        *,
        trigger: str,
        keyword: str | None,
        channel: str,
        seed: int,
        answer: AnswerFn,
    ) -> None:
        self.db, self.project, self.answer = db, project, answer
        self.trigger, self.keyword = trigger, keyword
        self.nodes = {str(n["id"]): n for n in graph.get("nodes") or [] if n.get("id")}
        self.edges: list[dict[str, Any]] = graph.get("edges") or []
        self.random = random.Random(seed)  # the same split every time the test is replayed
        self.now_ms = int(time.time() * 1000)
        self.person = _Person(project, channel)
        # A comment allows one private message; more only after they write back.
        self.window_open = trigger != "comment"
        self.comment_unused = trigger == "comment"
        self.events: list[dict[str, Any]] = []
        self.waiting: dict[str, Any] = {"kind": "start"}
        self.hops = 0

    # --- small helpers ---------------------------------------------------------------------

    def _say(self, who: str, text: str, node_id: str = "", **more: Any) -> None:
        """who: them | bot | step (something the automation did) | info | problem"""
        self.events.append({"who": who, "text": text, "node_id": node_id, **more})

    def _next(self, node_id: str, port: str = "next") -> str | None:
        for edge in self.edges:
            if edge.get("source") == node_id and (edge.get("sourceHandle") or "next") == port:
                return str(edge["target"]) if edge.get("target") else None
        return None

    def _render(self, text: Any) -> str:
        return steps.render(
            str(text or ""), self.person.lead, self.person.variables(self.project)
        ).strip()

    def _end(self, text: str = "The automation is finished.") -> None:
        self.waiting = {"kind": "end"}
        self._say("info", text)

    # --- what the tester does ----------------------------------------------------------------

    async def play(self, inputs: list[dict[str, str]]) -> dict[str, Any]:
        for item in inputs:
            if self.waiting["kind"] == "end":
                break
            if item.get("kind") == "skip":
                await self._time_passes()
            else:
                await self._they_write(str(item.get("text") or "").strip()[:2000])
        return {"events": self.events, "waiting": self.waiting}

    async def _they_write(self, text: str) -> None:
        if not text:
            return
        person, kind = self.person, self.waiting["kind"]
        self._say("them", text)
        if kind == "start":
            await self._start(text)
            return
        person.last, person.replied, self.window_open = text, True, True
        node_id = str(self.waiting.get("node_id"))
        if kind == "ask":
            await self._take_answer(node_id, text)
        elif kind == "delay":
            self._say("info", "The Wait keeps running. This message is handled as usual.")
        else:  # a choice, or suggested questions
            picked = picked_option(self.waiting["options"], text)
            if picked is None:
                self._say(
                    "info",
                    "Not one of the choices, so this message is handled as usual. "
                    "They can still choose.",
                )
            elif kind == "suggest":
                await self._suggested(node_id, picked)
            else:
                await self._walk(self._next(node_id, picked) or self._next(node_id))

    async def _time_passes(self) -> None:
        kind, node_id = self.waiting["kind"], str(self.waiting.get("node_id"))
        if kind == "delay":
            self._say("info", "Time passes…")
            await self._walk(self._next(node_id))
        elif kind == "ask":
            self._say("info", "Time passes: no answer came.", node_id)
            await self._walk(self._next(node_id, "no"))

    async def _start(self, text: str) -> None:
        node = next((n for n in self.nodes.values() if n.get("type") == "trigger"), None)
        if node is None:
            self._end("There is no Trigger card.")
            return
        node_id = str(node["id"])
        needs_words = self.trigger in ("message_contains", "comment", "dm_keyword")
        if needs_words and not (self.keyword or "").strip():
            self._say("problem", "Add the words to look for in the Trigger card first.", node_id)
            return
        if (needs_words or (self.trigger == "story_reply" and self.keyword)) and (
            not matches_keyword(text, self.keyword, plurals=self.trigger in CHAT_TRIGGERS)
        ):
            self._say(
                "info", f"This wouldn't start it: none of your words ({self.keyword}) are in it.",
                node_id,
            )
            return
        self.person.first = self.person.last = text
        self.person.ticket = self.trigger == "ticket_raised"
        self._say("step", "The automation starts", node_id)
        first = self._next(node_id)
        if first is None:
            self._end("Nothing is joined to the Trigger card yet.")
            return
        await self._walk(first)

    # --- the cards ---------------------------------------------------------------------------

    async def _walk(self, node_id: str | None) -> None:
        while node_id is not None:
            node = self.nodes.get(node_id)
            self.hops += 1
            if node is None or self.hops > MAX_STEPS:
                self._end("Stopped: too many steps. Is it going in a circle?")
                return
            data: dict[str, Any] = node.get("data") or {}
            kind = str(node.get("type") or "")
            if kind in ("message", "ask"):
                port = self._message(node_id, kind, data)
            elif kind == "answer":
                port = await self._knowledge(node_id, data)
            elif kind == "delay":
                if self._next(node_id) is None:
                    break
                lasts = steps.duration(max(1, int(data.get("seconds") or 60)))
                self._say("step", f"Waits {lasts}", node_id)
                self.waiting = {"kind": "delay", "node_id": node_id}
                return
            elif kind == "condition":
                port = "yes" if self._check(data) else "no"
                self._say("step", "Yes" if port == "yes" else "No", node_id)
            elif kind == "randomizer":
                variants = data.get("variants") or [{"id": "a"}, {"id": "b"}]
                weights = [max(1, int(v.get("weight", 50))) for v in variants]
                port = str(self.random.choices(variants, weights=weights, k=1)[0]["id"])
                self._say("step", f"Takes path {port.upper()}", node_id)
            else:
                await self._simple(node_id, kind, data)
                port = "next"
            if port is None:
                return  # waiting for them, or stopped
            node_id = self._next(node_id, port)
        self._end()

    def _can_send(self, node_id: str) -> bool:
        if self.person.lead.channel != "instagram" or self.window_open:
            return True
        if self.comment_unused:
            self.comment_unused = False
            return True
        self._say(
            "problem",
            "Instagram allows only one message after a comment, until they write back. "
            "A real run stops here.",
            node_id,
        )
        self.waiting = {"kind": "end"}
        return False

    def _message(self, node_id: str, kind: str, data: dict[str, Any]) -> str | None:
        asking = kind == "ask"
        raw = talk.ask_text(self.project, data) if asking else data.get("text")
        text, media = self._render(raw), str(data.get("mediaUrl") or "")
        links: list[dict[str, str]] = []
        options: list[dict[str, str]] = []
        if not asking:
            for b in (data.get("buttons") or [])[:3]:
                title = str(b.get("title") or "Open").strip()[:80]
                if b.get("url"):
                    links.append({"title": title, "url": str(b["url"])})
                elif b.get("id"):
                    options.append({"id": str(b["id"]), "title": title})
            for qr in (data.get("quickReplies") or [])[:13]:
                if title := str(qr.get("title") or "").strip()[:80]:
                    options.append({"id": str(qr.get("id") or "qr"), "title": title})
        if not (text or media or links or options):
            self._say("problem", "This card is empty, so it is skipped.", node_id)
            return "next"
        if not self._can_send(node_id):
            return None
        self._say("bot", text, node_id, media=media, links=[link["title"] for link in links])
        self.person.replied = False
        if asking:
            self.waiting = {"kind": "ask", "node_id": node_id, "tries": 0}
            return None
        if options:
            self.waiting = {"kind": "choice", "node_id": node_id, "options": options}
            return None
        return "next"

    async def _take_answer(self, node_id: str, text: str) -> None:
        data: dict[str, Any] = self.nodes[node_id].get("data") or {}
        save = str(data.get("save") or "")
        try:
            value = talk.read_answer(self.project, save, text)
        except ValueError:
            self.waiting["tries"] += 1
            if self.waiting["tries"] < talk.MAX_TRIES:
                again = talk.retry_text(self.project, data)
                self._say("bot", self._render(again), node_id, media="", links=[])
                return
            self._say("step", "No usable answer after 3 tries", node_id)
            await self._walk(self._next(node_id, "no"))
            return
        if save:
            steps.set_contact(self.project, self.person.lead, save, value)
            self._say("step", f"Saves “{value[:80]}” on the contact", node_id)
        await self._walk(self._next(node_id))

    async def _knowledge(self, node_id: str, data: dict[str, Any]) -> str | None:
        if self.comment_unused:
            self._say("problem", "Skipped: after a comment, send a message first.", node_id)
            return "no"
        question = self.person.last if data.get("about") == "last" else self.person.first
        found = await self.answer(question, bool(data.get("use_ai")))
        if found["outcome"] == "missing":
            self._say("step", "Not found in Knowledge", node_id)
            if self._next(node_id, "no") is None:
                self._say("step", "Marks the chat “Needs reply”", node_id)
            return "no"
        if not self._can_send(node_id):
            return None
        self._say("bot", found["text"], node_id, media="", links=[])
        self.person.replied = False
        if found["outcome"] == "suggested":
            self.waiting = {"kind": "suggest", "node_id": node_id, "options": found["options"]}
            return None
        return "next"

    async def _suggested(self, node_id: str, picked: str) -> None:
        item = None
        if picked.startswith("qa:"):
            item = await self.db.scalar(
                select(KnowledgeItem).where(
                    KnowledgeItem.id == int(picked[3:]),
                    KnowledgeItem.project_id == self.project.id,
                    KnowledgeItem.audience != "team",
                )
            )
        if item is not None and item.answer:
            self._say("bot", item.answer, node_id, media="", links=[])
            self.person.replied = False
            await self._walk(self._next(node_id))
            return
        self._say("step", "None of the suggested questions fit", node_id)
        await self._walk(self._next(node_id, "no"))

    def _check(self, data: dict[str, Any]) -> bool:
        return steps.decide(
            self.project, self.person.lead, data, self.now_ms,
            tags=self.person.tags, said=self.person.last, replied=self.person.replied,
        )

    async def _team_name(self, team_id: Any) -> str | None:
        try:
            wanted = int(team_id or 0)
        except (TypeError, ValueError):
            return None
        return await self.db.scalar(
            select(InboxTeam.name).where(
                InboxTeam.id == wanted, InboxTeam.project_id == self.project.id
            )
        )

    async def _simple(self, node_id: str, kind: str, data: dict[str, Any]) -> None:
        person = self.person
        meta = dict(person.lead.metadata_json or {})
        if kind == "action":
            value = str(data.get("value") or "").strip()
            if not value:
                self._say("problem", "No tag is picked, so nothing happens.", node_id)
            elif data.get("action") == "remove_tag":
                person.tags.discard(value)
                self._say("step", f"Removes the tag “{value}”", node_id)
            elif data.get("action") == "set_stage":
                self._say("step", f"Sets the stage to “{value}”", node_id)
            else:
                person.tags.add(value)
                self._say("step", f"Adds the tag “{value}”", node_id)
        elif kind == "assign":
            who = str(data.get("assign_to") or "").strip()
            team = await self._team_name(data.get("team_id"))
            to = " and ".join(x for x in (who, team and f"the team {team}") if x)
            if to:
                if who:
                    meta["assigned_to"] = who
                if team:
                    meta["team_id"] = data.get("team_id")
                person.lead.metadata_json = meta
                self._say("step", f"Gives the chat to {to}", node_id)
            else:
                self._say("problem", "Nobody is picked, so nothing happens.", node_id)
        elif kind == "ticket":
            if person.ticket:
                self._say("step", "There is already an open ticket: keeps that one", node_id)
            else:
                subject = self._render(data.get("subject")) or "Support request"
                person.ticket = True
                self._say("step", f"Opens a ticket: “{subject[:120]}”", node_id)
        elif kind == "note":
            text = self._render(data.get("text"))
            if text:
                self._say("step", f"Adds a team note: “{text[:200]}”", node_id)
            else:
                self._say("problem", "The note is empty, so nothing happens.", node_id)
        elif kind == "notify":
            target = str(data.get("to") or "everyone")
            who = "everyone on the team"
            if target.startswith("user:"):
                who = target[5:]
            elif target.startswith("team:"):
                who = f"the team {await self._team_name(target[5:]) or '(deleted)'}"
            self._say("step", f"Notifies {who}", node_id)
        elif kind == "handoff":
            self._say("step", "Hands the chat to a person. The bot stays quiet.", node_id)
        elif kind == "contact":
            value = self._render(data.get("value"))
            try:
                steps.set_contact(
                    self.project, person.lead, str(data.get("field") or ""), value
                )
                self._say("step", f"Saves “{value[:80]}” on the contact", node_id)
            except ValueError as exc:
                self._say("problem", f"Not saved: {exc}", node_id)
        else:
            self._say("problem", "This card isn't supported any more.", node_id)
