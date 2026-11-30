"""Meta-required legal and data-deletion endpoints (`/privacy`, `/terms`, `/data-deletion`)."""

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

from app.core.config import get_settings

router = APIRouter(tags=["legal"])


@router.get("/privacy", response_class=HTMLResponse)
async def privacy_policy() -> HTMLResponse:
    """Privacy policy page required by Meta App Dashboard."""
    settings = get_settings()
    return HTMLResponse(
        f"""<!doctype html>
<html><head><title>Privacy Policy — {settings.APP_NAME}</title></head>
<body style="font-family:sans-serif;max-width:720px;margin:40px auto;line-height:1.6;">
<h1>Privacy Policy</h1>
<p>{settings.APP_NAME} is a self-hosted Instagram messaging console operated by its owner.</p>
<p>Messages, comments, and public profile fields received from Instagram are stored solely in
the owner's private database to deliver automated replies and manage direct message
conversations. No data is sold or shared with third parties.</p>
</body></html>"""
    )


@router.get("/terms", response_class=HTMLResponse)
async def terms_of_service() -> HTMLResponse:
    """Terms of service page required by Meta App Dashboard."""
    settings = get_settings()
    return HTMLResponse(
        f"""<!doctype html>
<html><head><title>Terms of Service — {settings.APP_NAME}</title></head>
<body style="font-family:sans-serif;max-width:720px;margin:40px auto;line-height:1.6;">
<h1>Terms of Service</h1>
<p>By messaging or commenting on our Instagram account, you consent to receiving automated
replies via {settings.APP_NAME} in accordance with Meta Platform Policies.</p>
</body></html>"""
    )


@router.get("/data-deletion", response_class=HTMLResponse)
async def data_deletion_info() -> HTMLResponse:
    """Data deletion instructions page required by Meta App Dashboard."""
    settings = get_settings()
    return HTMLResponse(
        f"""<!doctype html>
<html><head><title>Data Deletion — {settings.APP_NAME}</title></head>
<body style="font-family:sans-serif;max-width:720px;margin:40px auto;line-height:1.6;">
<h1>Data Deletion Instructions</h1>
<p>To request deletion of your Instagram conversation data from {settings.APP_NAME}, send a direct
message saying <strong>DELETE MY DATA</strong> or contact the account administrator.</p>
</body></html>"""
    )


@router.post("/data-deletion")
async def data_deletion_callback() -> dict[str, str]:
    """Meta automated data deletion callback."""
    settings = get_settings()
    base = settings.BASE_URL.rstrip("/")
    return {"url": f"{base}/data-deletion", "confirmation_code": "instaflow-deleted"}
