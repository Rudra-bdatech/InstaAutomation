"""AI writing help for Help Center articles (Gemini free tier)."""

import re

from app.services import help_center as hc
from app.services.ai.setter import generate_ai_reply

# What each menu item asks for. All keep the meaning and the facts.
ACTIONS: dict[str, str] = {
    "improve": "Improve the writing: clearer, smoother and easier to scan. Keep the same length "
    "roughly.",
    "grammar": "Fix spelling, grammar and punctuation only. Change nothing else.",
    "shorter": "Make it shorter and more to the point. Keep every important step and fact.",
    "longer": "Make it a little longer by explaining the existing points more fully. Do not "
    "invent new facts, prices, dates, policies or steps.",
    "simpler": "Rewrite it in simpler words, for someone who isn't technical or whose first "
    "language isn't English.",
    "friendly": "Make the tone warmer and friendlier, still professional.",
    "formal": "Make the tone more formal and professional.",
}

_RULES = (
    "You edit articles for a company's help center. You get an HTML fragment and an "
    "instruction. Reply with the rewritten HTML fragment only: no explanation, no code "
    "fences, no <html> or <body>. Keep the same kinds of tags (p, h2, h3, ul, ol, li, strong, "
    "em, u, s, code, pre, blockquote, a, table). Keep every link (a href), image (img) and "
    "video exactly as they are. Never add facts, numbers, prices, dates, names or steps that "
    "are not in the original. Keep every number, amount, time period and unit word for word "
    "(for example, never turn \"days\" into \"business days\" or \"within\" into \"up to\"), "
    "and keep product, button and menu names exactly. Write in the same language as the "
    "original."
)

_FENCE = re.compile(r"^```[a-zA-Z]*\s*|\s*```$")

MAX_INPUT_CHARS = 20_000


async def rewrite(html: str, action: str) -> str | None:
    """The fragment rewritten as `action` asks, cleaned like any article HTML. None on failure."""
    reply = await generate_ai_reply(
        system_prompt=_RULES,
        conversation_history=[
            {"role": "user", "text": f"Instruction: {ACTIONS[action]}\n\nHTML:\n{html}"}
        ],
        temperature=0.3,
        max_tokens=8000,
        request_seconds=60.0,
    )
    if not reply:
        return None
    cleaned = hc.clean_html(_FENCE.sub("", reply.strip()))
    return cleaned if hc.html_to_text(cleaned).strip() else None


async def describe(title: str, html: str) -> str | None:
    """A one-sentence summary for the article's description field."""
    text = hc.html_to_text(html)[:6000]
    reply = await generate_ai_reply(
        system_prompt=(
            "Write the short description shown under a help article's title and in search "
            "results: one plain sentence, at most 150 characters, no quotes, no markdown. Say "
            "what the reader will learn. Use only facts from the article. Same language as "
            "the article."
        ),
        conversation_history=[{"role": "user", "text": f"Title: {title}\n\nArticle:\n{text}"}],
        temperature=0.3,
        max_tokens=1000,
        request_seconds=30.0,
    )
    if not reply:
        return None
    line = " ".join(reply.replace("```", "").split()).strip("\"' ")
    return line[:300] or None


# --- turn a support chat into a help article ------------------------------------------------

MAX_CHAT_MESSAGES = 80
MAX_CHAT_CHARS = 15_000

_FROM_CHAT_RULES = (
    "You write help-center articles for a company from a support chat between a customer "
    "and the company (its team or its chatbot). Write a general article that answers the "
    "customer's question for anyone who has it, using only what the company said in the "
    "chat. Never include anything about this particular customer: no names, emails, phone "
    "numbers, addresses, order or account numbers, dates of their orders, or quotes of their "
    "messages. Write for any reader: state the general rule, not how it applied to this "
    "customer (write \"Delivery is free on orders above Rs 999\", not \"your order is free "
    "because it is above Rs 999\"). Never add facts, prices, time periods, policies, links or "
    "steps the company did not say. Keep numbers and product, button and menu names "
    "exactly as written.\n\n"
    "Reply in exactly this format and nothing else:\n"
    "TITLE: <the question or task, as customers would search for it, at most 80 characters>\n"
    "DESCRIPTION: <one plain sentence, at most 150 characters, saying what the reader will "
    "learn>\n"
    "BODY:\n<the article as an HTML fragment using only p, h2, h3, ul, ol, li, strong, em, a. "
    "Short paragraphs; numbered steps when there are steps. No <html>, <body>, code fences or "
    "a repeated title.>\n\n"
    "If the customer asked several things, write about the question the company answered "
    "most fully, and ignore questions it didn't answer. Messages about tickets, ratings, "
    "\"our team is away\" and similar are not answers. Only if the company answered none of "
    "the customer's questions, reply with exactly: NO_ANSWER\n"
    "Write in the same language the company used in the chat."
)

_WHO = {"lead": "Customer", "bot": "Company (chatbot)", "assistant": "Company (chatbot)"}


def chat_transcript(messages: list[tuple[str, str]]) -> str:
    """`messages` are (role, text) pairs, oldest first; the newest are kept if it's long."""
    lines = [
        f"{_WHO.get(role, 'Company (support team)')}: {' '.join(text.split())}"
        for role, text in messages[-MAX_CHAT_MESSAGES:]
        if text and text.strip()
    ]
    out: list[str] = []
    size = 0
    for line in reversed(lines):
        size += len(line) + 1
        if size > MAX_CHAT_CHARS:
            break
        out.append(line)
    return "\n".join(reversed(out))


class ChatDraft:
    def __init__(self, title: str, description: str, body_html: str) -> None:
        self.title = title
        self.description = description
        self.body_html = body_html


def parse_chat_draft(reply: str) -> ChatDraft | None:
    """Reads the TITLE / DESCRIPTION / BODY reply. None if it said NO_ANSWER or is unusable."""
    text = _FENCE.sub("", reply.strip())
    if text.upper().startswith("NO_ANSWER"):
        return None
    m = re.search(
        r"TITLE:\s*(?P<t>.+?)\s*\n\s*DESCRIPTION:\s*(?P<d>.*?)\s*\n\s*BODY:\s*\n?(?P<b>.+)",
        text,
        re.S,
    )
    if not m:
        return None
    title = " ".join(m["t"].replace("*", "").split()).strip("\"' ")[:200]
    description = " ".join(m["d"].split()).strip("\"' ")[:300]
    body = hc.clean_html(_FENCE.sub("", m["b"].strip()))
    if not title or not hc.html_to_text(body).strip():
        return None
    return ChatDraft(title, description, body)


async def draft_from_chat(transcript: str) -> ChatDraft | None | str:
    """An article drafted from the chat; "no_answer" if the chat has no answer to share;
    None if the AI failed."""
    reply = await generate_ai_reply(
        system_prompt=_FROM_CHAT_RULES,
        conversation_history=[{"role": "user", "text": f"Support chat:\n{transcript}"}],
        temperature=0.3,
        max_tokens=6000,
        request_seconds=60.0,
    )
    if not reply:
        return None
    if reply.strip().upper().startswith("NO_ANSWER"):
        return "no_answer"
    return parse_chat_draft(reply)
