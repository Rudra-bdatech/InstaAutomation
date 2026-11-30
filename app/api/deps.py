"""FastAPI dependencies for authentication and database access."""

from fastapi import Cookie, HTTPException, status

from app.core.security import verify_session_token

SESSION_COOKIE_NAME = "instaflow_session"


async def get_current_admin(
    instaflow_session: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> dict[str, str]:
    """Require a valid signed admin session cookie."""
    if not instaflow_session:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    payload = verify_session_token(instaflow_session)
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session",
        )
    return payload
