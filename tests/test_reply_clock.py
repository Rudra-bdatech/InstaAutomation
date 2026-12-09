"""The chat reply clock only counts time inside working hours."""

from datetime import UTC, datetime

from app.models.project import Project
from app.services.tickets import working_ms_between

MIN = 60_000


def _ms(text: str) -> int:
    """A moment given in IST (UTC+5:30), e.g. "2026-12-07 18:50" (a Monday)."""
    local = datetime.fromisoformat(text).replace(tzinfo=UTC)
    return int(local.timestamp() * 1000) - 330 * MIN


def _project(**hours: object) -> Project:
    return Project(name="Shop", ticket_settings={"hours_enabled": True, **hours})


def test_hours_off_counts_everything() -> None:
    p = Project(name="Shop", ticket_settings={"hours_enabled": False})
    assert working_ms_between(p, _ms("2026-12-07 22:00"), _ms("2026-12-08 08:00")) == 600 * MIN


def test_night_does_not_count() -> None:
    p = _project()  # Mon-Sat 10:00-19:00 IST
    # Message at 18:50 Monday, reply at 10:05 Tuesday: 10 + 5 minutes of working time.
    assert working_ms_between(p, _ms("2026-12-07 18:50"), _ms("2026-12-08 10:05")) == 15 * MIN
    # Sent at night, still before opening: nothing has counted yet.
    assert working_ms_between(p, _ms("2026-12-07 23:00"), _ms("2026-12-08 09:59")) == 0


def test_days_off_are_skipped() -> None:
    p = _project()  # Sunday is off
    # Saturday 18:30 to Monday 10:30: 30 min Saturday + 30 min Monday.
    assert working_ms_between(p, _ms("2026-12-12 18:30"), _ms("2026-12-14 10:30")) == 60 * MIN


def test_within_one_day() -> None:
    p = _project(start="09:00", end="17:00")
    assert working_ms_between(p, _ms("2026-12-07 12:00"), _ms("2026-12-07 12:20")) == 20 * MIN
    assert working_ms_between(p, _ms("2026-12-07 12:20"), _ms("2026-12-07 12:00")) == 0
