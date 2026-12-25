"""Server commands. Forgot the main admin password? In Coolify's terminal (api container) run:

    python -m app.cli reset-admin-password

Lost the phone and the backup codes of the main admin? Turn the phone code off with:

    python -m app.cli reset-admin-two-factor
"""

import asyncio
import getpass
import sys

from sqlalchemy import delete, select

from app.core.database import AsyncSessionLocal
from app.core.security import hash_password
from app.models.setting import AppSetting
from app.services.two_factor import ADMIN_KEY

ADMIN_HASH_KEY = "admin_password_hash"


async def _save(password: str) -> None:
    async with AsyncSessionLocal() as db:
        row = await db.scalar(select(AppSetting).where(AppSetting.key == ADMIN_HASH_KEY))
        if row is None:
            db.add(AppSetting(key=ADMIN_HASH_KEY, value=hash_password(password)))
        else:
            row.value = hash_password(password)
        await db.commit()


async def _two_factor_off() -> None:
    async with AsyncSessionLocal() as db:
        await db.execute(delete(AppSetting).where(AppSetting.key == ADMIN_KEY))
        await db.commit()


def main() -> None:
    if sys.argv[1:] == ["reset-admin-two-factor"]:
        asyncio.run(_two_factor_off())
        print("Done. Sign in with just the password, then set the phone code up again.")
        return
    if sys.argv[1:] != ["reset-admin-password"]:
        print("Usage: python -m app.cli reset-admin-password | reset-admin-two-factor")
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
