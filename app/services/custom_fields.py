"""Custom fields: extra details the team records on chats and tickets (Order ID, Issue type...).

A project defines its fields (`projects.custom_fields`):
    {"id", "label", "type": text|number|select|yesno, "options": [...], "applies_to": chat|ticket}
Values are kept by field id: on a chat in `leads.metadata_json["fields"]`, on a ticket in
`tickets.fields`. A deleted field's values stay stored but are no longer shown.
"""

import re
import uuid
from typing import Any

MAX_FIELDS = 20
MAX_OPTIONS = 30
MAX_LABEL = 40
MAX_OPTION = 60
MAX_TEXT = 300
TYPES = ("text", "number", "select", "yesno")
APPLIES_TO = ("chat", "ticket")


class FieldError(ValueError):
    pass


def _squash(text: Any, limit: int) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()[:limit]


def clean_definitions(fields: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Checked, trimmed field definitions. Raises FieldError with a message for the admin."""
    if len(fields) > MAX_FIELDS:
        raise FieldError(f"You can have up to {MAX_FIELDS} fields.")
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for f in fields:
        label = _squash(f.get("label"), MAX_LABEL)
        if not label:
            raise FieldError("Every field needs a name.")
        ftype = str(f.get("type") or "text")
        if ftype not in TYPES:
            raise FieldError(f"Unknown field type: {ftype}")
        applies = str(f.get("applies_to") or "chat")
        if applies not in APPLIES_TO:
            raise FieldError(f"A field is for chats or tickets, not {applies}.")
        key = (applies, label.lower())
        if key in seen:
            raise FieldError(f"There are two {applies} fields called “{label}”.")
        seen.add(key)
        options: list[str] = []
        if ftype == "select":
            for o in f.get("options") or []:
                o = _squash(o, MAX_OPTION)
                if o and o.lower() not in (x.lower() for x in options):
                    options.append(o)
            if not options:
                raise FieldError(f"“{label}” is a dropdown: add at least one choice.")
            if len(options) > MAX_OPTIONS:
                raise FieldError(f"“{label}” can have up to {MAX_OPTIONS} choices.")
        fid = re.sub(r"[^a-z0-9_]", "", str(f.get("id") or "").lower())[:24]
        out.append(
            {
                "id": fid or uuid.uuid4().hex[:10],
                "label": label,
                "type": ftype,
                "options": options,
                "applies_to": applies,
            }
        )
    return out


def definitions(project_fields: Any, applies_to: str | None = None) -> list[dict[str, Any]]:
    """The project's fields as stored (optionally only those for chats or tickets)."""
    fields = [f for f in (project_fields or []) if isinstance(f, dict) and f.get("id")]
    return [f for f in fields if applies_to is None or f.get("applies_to") == applies_to]


def clean_value(field: dict[str, Any], value: Any) -> Any:
    """The value to store for this field, or None to clear it. Raises FieldError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    ftype = field.get("type")
    label = field.get("label", "This field")
    if ftype == "text":
        return _squash(value, MAX_TEXT)
    if ftype == "number":
        try:
            num = float(str(value).replace(",", "").strip())
        except ValueError as exc:
            raise FieldError(f"“{label}” must be a number.") from exc
        if num != num or abs(num) > 1e12:  # NaN or absurd
            raise FieldError(f"“{label}” must be a number.")
        return int(num) if num.is_integer() else round(num, 4)
    if ftype == "yesno":
        if isinstance(value, bool):
            return value
        text = str(value).strip().lower()
        if text in ("yes", "true", "1"):
            return True
        if text in ("no", "false", "0"):
            return False
        raise FieldError(f"“{label}” must be yes or no.")
    if ftype == "select":
        text = _squash(value, MAX_OPTION)
        for option in field.get("options") or []:
            if option.lower() == text.lower():
                return option
        raise FieldError(f"“{text}” isn't one of the choices for “{label}”.")
    raise FieldError("Unknown field type.")


def set_values(
    current: dict[str, Any] | None,
    fields: list[dict[str, Any]],
    updates: dict[str, Any],
) -> dict[str, Any]:
    """`current` with `updates` applied (cleared values removed). Unknown fields: FieldError."""
    by_id = {f["id"]: f for f in fields}
    out = dict(current or {})
    for fid, value in updates.items():
        field = by_id.get(fid)
        if field is None:
            raise FieldError("That field no longer exists. Reload the page.")
        cleaned = clean_value(field, value)
        if cleaned is None:
            out.pop(fid, None)
        else:
            out[fid] = cleaned
    return out


def shown_values(values: Any, fields: list[dict[str, Any]]) -> dict[str, Any]:
    """Only the values of fields that still exist."""
    ids = {f["id"] for f in fields}
    return {k: v for k, v in (values or {}).items() if k in ids} if isinstance(values, dict) else {}


def display(field: dict[str, Any], value: Any) -> str:
    """A value as text (CSV export, reports)."""
    if value is None:
        return ""
    if field.get("type") == "yesno":
        return "Yes" if value else "No"
    return str(value)
