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
