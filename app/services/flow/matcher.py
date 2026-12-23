"""Keyword and trigger matching logic for Instagram comments, DMs, and story events."""

import re

from app.models.flow import Flow


def matches_keyword(text: str, keyword_pattern: str | None, *, plurals: bool = False) -> bool:
    """Check whether incoming text matches a trigger keyword (whole-word, case-insensitive).

    Supports comma-separated keywords (e.g. "guide, pdf, link") and wildcard "*".
    With `plurals`, "refund" also matches "refunds" (chat automations, like the simple rules).
    """
    if not keyword_pattern:
        return False
    cleaned_pattern = keyword_pattern.strip()
    if cleaned_pattern == "*":
        return bool(text.strip())

    lowered_text = text.lower()
    for raw_kw in cleaned_pattern.split(","):
        kw = raw_kw.strip().lower()
        if not kw:
            continue
        if kw == "*":
            return bool(text.strip())
        # Whole-word boundary match (handles punctuation like "guide!!" or "send guide.")
        ending = "(?:s|es)?" if plurals else ""
        regex = rf"(?<!\w){re.escape(kw)}{ending}(?!\w)"
        if re.search(regex, lowered_text):
            return True
    return False


def match_comment_flow(
    flows: list[Flow],
    text: str,
    media_id: str | None,
) -> Flow | None:
    """Find the highest-priority published comment flow matching the comment text & media_id.

    Specific media_id flows take precedence over global (media_id is None) flows.
    """
    candidates = [
        f
        for f in flows
        if f.enabled
        and f.status == "published"
        and f.trigger_type == "comment"
        and (f.media_id is None or f.media_id == media_id)
        and matches_keyword(text, f.keyword)
    ]
    if not candidates:
        return None
    # Prefer post-specific triggers over global triggers, then lowest ID
    candidates.sort(key=lambda f: (0 if f.media_id is not None else 1, f.id))
    return candidates[0]


def match_dm_flow(
    flows: list[Flow],
    text: str,
    *,
    is_new_lead: bool,
    is_story_reply: bool,
    is_story_mention: bool,
) -> Flow | None:
    """Find a matching DM, story reply, story mention, or welcome flow."""
    active = [f for f in flows if f.enabled and f.status == "published"]

    if is_story_mention:
        for f in active:
            if f.trigger_type == "story_mention":
                return f

    if is_story_reply:
        for f in active:
            if f.trigger_type == "story_reply" and (
                not f.keyword or matches_keyword(text, f.keyword)
            ):
                return f

    # DM keyword triggers
    for f in active:
        if f.trigger_type == "dm_keyword" and matches_keyword(text, f.keyword):
            return f

    # Welcome message for first-ever interaction
    if is_new_lead:
        for f in active:
            if f.trigger_type == "welcome":
                return f

    return None
