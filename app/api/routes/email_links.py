"""Public pages that reply emails link to: continue the chat, and stop the emails."""

import html
import json
import secrets

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import HTMLResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.guards import page_csp
from app.core.security import verify_email_optout_token
from app.models.lead import Lead
from app.models.project import Project
from app.services.conversations import lock_lead
from app.services.reply_email import OPTOUT_KEY

router = APIRouter(include_in_schema=False)

NO_INDEX = {
    "X-Robots-Tag": "noindex",
    # The widget's same-origin config request needs Referer to prove where it runs.
    "Referrer-Policy": "same-origin",
    "Cache-Control": "no-store",
}


def _page(title: str, body: str) -> str:
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="same-origin">
<title>{html.escape(title)}</title></head>
<body style="margin:0;min-height:100vh;background:#f6f6f8;
font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">{body}</body></html>"""


@router.get("/chat/{key}")
async def hosted_chat(key: str, db: AsyncSession = Depends(get_db)) -> HTMLResponse:
    """The chat on its own page: the email's Reply button opens the visitor's conversation."""
    project = await db.scalar(select(Project).where(Project.widget_key == key))
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    # json.dumps + escaping "<" keeps the key safe inside the script tag.
    js_key = json.dumps(project.widget_key).replace("<", "\\u003c")
    nonce = secrets.token_urlsafe(12)
    script = f"""<script nonce="{nonce}">
(function () {{
  var key = {js_key};
  var m = /[#&]t=([^&]+)/.exec(location.hash);
  if (m) {{
    var token = decodeURIComponent(m[1]);
    try {{ localStorage.setItem('instaflow_widget_' + key, token); }} catch (e) {{}}
    history.replaceState(null, '', location.pathname);
  }}
  var s = document.createElement('script');
  s.src = '/widget.js';
  s.async = true;
  s.setAttribute('data-key', key);
  s.setAttribute('data-open', '1');
  document.body.appendChild(s);
}})();
</script>"""
    headers = {**NO_INDEX, "Content-Security-Policy": page_csp(nonce)}
    return HTMLResponse(_page(project.name or "Chat", script), headers=headers)


async def _optout_lead(db: AsyncSession, token: str) -> tuple[Project, Lead]:
    found = verify_email_optout_token(token)
    if found is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not valid")
    project = await db.scalar(select(Project).where(Project.id == found[0]))
    lead = await db.scalar(
        select(Lead).where(Lead.project_id == found[0], Lead.subscriber_id == found[1])
    )
    if project is None or lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not valid")
    return project, lead


def _card(text: str, extra: str = "") -> str:
    return (
        '<div style="max-width:420px;margin:15vh auto 0;background:#fff;border-radius:18px;'
        'padding:28px;border:1px solid #ececf0;text-align:center;font-size:15px;color:#111">'
        f"<p style=\"margin:0 0 18px\">{text}</p>{extra}</div>"
    )


@router.get("/email/stop/{token}")
async def stop_emails_page(token: str, db: AsyncSession = Depends(get_db)) -> HTMLResponse:
    """Ask before stopping: mail scanners open links, so only the button's POST unsubscribes."""
    project, lead = await _optout_lead(db, token)
    name = html.escape(project.name or "this team")
    if (lead.metadata_json or {}).get(OPTOUT_KEY):
        body = _card(f"You won't get reply emails from {name} for this conversation.")
    else:
        button = (
            '<form method="post"><button type="submit" style="background:#111;color:#fff;'
            'border:0;border-radius:10px;padding:11px 22px;font-size:15px;font-weight:600;'
            'cursor:pointer">Stop emails</button></form>'
        )
        body = _card(f"Stop getting reply emails from {name} for this conversation?", button)
    return HTMLResponse(_page("Email preferences", body), headers=NO_INDEX)


@router.post("/email/stop/{token}")
async def stop_emails(token: str, db: AsyncSession = Depends(get_db)) -> HTMLResponse:
    """The button above, and mail apps' one-click unsubscribe (List-Unsubscribe-Post)."""
    project, lead = await _optout_lead(db, token)
    await lock_lead(db, lead)
    lead.metadata_json = {**(lead.metadata_json or {}), OPTOUT_KEY: True}
    await db.commit()
    name = html.escape(project.name or "this team")
    body = _card(f"Done. You won't get reply emails from {name} for this conversation.")
    return HTMLResponse(_page("Email preferences", body), headers=NO_INDEX)
