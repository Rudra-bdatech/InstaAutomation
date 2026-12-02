"""Relay a Redis Pub/Sub channel to a WebSocket until the client disconnects."""

import asyncio
import contextlib
import json
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import WebSocket

from app.core.redis import get_redis


async def relay_channel(
    websocket: WebSocket,
    channel: str,
    forward: Callable[[dict[str, Any]], Awaitable[None]],
) -> None:
    pubsub = get_redis().pubsub()
    await pubsub.subscribe(channel)

    async def pump() -> None:
        while True:
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
            if message and message.get("data"):
                await forward(json.loads(message["data"]))
            await asyncio.sleep(0.05)

    async def wait_for_disconnect() -> None:
        # Clients never send anything; receive() returns when they go away.
        while (await websocket.receive())["type"] != "websocket.disconnect":
            pass

    tasks = [asyncio.create_task(pump()), asyncio.create_task(wait_for_disconnect())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        with contextlib.suppress(Exception):
            await pubsub.unsubscribe(channel)
            await pubsub.aclose()  # type: ignore[no-untyped-call]
