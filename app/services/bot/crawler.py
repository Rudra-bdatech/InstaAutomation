"""Lightweight URL & knowledge-file crawler (zero extra RAM, no headless browser)."""

import asyncio
import hashlib
import ipaddress
import logging
import re
import time
from html.parser import HTMLParser
from urllib.parse import urlsplit

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeDoc, KnowledgeItem
from app.models.project import Project
from app.services.bot.embedder import get_embedder, to_bytes
from app.services.bot.ingest import (
    MAX_CHUNKS_PER_DOC,
    MAX_ITEMS_PER_PROJECT,
    IngestError,
    chunk_text,
)

logger = logging.getLogger(__name__)

MAX_FETCH_BYTES = 2 * 1024 * 1024  # 2 MB per page/file
MIN_TEXT_CHARS = 60
_SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "footer", "header", "aside"}
_BLOCK_TAGS = {
    "p", "div", "section", "article", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "br"
}


class _TextExtractor(HTMLParser):
    """Extract readable body text while skipping scripts, styles, navs, and footers."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0 and t in _BLOCK_TAGS:
            self._parts.append("\n\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and t in _BLOCK_TAGS:
            self._parts.append("\n\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            text = re.sub(r"\s+", " ", data)
            if text.strip():
                self._parts.append(text)

    def text(self) -> str:
        joined = "".join(self._parts)
        return re.sub(r"\n{3,}", "\n\n", joined).strip()


def validate_public_url(raw: str) -> str:
    """Validate an http(s) URL and block localhost / private-network SSRF targets."""
    url = raw.strip()
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc or not parts.hostname:
        raise ValueError("Enter a valid http:// or https:// URL.")
    host = parts.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
        raise ValueError("Local or internal URLs can't be crawled from the server.")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise ValueError("Private IP addresses can't be crawled.")
    except ValueError as exc:
        if "can't be crawled" in str(exc):
            raise
    return url


def extract_url_text(content_type: str, raw: bytes) -> str:
    """Turn fetched HTTP bytes (plain text, markdown, or HTML) into clean text."""
    decoded = raw[:MAX_FETCH_BYTES].decode("utf-8", errors="replace")
    ct = content_type.lower()
    if "html" in ct or decoded.lstrip().lower().startswith(("<!doctype", "<html")):
        parser = _TextExtractor()
        parser.feed(decoded)
        parser.close()
        return parser.text()
    return decoded.strip()


async def fetch_url_text(url: str) -> str:
    """Fetch `url` and return clean readable text, or raise IngestError."""
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=True,
            headers={"User-Agent": "InstaFlowBot/1.0 (+https://instaflow)"},
        ) as client:
            resp = await client.get(url)
    except httpx.HTTPError as exc:
        raise IngestError(f"Could not reach URL: {exc}") from exc

    if resp.status_code >= 400:
        raise IngestError(f"URL returned HTTP {resp.status_code}.")

    text = extract_url_text(resp.headers.get("content-type", ""), resp.content)
    if len(text.strip()) < MIN_TEXT_CHARS:
        raise IngestError(
            "Couldn't read text from this page (may require login or client-side JS) "
            "— upload a file or paste Q&As instead."
        )
    return text


async def sync_url_doc(db: AsyncSession, doc_id: int) -> bool:
    """Fetch, diff-check, chunk, and embed a URL KnowledgeDoc. Returns True if updated."""
    doc = await db.scalar(select(KnowledgeDoc).where(KnowledgeDoc.id == doc_id))
    if doc is None or not doc.source_url:
        return False
    project = await db.scalar(select(Project).where(Project.id == doc.project_id))
    if project is None:
        return False

    now_ms = int(time.time() * 1000)
    try:
        validate_public_url(doc.source_url)
        text = await fetch_url_text(doc.source_url)
        new_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if doc.status == "ready" and doc.content_hash == new_hash:
            doc.last_synced_at_ms = now_ms
            doc.error = None
            await db.commit()
            return False

        chunks = chunk_text(text)
        if not chunks:
            raise IngestError("No readable text sections found at this URL.")
        if len(chunks) > MAX_CHUNKS_PER_DOC:
            raise IngestError(
                f"Page is too long ({len(chunks)} sections; limit is {MAX_CHUNKS_PER_DOC})."
            )
        existing_other = int(
            await db.scalar(
                select(func.count())
                .select_from(KnowledgeItem)
                .where(
                    KnowledgeItem.project_id == project.id,
                    (KnowledgeItem.doc_id.is_(None)) | (KnowledgeItem.doc_id != doc.id),
                )
            )
            or 0
        )
        if existing_other + len(chunks) > MAX_ITEMS_PER_PROJECT:
            raise IngestError(
                f"This project would exceed {MAX_ITEMS_PER_PROJECT} knowledge entries."
            )
        vectors = await asyncio.to_thread(get_embedder().embed, chunks, "passage")
    except (IngestError, ValueError) as exc:
        doc.status = "failed"
        doc.error = str(exc)
        doc.last_synced_at_ms = now_ms
        await db.commit()
        return False

    await db.execute(delete(KnowledgeItem).where(KnowledgeItem.doc_id == doc.id))
    for chunk, vector in zip(chunks, vectors, strict=True):
        db.add(
            KnowledgeItem(
                project_id=project.id,
                kind="chunk",
                doc_id=doc.id,
                text=chunk,
                embedding=to_bytes(vector[None, :]),
                updated_at_ms=now_ms,
            )
        )
    doc.status = "ready"
    doc.chunk_count = len(chunks)
    doc.content_hash = new_hash
    doc.last_synced_at_ms = now_ms
    doc.error = None
    project.knowledge_version += 1
    await db.commit()
    logger.info("synced %s (%d chunks) for project %d", doc.source_url, len(chunks), project.id)
    return True
