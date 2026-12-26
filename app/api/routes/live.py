"""The live connection every signed-in tab keeps open (see app/core/live.py)."""

import asyncio
import contextlib
import json
from typing import Any

from fastapi import APIRouter, HTTPException, WebSocket

from app.api.deps import SESSION_COOKIE_NAME, get_current_user
from app.core.database import AsyncSessionLocal
from app.core.guards import same_site
from app.core.live import LIVE_CHANNEL
from app.core.realtime import relay_channel

router = APIRouter(tags=["live"])


async def _signed_in(session: str) -> str | None:
    """The username behind this session, with the same checks as every request."""
    async with AsyncSessionLocal() as db:
        try:
            return str((await get_current_user(instaflow_session=session, db=db))["sub"])
        except HTTPException:
            return None


@router.websocket("/ws/live")
async def live_websocket(websocket: WebSocket) -> None:
    if not same_site(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)  # another website trying to use this browser's sign-in
        return
    session = websocket.cookies.get(SESSION_COOKIE_NAME)
    username = await _signed_in(session) if session else None
    if not session or username is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()

    async def end_if_signed_out() -> bool:
        if await _signed_in(session) is not None:
            return False
        with contextlib.suppress(Exception):
            await websocket.close(code=4401)
        return True

    async def forward(item: dict[str, Any]) -> None:
        to = item.get("to")
        if to is not None and username not in to:
            return
        # Who else it was for stays on the server.
        await websocket.send_text(json.dumps({"type": item.get("type")}))
        if item.get("type") == "account":
            await end_if_signed_out()

    async def recheck() -> None:
        while not await end_if_signed_out():
            await asyncio.sleep(60)

    check = asyncio.create_task(recheck())
    try:
        await relay_channel(websocket, LIVE_CHANNEL, forward)
    finally:
        check.cancel()
