"""Server commands. Forgot the main admin password? In Coolify's terminal (api container) run:

    python -m app.cli reset-admin-password
"""

import asyncio
import getpass
import sys

from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.core.security import hash_password
from app.models.setting import AppSetting

ADMIN_HASH_KEY = "admin_password_hash"


async def _save(password: str) -> None:
    async with AsyncSessionLocal() as db:
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
        if row is None:
            db.add(AppSetting(key=ADMIN_HASH_KEY, value=hash_password(password)))
        else:
            row.value = hash_password(password)
        await db.commit()


def main() -> None:
    if sys.argv[1:] != ["reset-admin-password"]:
        print("Usage: python -m app.cli reset-admin-password")
        sys.exit(2)
    password = getpass.getpass("New admin password (8+ characters): ")
    if len(password) < 8:
        print("Too short, nothing changed.")
        sys.exit(1)
    if getpass.getpass("Type it again: ") != password:
        print("The two didn't match, nothing changed.")
        sys.exit(1)
    asyncio.run(_save(password))
    print("Done. Sign in with the new password.")


if __name__ == "__main__":
    main()
