"""Tests for Meta webhook payload normalization (comments, DMs, story replies, postbacks)."""

from app.services.meta.parser import parse_comments, parse_messages, parse_postbacks


def test_parse_comments_ignores_own_account() -> None:
    payload = {
        "entry": [
            {
                "id": "ig_owner_1",
                "changes": [
                    {
                        "field": "comments",
                        "value": {
                            "id": "c_1",
                            "text": "GUIDE",
                            "from": {"id": "user_99", "username": "alice"},
                            "media": {"id": "media_55"},
                        },
                    },
                    {
                        "field": "comments",
                        "value": {
                            "id": "c_2",
                            "text": "Check your DMs!",
                            "from": {"id": "ig_owner_1", "username": "owner"},
                        },
                    },
                ],
            }
        ]
    }
    comments = parse_comments(payload, now_ms=1700000000000)
    assert len(comments) == 1
    assert comments[0].comment_id == "c_1"
    assert comments[0].username == "alice"
    assert comments[0].media_id == "media_55"


def test_parse_messages_and_story_reply() -> None:
    payload = {
        "entry": [
            {
                "id": "ig_owner_1",
                "messaging": [
                    {
                        "sender": {"id": "lead_42"},
                        "recipient": {"id": "ig_owner_1"},
                        "timestamp": 1700000000,
                        "message": {
                            "mid": "mid_123",
                            "text": "Love this story!",
                            "reply_to": {"story": {"url": "https://ig.cdn/story.jpg"}},
                        },
                    }
                ],
            }
        ]
    }
    msgs = parse_messages(payload, now_ms=1700000000000)
    assert len(msgs) == 1
    assert msgs[0].lead_id == "lead_42"
    assert msgs[0].is_story_reply is True
    assert msgs[0].at_ms == 1700000000000


def test_parse_postbacks() -> None:
    payload = {
        "entry": [
            {
                "id": "ig_owner_1",
                "messaging": [
                    {
                        "sender": {"id": "lead_42"},
                        "postback": {"title": "Yes!", "payload": "FLOW:1:msg-1:btn-1"},
                    }
                ],
            }
        ]
    }
    pbs = parse_postbacks(payload, now_ms=1700000000000)
    assert len(pbs) == 1
    assert pbs[0].payload == "FLOW:1:msg-1:btn-1"
