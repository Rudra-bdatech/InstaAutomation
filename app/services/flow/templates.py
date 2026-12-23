"""Ready-made automations: a new one can start as a copy of one of these.

A copy is an ordinary draft. Text the owner must fill in is written as "[your …]", and an
automation can't be published while any is left (see `unfilled`)."""

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

Node = dict[str, Any]

CHAT = ("web", "whatsapp", "instagram")
CHAT_AND_EMAIL = (*CHAT, "email")

_UNFILLED = re.compile(r"\[your [^\]]*\]", re.IGNORECASE)


def unfilled(graph: dict[str, Any]) -> str | None:
    """The first "[your …]" that still has to be filled in."""
    for node in graph.get("nodes") or []:
        found = _UNFILLED.search(json.dumps(node.get("data") or {}, ensure_ascii=False))
        if found:
            return found.group()
    return None


@dataclass(frozen=True)
class Template:
    id: str
    name: str
    about: str
    icon: str  # a step type, for its icon
    trigger: str
    channels: tuple[str, ...]  # where it makes sense
    steps: Callable[[], tuple[list[Node], list[tuple[str, str, str]]]]
    keyword: str = ""
    repeat: bool = False
    needs: tuple[str, ...] = ()  # hours | knowledge
    public_replies: list[str] = field(default_factory=list)

    def graph(self, channels: list[str]) -> dict[str, Any]:
        nodes, edges = self.steps()
        trigger = _card(
            "trigger", "trigger", 0, 0,
            triggerType=self.trigger, keyword=self.keyword, repeat=self.repeat,
            channels=[c for c in channels if c in self.channels],
        )
        return {
            "nodes": [trigger, *nodes],
            "edges": [
                {"id": f"e-{a}-{port}", "source": a, "sourceHandle": port, "target": b}
                for a, port, b in edges
            ],
        }


def _card(card_id: str, kind: str, column: float, row: float, **data: Any) -> Node:
    return {
        "id": card_id,
        "type": kind,
        "position": {"x": 100 + column * 340, "y": 150 + row * 210},
        "data": data,
    }


def _message(card_id: str, column: float, row: float, text: str, *choices: str) -> Node:
    return _card(
        card_id, "message", column, row, text=text, buttons=[],
        quickReplies=[{"id": f"{card_id}-{n}", "title": c} for n, c in enumerate(choices, 1)],
    )


ASK_EMAIL = {"save": "email", "timeout": 3600}
TICKET = {"subject": "{{question}}", "category": "other"}


def _email_then_answer() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _card("has-email", "condition", 1, 0, check="email", tag=""),
        _card("ask-email", "ask", 2, 1, **ASK_EMAIL,
              text="Happy to help! What is your email address, in case we get cut off?"),
        _card("answer", "answer", 3, 0, about="start", use_ai=False),
        _card("ticket", "ticket", 4, 1, **TICKET),
        _message("saved", 5, 1, "I couldn't find that one, so I passed it to our team. "
                 "Your ticket number is {{ticket}}. We will reply soon."),
    ], [
        ("trigger", "next", "has-email"), ("has-email", "yes", "answer"),
        ("has-email", "no", "ask-email"), ("ask-email", "next", "answer"),
        ("ask-email", "no", "answer"), ("answer", "no", "ticket"), ("ticket", "next", "saved"),
    ]


def _out_of_hours() -> tuple[list[Node], list[tuple[str, str, str]]]:
    # The tag remembers who already has a ticket for this closed time, so they are asked only
    # once. It comes off when they write during working hours.
    tag = "out of hours"
    return [
        _card("open", "condition", 1, 0, check="hours", tag=""),
        _card("untag", "action", 2, -1, action="remove_tag", value=tag),
        _card("answer", "answer", 2, 0.5, about="start", use_ai=False),
        _card("asked", "condition", 3, 1, check="tag", tag=tag),
        _card("tag", "action", 4, 1.5, action="add_tag", value=tag),
        _card("has-email", "condition", 5, 1.5, check="email", tag=""),
        _card("ask-email", "ask", 6, 2.5, **ASK_EMAIL,
              text="Our team is away right now. What is your email address, so we can reply?"),
        _card("ticket", "ticket", 7, 1.5, **TICKET),
        _message("saved", 8, 1.5, "Our team is away right now, but your message is saved. Your "
                 "ticket number is {{ticket}}. We will reply when we are back."),
    ], [
        ("trigger", "next", "open"), ("open", "yes", "untag"), ("open", "no", "answer"),
        ("answer", "no", "asked"), ("asked", "no", "tag"), ("tag", "next", "has-email"),
        ("has-email", "yes", "ticket"), ("has-email", "no", "ask-email"),
        ("ask-email", "next", "ticket"), ("ask-email", "no", "ticket"),
        ("ticket", "next", "saved"),
    ]


def _welcome_menu() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _message("menu", 1, 0, "Hi! Welcome. What can we help you with?",
                 "Prices", "I have a question", "Talk to a person"),
        _message("prices", 2, -1, "Here are our prices: [your prices]"),
        _card("ask", "ask", 2, 0, text="Sure, what would you like to know?", save="",
              timeout=3600),
        _card("answer", "answer", 3, 0, about="last", use_ai=False),
        _card("notify", "notify", 4, 1, to="everyone", text="{{message}}"),
        _message("person", 5, 1, "Thanks! Someone from our team will reply here."),
        _card("handoff", "handoff", 6, 1),
    ], [
        ("trigger", "next", "menu"), ("menu", "menu-1", "prices"), ("menu", "menu-2", "ask"),
        ("menu", "menu-3", "notify"), ("ask", "next", "answer"), ("answer", "no", "notify"),
        ("notify", "next", "person"), ("person", "next", "handoff"),
    ]


def _price_follow_up() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _message("prices", 1, 0, "Here are our prices: [your prices]"),
        _card("tag", "action", 2, 0, action="add_tag", value="asked price"),
        # Under a day: Instagram allows no message later than 24 hours after theirs.
        _card("wait", "delay", 3, 0, seconds=20 * 3600),
        _card("replied", "condition", 4, 0, check="replied", tag=""),
        _message("follow-up", 5, 0.5, "Hi again! Did you have any questions about our prices? "
                 "I am happy to help."),
    ], [
        ("trigger", "next", "prices"), ("prices", "next", "tag"), ("tag", "next", "wait"),
        ("wait", "next", "replied"), ("replied", "no", "follow-up"),
    ]


def _refund() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _card("order", "ask", 1, 0, save="", timeout=3600,
              text="Sorry to hear that. What is your order number, or the name on the order?"),
        _card("note", "note", 2, -0.5, text="Order: {{message}}"),
        _card("tag", "action", 3, 0, action="add_tag", value="refund"),
        _card("ticket", "ticket", 4, 0, subject="Refund: {{question}}", category="refund"),
        _message("saved", 5, 0, "Thank you. Our team will look at it and reply here. "
                 "Your ticket number is {{ticket}}."),
        _card("notify", "notify", 6, 0, to="everyone", text="Refund request: {{question}}"),
    ], [
        ("trigger", "next", "order"), ("order", "next", "note"), ("order", "no", "tag"),
        ("note", "next", "tag"), ("tag", "next", "ticket"), ("ticket", "next", "saved"),
        ("saved", "next", "notify"),
    ]


def _person() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _card("notify", "notify", 1, 0, to="everyone", text="Wants a person: {{message}}"),
        _card("open", "condition", 2, 0, check="hours", tag=""),
        _message("now", 3, -0.5, "Of course. Someone from our team will reply here shortly."),
        _message("later", 3, 0.5, "Of course. Our team is away right now and will reply here "
                 "when we are back."),
        _card("handoff", "handoff", 4, 0),
    ], [
        ("trigger", "next", "notify"), ("notify", "next", "open"), ("open", "yes", "now"),
        ("open", "no", "later"), ("now", "next", "handoff"), ("later", "next", "handoff"),
    ]


def _ticket_received() -> tuple[list[Node], list[tuple[str, str, str]]]:
    return [
        _message("got-it", 1, 0, "We got your request. Your ticket number is {{ticket}}. "
                 "We will reply as soon as we can."),
        _card("notify", "notify", 2, 0, to="everyone", text="New ticket {{ticket}}: {{question}}"),
    ], [("trigger", "next", "got-it"), ("got-it", "next", "notify")]


def _comment_link() -> tuple[list[Node], list[tuple[str, str, str]]]:
    # One message only: Instagram allows no more after a comment until they write back.
    link = _message("link", 1, 0, "Thanks for your comment! Here is the link:")
    link["data"]["buttons"] = [{"id": "open", "title": "Open", "url": "https://[your link]"}]
    return [link], [("trigger", "next", "link")]


TEMPLATES: tuple[Template, ...] = (
    Template(
        "welcome-menu", "Welcome menu",
        "Greets new people and lets them pick: prices, a question, or a person.",
        "message", "first_message", CHAT, _welcome_menu, needs=("knowledge",),
    ),
    Template(
        "email-then-answer", "Collect email, then answer",
        "Asks new people for their email, answers from Knowledge, and opens a ticket if there "
        "is no answer.",
        "ask", "first_message", CHAT, _email_then_answer, needs=("knowledge",),
    ),
    Template(
        "out-of-hours", "Out of hours, then ticket",
        "When you are closed: answers from Knowledge, or takes their email and opens a ticket.",
        "delay", "message_contains", CHAT, _out_of_hours,
        keyword="*", repeat=True, needs=("hours", "knowledge"),
    ),
    Template(
        "price-follow-up", "Price question, then follow up",
        "Sends your prices, then checks in after 20 hours if they went quiet.",
        "condition", "message_contains", CHAT_AND_EMAIL, _price_follow_up,
        keyword="price, prices, pricing, cost, how much",
    ),
    Template(
        "refund", "Refund request",
        "Asks for the order, opens a ticket and tells your team.",
        "ticket", "message_contains", CHAT_AND_EMAIL, _refund,
        keyword="refund, money back, return my order", repeat=True,
    ),
    Template(
        "person", "Talk to a person",
        "Hands the chat to your team and says when to expect a reply.",
        "handoff", "message_contains", CHAT_AND_EMAIL, _person,
        keyword="human, real person, talk to someone, speak to someone, agent", repeat=True,
    ),
    Template(
        "ticket-received", "Ticket received",
        "Sends the ticket number for every new ticket and tells your team.",
        "notify", "ticket_raised", CHAT_AND_EMAIL, _ticket_received, repeat=True,
    ),
    Template(
        "comment-link", "Comment, then send a link",
        "Someone comments a word on your post and gets your link in a private message.",
        "message", "comment", ("instagram",), _comment_link, keyword="link",
        public_replies=["Sent you a message!", "Check your messages!"],
    ),
)

BY_ID = {t.id: t for t in TEMPLATES}
