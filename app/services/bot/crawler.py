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


def _blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    # is_global is False for private, loopback, link-local (cloud metadata), reserved, etc.
    mapped = getattr(ip, "ipv4_mapped", None)
    return not (mapped or ip).is_global


def validate_public_url(raw: str) -> str:
    """Validate an http(s) URL and block localhost / private-network SSRF targets."""
    url = raw.strip()
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc or not parts.hostname:
        raise ValueError("Enter a valid http:// or https:// URL.")
    host = parts.hostname.lower()
    if host == "localhost" or host.endswith((".local", ".localhost", ".internal")):
        raise ValueError("Local or internal URLs can't be crawled from the server.")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return url  # a name; checked again after DNS lookup in fetch_url_text
    if _blocked_ip(ip):
        raise ValueError("Private IP addresses can't be crawled.")
    return url


async def _check_resolves_public(url: str) -> None:
    """Reject names that point at internal machines (e.g. "postgres", or DNS to 10.x)."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    port = parts.port or (443 if parts.scheme == "https" else 80)
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, port)
    except OSError as exc:
        raise IngestError(f"Could not reach URL: {exc}") from exc
    for info in infos:
        if _blocked_ip(ipaddress.ip_address(info[4][0])):
            raise IngestError("This URL points to an internal address and can't be crawled.")


MAX_REDIRECTS = 5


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
    body = b""
    content_type = ""
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=False,  # each hop is checked below
            headers={"User-Agent": "InstaFlowBot/1.0 (+https://instaflow)"},
        ) as client:
            for _hop in range(MAX_REDIRECTS + 1):
                try:
                    url = validate_public_url(url)
                except ValueError as exc:
                    raise IngestError(str(exc)) from exc
                await _check_resolves_public(url)
                async with client.stream("GET", url) as resp:
                    if resp.is_redirect and resp.headers.get("location"):
                        url = str(resp.url.join(resp.headers["location"]))
                        continue
                    if resp.status_code >= 400:
                        raise IngestError(f"URL returned HTTP {resp.status_code}.")
                    content_type = resp.headers.get("content-type", "")
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in resp.aiter_bytes():
                        chunks.append(chunk)
                        size += len(chunk)
                        if size >= MAX_FETCH_BYTES:
                            break  # stop downloading huge pages
                    body = b"".join(chunks)
                    break
            else:
                raise IngestError("Too many redirects.")
    except httpx.HTTPError as exc:
        raise IngestError(f"Could not reach URL: {exc}") from exc

    text = extract_url_text(content_type, body)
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
