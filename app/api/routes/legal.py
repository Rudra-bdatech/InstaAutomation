"""Public legal pages: `/privacy`, `/terms`, `/data-deletion` (also required by Meta and Microsoft).

Written in plain words. The owner and contact address come from settings (LEGAL_COMPANY,
LEGAL_CONTACT_EMAIL) so they can change without a code change.
"""

import base64
import hashlib
import hmac
import json
import secrets
from html import escape

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.models.lead import Lead
from app.models.project import Project
from app.services.audit import record
from app.services.conversations import delete_conversation, schedule_media_cleanup

router = APIRouter(tags=["legal"])

LAST_UPDATED = "25 December 2026"

_STYLE = """
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:760px;
margin:0 auto;padding:40px 20px 80px;line-height:1.65;color:#1f2328;background:#fff}
h1{font-size:30px;margin:0 0 4px}h2{font-size:20px;margin:36px 0 8px}
h3{font-size:16px;margin:22px 0 6px}
.muted{color:#656d76;font-size:14px}ul{padding-left:22px}li{margin:4px 0}
.box{background:#f6f8fa;border:1px solid #d0d7de;border-radius:10px;padding:14px 18px;margin:16px 0}
nav a{margin-right:14px;font-size:14px}a{color:#0969da}
table{border-collapse:collapse;width:100%;font-size:14px;margin:10px 0}
td,th{border:1px solid #d0d7de;padding:8px 10px;text-align:left;vertical-align:top}
th{background:#f6f8fa}
"""


def _page(title: str, body: str) -> HTMLResponse:
    s = get_settings()
    app_name = escape(s.APP_NAME)
    return HTMLResponse(
        f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{escape(title)} · {app_name}</title><style>{_STYLE}</style></head>
<body>
<nav><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a>
<a href="/data-deletion">Delete your data</a></nav>
{body}
</body></html>"""
    )


def _who() -> tuple[str, str, str]:
    s = get_settings()
    return escape(s.APP_NAME), escape(s.LEGAL_COMPANY), escape(s.LEGAL_CONTACT_EMAIL)


@router.get("/privacy", response_class=HTMLResponse)
async def privacy_policy() -> HTMLResponse:
    app, company, contact = _who()
    mail = f'<a href="mailto:{contact}">{contact}</a>'
    return _page(
        "Privacy Policy",
        f"""
<h1>Privacy Policy</h1>
<p class="muted">Last updated: {LAST_UPDATED}</p>

<p>{app} is a customer support tool run by <strong>{company}</strong> ("we", "us").
Businesses ("brands") use it to answer their customers on their website chat, Instagram and
email, with help from an AI assistant. This page explains, in plain words, what we collect,
why, who we share it with, and how to get it deleted.</p>

<div class="box"><strong>The short version</strong>
<ul>
<li>We use your information only to run the brand's customer support. We never sell it and
never use it for advertising.</li>
<li>Only the brand's own team (and we, to keep the service running) can see a brand's
conversations.</li>
<li>When a brand connects a mailbox, {app} opens <strong>only one folder</strong> and sends
<strong>only replies</strong>. Everything else in the mailbox is never opened.</li>
<li>Customer messages are sent to Google's Gemini AI to write suggested and automatic answers.</li>
<li>You can ask for your data to be deleted at any time: {mail}.</li>
</ul></div>

<h2>1. Who this applies to</h2>
<ul>
<li><strong>Customers</strong>: people who chat on a brand's website, message or comment on a
brand's Instagram, or email a brand's support address.</li>
<li><strong>Brands and their team members</strong>: the businesses and staff who sign in to
{app}.</li>
</ul>
<p>Each brand decides how it uses {app} for its own customers. For those conversations the
brand is responsible for its customers' data, and we process it on the brand's behalf.</p>

<h2>2. What we collect</h2>
<h3>From website chat visitors</h3>
<ul>
<li>Messages, files and photos you send, and any name, email or phone number you choose to
give.</li>
<li>The page you chat from, the pages you visited on that site (the last 15), and the site
that sent you there.</li>
<li>Your browser type and an approximate location (city, country, time zone) worked out from
your IP address.</li>
<li>A random visitor ID saved in your browser, so your chat continues if you come back.</li>
<li>Ratings and feedback you give, and which help articles you read.</li>
</ul>
<h3>From Instagram</h3>
<ul>
<li>Your Instagram name, username and profile photo as shared by Instagram.</li>
<li>Direct messages you send the brand, and comments on the brand's posts.</li>
</ul>
<h3>From email</h3>
<ul>
<li>Emails you send to the brand's support address: your name and email address, people you
copy (CC), the subject, the message and allowed attachments.</li>
</ul>
<h3>From brands and team members</h3>
<ul>
<li>Name, username, profile photo and an encrypted (hashed) password.</li>
<li>Settings, help articles, saved answers and the notes and replies your team writes.</li>
<li>Browser notification settings if you turn notifications on.</li>
<li>A record of sign-ins and important changes (who, what, when and the internet address),
kept for 180 days to keep accounts safe.</li>
</ul>

<h2>3. Connected mailboxes (Gmail, Outlook and others)</h2>
<p>A brand can connect its support mailbox so customer emails appear in {app}. A brand
connects either with an app password or by signing in with Google or Microsoft on their
own page. When connected:</p>
<ul>
<li><strong>Only one folder is opened.</strong> {app} reads only the folder or label named
"HelpAssist" (or another single folder the brand picks). It never opens the rest of the
mailbox, so personal emails, one-time passwords (OTPs), bank emails and everything else are
never read.</li>
<li><strong>Only replies are sent.</strong> {app} sends an email only as a reply to a
conversation from that folder: a reply written by the brand's team, or an automatic answer
the brand has turned on. It never sends new emails to other people, newsletters or
marketing.</li>
<li><strong>Nothing is deleted or changed.</strong> {app} never deletes, moves or edits your
emails, and never changes the mailbox's settings or password.</li>
<li><strong>Login details are encrypted.</strong> App passwords and sign-in keys are stored
encrypted. With "Sign in with Microsoft" or Google, we never see the mailbox password.</li>
<li><strong>You can cut access at any time.</strong> Disconnect the mailbox in {app}
(Settings → Email), and/or remove access in your Google or Microsoft account settings, or
delete the app password. Access stops straight away.</li>
</ul>
<p>Note: Google and Microsoft do not offer a "one folder only" permission, so the access key
is technically valid for the whole mailbox. The limits above are how {app} is built and
operated; they are not enforced by Google or Microsoft.</p>

<h2>4. How we use it</h2>
<ul>
<li>To show conversations to the brand's team and send their replies.</li>
<li>To give automatic answers from the brand's own help articles and saved answers.</li>
<li>To create tickets, reminders and reports for the brand (for example, response times and
ratings).</li>
<li>To keep the service secure: spam and abuse limits, and spotting fake senders.</li>
</ul>
<p>We do <strong>not</strong> sell data, use it for advertising, or use it to train AI
models.</p>

<h2>5. AI</h2>
<p>To write automatic and suggested answers, {app} sends the customer's question, recent
messages in that conversation and matching parts of the brand's help content to
<strong>Google Gemini</strong> (Google's AI service). Search over the brand's help content
runs on our own servers. AI answers can be wrong; the brand can turn the bot off and a person
can take over any conversation.</p>

<h2>6. Who we share it with</h2>
<p>Only the services needed to run {app}:</p>
<table>
<tr><th>Service</th><th>What for</th></tr>
<tr><td>Google (Gemini)</td>
<td>Writing AI answers</td></tr>
<tr><td>Meta (Instagram)</td>
<td>Receiving and sending Instagram messages and comment replies</td></tr>
<tr><td>Google, Microsoft or the brand's own email provider</td>
<td>Reading the support folder and sending replies</td></tr>
<tr><td>Cloudinary</td>
<td>Storing photos and files sent in chats</td></tr>
<tr><td>Amazon SES / SocketLabs</td>
<td>Sending notification emails (for example, "the team replied to your chat")</td></tr>
<tr><td>ipapi.co / ipwho.is</td>
<td>Approximate location from a website visitor's IP address</td></tr>
<tr><td>Browser push services (Google, Mozilla, Apple)</td>
<td>Delivering notifications the team turned on</td></tr>
</table>
<p>We may also share information if the law requires it.</p>

<h2>7. How long we keep it</h2>
<p>Conversations and contacts are kept while the brand uses {app}, so the team can see past
conversations. They are deleted when the brand deletes them, closes its project, or when
you ask us (see below). Location lookups are cached for up to 7 days.</p>

<h2>8. Security</h2>
<ul>
<li>All connections use HTTPS.</li>
<li>Mailbox passwords, Instagram keys and sign-in keys are encrypted; team passwords are
hashed.</li>
<li>Each brand's data is kept separate, and team members only see the brands they are added
to.</li>
</ul>
<p>No system is perfectly secure. If something goes wrong that affects your data, we will tell
the affected brands promptly.</p>

<h2>9. Your choices and rights</h2>
<ul>
<li><strong>See or delete your data:</strong> email {mail}, or ask the brand you talked to.
On Instagram you can also message the brand asking for your data to be deleted.</li>
<li><strong>Website chat:</strong> clearing your browser's site data removes the visitor ID.</li>
<li><strong>Brands:</strong> disconnect Instagram or a mailbox at any time in Settings.</li>
</ul>
<p>We reply within 30 days.</p>

<h2>10. Children</h2>
<p>{app} is not meant for children under 13, and we do not knowingly collect their data.</p>

<h2>11. Changes</h2>
<p>If we change this policy, we will update the date at the top of this page.</p>

<h2>12. Contact</h2>
<p>{company}<br>Privacy questions: {mail}</p>
""",
    )


@router.get("/terms", response_class=HTMLResponse)
async def terms_of_service() -> HTMLResponse:
    app, company, contact = _who()
    mail = f'<a href="mailto:{contact}">{contact}</a>'
    return _page(
        "Terms of Service",
        f"""
<h1>Terms of Service</h1>
<p class="muted">Last updated: {LAST_UPDATED}</p>

<p>These terms cover the use of {app}, a customer support tool run by
<strong>{company}</strong>. By using {app}, or by chatting with a brand that uses it, you
agree to them.</p>

<h2>1. For customers</h2>
<ul>
<li>When you chat on a brand's website, message or comment on its Instagram, or email its
support address, your messages may be answered automatically by an AI assistant and read by
the brand's team.</li>
<li>Automatic answers come from the brand's own information and can be wrong. For anything
important (payments, orders, health, legal), ask to talk to a person.</li>
<li>Please don't send passwords, full card numbers or other secrets in chat.</li>
<li>Instagram conversations also follow Meta's terms and policies.</li>
</ul>

<h2>2. For brands and team members</h2>
<ul>
<li>Keep your sign-in details private. You are responsible for what happens under your
account.</li>
<li>Only connect Instagram accounts and mailboxes you own or are allowed to manage.</li>
<li>Use {app} only to answer people who contact you. No spam, cold outreach, bought lists or
anything illegal.</li>
<li>You are responsible for your help content, your replies, and for telling your customers
how you use their data.</li>
<li>Follow the rules of the platforms you connect (Meta, Google, Microsoft).</li>
</ul>

<h2>3. Connected mailboxes</h2>
<p>When you connect a mailbox, you allow {app} to read the one support folder you choose and
to send replies from that mailbox, as described in our
<a href="/privacy">Privacy Policy</a>. You can disconnect at any time.</p>

<h2>4. Availability</h2>
<p>We work to keep {app} running well, but it is provided "as is". It may sometimes be
unavailable, and Instagram, email or AI services it relies on may change or fail.</p>

<h2>5. Limits of responsibility</h2>
<p>To the extent the law allows, {company} is not responsible for indirect losses, or for
mistakes in automatic answers that the brand did not check.</p>

<h2>6. Ending use</h2>
<p>Brands can stop using {app} at any time. We may suspend accounts that break these terms or
put other users at risk.</p>

<h2>7. Changes</h2>
<p>We may update these terms and will change the date at the top when we do.</p>

<h2>8. Contact</h2>
<p>{company}<br>Questions: {mail}</p>
""",
    )


@router.get("/data-deletion", response_class=HTMLResponse)
async def data_deletion_info() -> HTMLResponse:
    app, company, contact = _who()
    mail = f'<a href="mailto:{contact}">{contact}</a>'
    return _page(
        "Delete your data",
        f"""
<h1>Delete your data</h1>
<p class="muted">Last updated: {LAST_UPDATED}</p>
<p>You can ask for your conversations and contact details to be deleted from {app} in any of
these ways:</p>
<ul>
<li><strong>Email us</strong> at {mail} with the name, email or Instagram username you used,
and the brand you talked to.</li>
<li><strong>Instagram:</strong> send the brand a direct message asking for your data to be
deleted.</li>
<li><strong>Ask the brand</strong> you talked to; they can delete your conversation.</li>
</ul>
<p>We reply within 30 days. {company}</p>
""",
    )


def _signed_user(signed: str) -> str | None:
    """Whose data Meta asks us to delete. Only Meta can sign it, with our app's secret."""
    s = get_settings()
    signature, _, payload = signed.partition(".")
    try:
        given = base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4))
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except ValueError:
        return None
    for key in (s.META_APP_SECRET, s.INSTAGRAM_APP_SECRET):
        ours = hmac.new(key.encode(), payload.encode(), hashlib.sha256).digest()
        if key and hmac.compare_digest(ours, given):
            user = data.get("user_id") if isinstance(data, dict) else None
            return str(user) if user else None
    return None


@router.post("/data-deletion")
async def data_deletion_callback(
    request: Request,
    signed_request: str = Form(max_length=4096),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Meta asks us to delete someone's data: their Instagram chats with every project, and the
    connection itself if it was their own account."""
    user_id = _signed_user(signed_request)
    if user_id is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid signature")
    chats = (
        await db.scalars(
            select(Lead.project_id).where(
                Lead.subscriber_id == user_id, Lead.channel == "instagram"
            )
        )
    ).all()
    for project_id in chats:
        media = await delete_conversation(db, project_id, user_id)
        await schedule_media_cleanup(getattr(request.app.state, "arq", None), media)
    project = await db.scalar(select(Project).where(Project.ig_user_id == user_id))
    if project is not None:
        project.ig_token = project.ig_user_id = project.ig_page_id = project.ig_handle = None
        await db.commit()
    code = secrets.token_hex(8)
    await record(db, request, "Meta", "Deleted a person's Instagram data", f"Request {code}")
    base = get_settings().BASE_URL.rstrip("/")
    return {"url": f"{base}/data-deletion", "confirmation_code": code}
