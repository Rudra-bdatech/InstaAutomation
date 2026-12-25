"""Invite and password-reset emails for teammate accounts."""

from html import escape

from app.core.config import get_settings
from app.core.security import create_password_link_token
from app.models.team import TeamUser
from app.services.email import send_email

MAIN_ADMIN_ID = 0  # in links: teammates start at 1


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


def _button(button: str, link: str) -> str:
    return f'<a href="{escape(link, quote=True)}" style="{BUTTON_STYLE}">{escape(button)}</a>'


def _render(heading: str, intro: str, middle: str, footer: str) -> str:
    return f"""<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f4f4f5;">
<table {TABLE} style="background:#f4f4f5;padding:32px 12px;"><tr><td align="center">
<table {TABLE} style="{CARD_STYLE}">
<tr><td style="font-size:13px;letter-spacing:.2em;color:#6b7280;padding-bottom:20px;">
HELPASSIST</td></tr>
<tr><td style="font-size:20px;font-weight:600;padding-bottom:12px;">{escape(heading)}</td></tr>
<tr><td style="font-size:15px;line-height:1.55;color:#374151;padding-bottom:24px;">
{escape(intro)}</td></tr>
{f'<tr><td style="padding-bottom:24px;">{middle}</td></tr>' if middle else ""}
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
        html=_render(
            "You're invited to HelpAssist", intro, _button("Set your password", link), footer
        ),
        from_name="HelpAssist",
    )


RESET_FOOTER = (
    "This link works once and expires in 1 hour. If you didn't ask for this, ignore this "
    "email and your password stays the same."
)


async def _send_reset_link(to: str, intro: str, link: str) -> None:
    await send_email(
        to=to,
        subject="Reset your HelpAssist password",
        text=f"{intro}\n\nChoose a new password: {link}\n\n{RESET_FOOTER}",
        html=_render(
            "Reset your password", intro, _button("Choose a new password", link), RESET_FOOTER
        ),
        from_name="HelpAssist",
    )


async def send_reset(user: TeamUser) -> None:
    intro = (
        f"Hi {user.display_name}, someone asked to reset the password for your HelpAssist "
        f"account ({user.username})."
    )
    await _send_reset_link(user.email or "", intro, password_link(user, "reset"))


# ---- the main admin account ----


def admin_link_secret(password_hash: str, email: str) -> str:
    """What the main admin's reset link depends on: a new password or a new recovery email
    makes older links useless."""
    return f"{password_hash}|{email}"


async def send_admin_reset(email: str, password_hash: str) -> None:
    token = create_password_link_token(
        MAIN_ADMIN_ID, admin_link_secret(password_hash, email), "reset"
    )
    link = f"{get_settings().BASE_URL.rstrip('/')}/set-password#t={token}"
    await _send_reset_link(
        email, "Someone asked to reset the password of the main HelpAssist admin account.", link
    )


async def send_code(to: str, code: str, reason: str) -> None:
    """`reason` finishes the sentence "We received a request to ...".

    Plain wording with "security code" and the code right after "Use this code:" gives Gmail the
    best chance to offer its Copy code button (it decides by itself; there is no setting).
    """
    intro = f"We received a request to {reason}. Use this code:"
    footer = (
        "This code expires in 10 minutes and works once. Never share it. If you have a "
        "HelpAssist admin account and didn't ask for this, someone knows its password: change "
        "it now."
    )
    big = (
        '<span style="font-size:30px;font-weight:700;letter-spacing:.24em;">'
        f"{escape(code)}</span>"
    )
    await send_email(
        to=to,
        subject=f"Your HelpAssist security code: {code}",
        text=f"{intro}\n\n{code}\n\n{footer}",
        html=_render("Your security code", intro, big, footer),
        from_name="HelpAssist",
    )


async def send_alert(to: str, what: str, ip: str) -> None:
    footer = (
        "If this was you, there is nothing to do. If not, reset the password from the login "
        "page straight away, or ask whoever runs your server to."
    )
    intro = f"{what} (internet address {ip})."
    await send_email(
        to=to,
        subject="A change to your HelpAssist admin account",
        text=f"{intro}\n\n{footer}",
        html=_render("Your admin account changed", intro, "", footer),
        from_name="HelpAssist",
    )
