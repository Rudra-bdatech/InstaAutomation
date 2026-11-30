"""Tests for whole-word keyword matching and flow trigger priority."""

from app.models.flow import Flow
from app.services.flow.matcher import match_comment_flow, matches_keyword


def test_matches_keyword_whole_word() -> None:
    assert matches_keyword("Send me the GUIDE!!", "guide") is True
    assert matches_keyword("guide", "GUIDE") is True
    assert matches_keyword("guides please", "guide") is False
    assert matches_keyword("misguided", "guide") is False
    assert matches_keyword("Can I get the pdf?", "guide, pdf, link") is True
    assert matches_keyword("anything here", "*") is True
    assert matches_keyword("   ", "*") is False


def test_match_comment_flow_prefers_specific_media() -> None:
    global_flow = Flow(
        id=1,
        name="Global",
        trigger_type="comment",
        keyword="guide",
        media_id=None,
        enabled=True,
        status="published",
    )
    specific_flow = Flow(
        id=2,
        name="Reel Specific",
        trigger_type="comment",
        keyword="guide",
        media_id="reel_123",
        enabled=True,
        status="published",
    )
    matched = match_comment_flow([global_flow, specific_flow], "guide!", "reel_123")
    assert matched is not None
    assert matched.id == 2
