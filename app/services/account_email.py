"""Invite and password-reset emails for teammate accounts."""

from html import escape

from app.core.config import get_settings
from app.core.security import create_password_link_token
from app.models.team import TeamUser
from app.services.email import send_email


def password_link(user: TeamUser, purpose: str) -> str:
    token = create_password_link_token(user.id, user.password_hash, purpose)
    return f"{get_settings().BASE_URL.rstrip('/')}/set-password#t={token}"


TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0"'
CARD_STYLE = (
    "max-width:480px;background:#ffffff;border-radius:14px;padding:32px;"
    "font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827;"
)
BUTTON_STYLE = (
    "display:inline-block;background:#111827;color:#ffffff;text-decoration:none;"
    "font-size:15px;font-weight:600;padding:12px 22px;border-radius:10px;"
)


def _render(heading: str, intro: str, button: str, link: str, footer: str) -> str:
    href = escape(link, quote=True)
    return f"""<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f4f4f5;">
<table {TABLE} style="background:#f4f4f5;padding:32px 12px;"><tr><td align="center">
<table {TABLE} style="{CARD_STYLE}">
<tr><td style="font-size:13px;letter-spacing:.2em;color:#6b7280;padding-bottom:20px;">
HELPASSIST</td></tr>
<tr><td style="font-size:20px;font-weight:600;padding-bottom:12px;">{escape(heading)}</td></tr>
<tr><td style="font-size:15px;line-height:1.55;color:#374151;padding-bottom:24px;">
{escape(intro)}</td></tr>
<tr><td style="padding-bottom:24px;">
<a href="{href}" style="{BUTTON_STYLE}">{escape(button)}</a>
</td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#6b7280;">{escape(footer)}</td></tr>
</table>
</td></tr></table>
</body></html>"""


async def send_invite(user: TeamUser, invited_by: str) -> None:
    link = password_link(user, "invite")
    intro = (
        f"Hi {user.display_name}, {invited_by} added you to HelpAssist. "
        f"Your username is {user.username}. Pick a password to finish setting up your account."
    )
    footer = (
        "This link works once and expires in 7 days. "
        "If you weren't expecting it, ignore this email."
    )
    await send_email(
        to=user.email or "",
        subject="You're invited to HelpAssist",
        text=f"{intro}\n\nSet your password: {link}\n\n{footer}",
        html=_render("You're invited to HelpAssist", intro, "Set your password", link, footer),
        from_name="HelpAssist",
    )


async def send_reset(user: TeamUser) -> None:
    link = password_link(user, "reset")
    intro = (
        f"Hi {user.display_name}, someone asked to reset the password for your HelpAssist "
        f"account ({user.username})."
    )
    footer = (
        "This link works once and expires in 1 hour. If you didn't ask for this, ignore this "
        "email and your password stays the same."
    )
    await send_email(
        to=user.email or "",
        subject="Reset your HelpAssist password",
        text=f"{intro}\n\nChoose a new password: {link}\n\n{footer}",
        html=_render("Reset your password", intro, "Choose a new password", link, footer),
        from_name="HelpAssist",
    )
