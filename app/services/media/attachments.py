"""Chat attachments: the upload rules shared by the team's Inbox and the visitor's widget."""

import re
import uuid
from typing import Any

from app.services.media.cloudinary_svc import upload_bytes_to_cloudinary

# Documents someone can send in a chat. Anything else (programs, scripts) is refused.
DOCUMENT_TYPES = {"pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "txt", "zip"}


class AttachmentError(ValueError):
    """A file that can't be sent; the message is shown to the person."""


def _safe_stem(name: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", name.rsplit(".", 1)[0]).strip("-")
    return (stem or "file")[:60]


async def store_attachment(
    content: bytes,
    filename: str | None,
    content_type: str | None,
    *,
    folder: str,
    max_bytes: int,
    allow_video: bool,
) -> dict[str, Any]:
    """Check and upload a chat file to Cloudinary. Raises AttachmentError if not allowed.

    Images (and video, when allowed) use Cloudinary's media types. Documents go up as "raw"
    files with their own name and extension: free accounts block viewing PDFs uploaded as
    images.
    """
    if len(content) > max_bytes:
        raise AttachmentError(f"File is bigger than {max_bytes // (1024 * 1024)} MB.")
    name = (filename or "file").replace("\\", "/").rsplit("/", 1)[-1][:200]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    kind = content_type or ""
    public_id: str | None = None
    if kind.startswith("image/"):
        res_type, media_type = "image", "image"
    elif allow_video and kind.startswith(("video/", "audio/")):
        res_type, media_type = "video", "video"
    elif ext in DOCUMENT_TYPES:
        res_type, media_type = "raw", "file"
        public_id = f"{_safe_stem(name)}-{uuid.uuid4().hex[:8]}.{ext}"
    else:
        allowed = "an image, video, " if allow_video else "a photo, "
        raise AttachmentError(
            f"This file type can't be sent. Use {allowed}PDF, Word, Excel, PowerPoint, CSV, "
            "TXT or ZIP file."
        )
    url = await upload_bytes_to_cloudinary(
        content, folder=folder, resource_type=res_type, public_id=public_id
    )
    return {"url": url, "media_type": media_type, "name": name, "size": len(content)}
