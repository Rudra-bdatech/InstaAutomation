"""Chatbot buttons on Instagram: the website's Yes/No and star buttons as quick-reply chips.

A bot message keeps its buttons as `{"type": "actions", "kind": ...}` attachments (the same
as on the website). On Instagram they become quick replies, the tappable chips above the
keyboard. A tap comes back as a DM whose quick-reply payload starts with "TKT:".
"""

from typing import Any

from app.services.meta.client import MetaQuickReply

PREFIX = "TKT:"

# Chip titles (Instagram allows 20 characters). A tap shows these words in the chat.
SOLVED_CHIPS = [("Yes, solved it", "TKT:solved"), ("No, I need help", "TKT:not_solved")]
RAISE_CHIPS = [("Yes, raise a ticket", "TKT:raise"), ("No, thanks", "TKT:no_ticket")]
SKIP_CHIP = ("Skip", "TKT:skip")
CANCEL_CHIP = ("Cancel", "TKT:cancel")
REOPEN_TITLE = "Reopen ticket"

# Taps are lead messages too, but they are not the customer's question.
CHIP_TITLES = [t for t, _ in SOLVED_CHIPS + RAISE_CHIPS] + [SKIP_CHIP[0], CANCEL_CHIP[0]]


def _rate_chips(number: str) -> list[tuple[str, str]]:
    stars = [(f"{n} ⭐", f"TKT:rate:{number}:{n}") for n in (5, 4, 3, 2, 1)]
    return [*stars, (REOPEN_TITLE, f"TKT:reopen:{number}")]


def chips_for(attachments: list[dict[str, Any]] | None) -> list[MetaQuickReply]:
    """Quick replies for a bot message's buttons (the last set of buttons wins)."""
    chips: list[tuple[str, str]] = []
    for item in attachments or []:
        if item.get("type") != "actions":
            continue
        kind = item.get("kind")
        if kind == "solved":
            chips = SOLVED_CHIPS
        elif kind == "raise_ticket":
            chips = RAISE_CHIPS
        elif kind == "rate" and item.get("ticket"):
            chips = _rate_chips(str(item["ticket"]))
        elif kind == "skip":
            chips = [SKIP_CHIP, CANCEL_CHIP]
        elif kind == "cancel":
            chips = [CANCEL_CHIP]
    return [MetaQuickReply(title=title, payload=payload) for title, payload in chips]


def parse(payload: str | None) -> list[str] | None:
    """'TKT:rate:TKT-10001:5' -> ['rate', 'TKT-10001', '5']. None if it isn't ours."""
    if not payload or not payload.startswith(PREFIX):
        return None
    parts = payload[len(PREFIX) :].split(":")
    return parts if parts and parts[0] else None
