"""Website banners: what each option means, its safe default, and what the website receives.

Every option of a banner's design is checked here, so the widget script can trust the values
it is sent (colours are real hex colours, links are http(s), lists are short).
"""

import re
from typing import Any

from app.api.routes.projects import clean_path_rules
from app.models.banner import WebsiteBanner

MAX_BANNERS = 20

DEFAULT_DESIGN: dict[str, Any] = {
    "text": "",
    "placement": "top",  # top | bottom
    "style": "bar",  # bar (full width) | floating (a card with rounded corners)
    "push_page": True,  # a top bar moves the page down instead of covering it
    "stay_on_screen": False,  # a top bar stays pinned while scrolling (off: it scrolls away)
    "align": "center",  # left | center
    "text_size": "medium",  # small | medium | large
    "bold": False,
    "bg_type": "solid",  # solid | gradient
    "bg_color": "#111827",
    "bg_color_2": "#4f46e5",
    "gradient_angle": 90,
    "text_color": "#ffffff",
    "action": "none",  # none | link | chat | email
    "button_label": "Learn more",
    "button_color": "#ffffff",
    "button_text_color": "#111827",
    "link_url": "",
    "link_new_tab": False,
    "email_placeholder": "Your email",
    "thanks_text": "Thanks! We'll be in touch.",
    "dismissible": True,
    "reshow": "never",  # never | next_visit | days (after the visitor closes it)
    "reshow_days": 7,
    "delay_seconds": 0,
    "pages_only": [],  # show only on these pages (same rules as the chat button)
    "pages_hide": [],  # never show on these pages
    "devices": "all",  # all | desktop | mobile
    "audience": "everyone",  # everyone | new | returning
}

_CHOICES: dict[str, tuple[str, ...]] = {
    "placement": ("top", "bottom"),
    "style": ("bar", "floating"),
    "align": ("left", "center"),
    "text_size": ("small", "medium", "large"),
    "bg_type": ("solid", "gradient"),
    "action": ("none", "link", "chat", "email"),
    "reshow": ("never", "next_visit", "days"),
    "devices": ("all", "desktop", "mobile"),
    "audience": ("everyone", "new", "returning"),
}
_COLOURS = ("bg_color", "bg_color_2", "text_color", "button_color", "button_text_color")
_HEX = re.compile(r"#[0-9a-fA-F]{6}")


class BannerError(ValueError):
    pass


def _text(raw: Any, limit: int, default: str = "") -> str:
    text = re.sub(r"\s+", " ", str(raw if raw is not None else default)).strip()[:limit]
    return text or default


def _int(raw: Any, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(raw)))
    except (TypeError, ValueError):
        return default


def clean_design(raw: dict[str, Any], *, strict: bool = True) -> dict[str, Any]:
    """A complete, checked design. With `strict`, mistakes the admin must fix raise BannerError;
    otherwise (reading stored data) bad values fall back to the defaults."""
    d = {**DEFAULT_DESIGN, **{k: v for k, v in (raw or {}).items() if k in DEFAULT_DESIGN}}
    out: dict[str, Any] = {}
    out["text"] = _text(d["text"], 300)
    for name, options in _CHOICES.items():
        out[name] = d[name] if d[name] in options else DEFAULT_DESIGN[name]
    for name in _COLOURS:
        value = str(d[name] or "").strip()
        out[name] = value if _HEX.fullmatch(value) else DEFAULT_DESIGN[name]
    for name in ("push_page", "stay_on_screen", "bold", "link_new_tab", "dismissible"):
        out[name] = bool(d[name])
    out["gradient_angle"] = _int(d["gradient_angle"], 90, 0, 360)
    out["reshow_days"] = _int(d["reshow_days"], 7, 1, 365)
    out["delay_seconds"] = _int(d["delay_seconds"], 0, 0, 120)
    out["button_label"] = _text(d["button_label"], 30, "Learn more")
    out["email_placeholder"] = _text(d["email_placeholder"], 40, "Your email")
    out["thanks_text"] = _text(d["thanks_text"], 120, "Thanks! We'll be in touch.")
    link = str(d["link_url"] or "").strip()[:500]
    if link and not link.startswith(("https://", "http://", "/")):
        # People type "example.com/sale"; anything else (javascript:, mailto:...) is dropped.
        bare = re.match(r"^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]\S*)?$", link, re.I)
        link = "https://" + link if bare else ""
    out["link_url"] = link
    out["pages_only"] = clean_path_rules(d["pages_only"])
    out["pages_hide"] = clean_path_rules(d["pages_hide"])
    if strict:
        if not out["text"]:
            raise BannerError("Write the banner's message.")
        if out["action"] == "link" and not out["link_url"]:
            raise BannerError("Add the link the button opens, like yourwebsite.com/sale.")
    return out


def enabled_for(project: Any) -> bool:
    """Banners are switched on for this project in Settings (off unless turned on)."""
    return bool((getattr(project, "widget_settings", None) or {}).get("banners_enabled"))


def is_live(banner: WebsiteBanner, now_ms: int) -> bool:
    """Switched on, and today is within its dates."""
    if not banner.enabled:
        return False
    if banner.starts_at_ms and now_ms < banner.starts_at_ms:
        return False
    return not (banner.ends_at_ms and now_ms >= banner.ends_at_ms)


def status_of(banner: WebsiteBanner, now_ms: int) -> str:
    """live | scheduled | ended | off (for the dashboard list)."""
    if not banner.enabled:
        return "off"
    if banner.starts_at_ms and now_ms < banner.starts_at_ms:
        return "scheduled"
    if banner.ends_at_ms and now_ms >= banner.ends_at_ms:
        return "ended"
    return "live"


def for_widget(banner: WebsiteBanner) -> dict[str, Any]:
    """What the website receives: the design plus an id and a version, so a visitor who closed
    a banner sees it again once the team changes it."""
    return {
        "id": banner.id,
        "version": banner.updated_at_ms,
        **clean_design(banner.design or {}, strict=False),
    }
