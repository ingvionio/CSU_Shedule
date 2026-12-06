from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User
from app.services.groups import find_group


class StudentError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


async def get_student(db: AsyncSession, user_id: int) -> User:
    user = await db.get(User, user_id)
    if user is None:
        raise StudentError("профиль не найден, войдите через Moodle", 401)
    return user


async def set_manual_group(db: AsyncSession, user_id: int, group_name: str | None) -> User:
    """Закрепляет за студентом группу вручную или снимает закрепление (`group_name=None`).

    Закреплённую группу вход через Moodle не меняет. После снятия группа
    вернётся к той, что в Moodle, при следующем входе студента.
    """
    from app.services.messages import attach_recent_messages

    user = await db.get(User, user_id)
    if user is None:
        raise StudentError(f"нет студента с id {user_id}", 404)
    if group_name is None:
        user.group_locked = False
        await db.commit()
        return user
    # Любое из двух написаний: «ИТ1-ПИм-11» и «МПИ-11» — одна группа.
    group = await find_group(db, group_name)
    if group is None:
        raise StudentError(f"нет группы «{group_name}»", 404)
    changed = user.group_id != group.id
    user.group_id = group.id
    user.group_locked = True
    await db.flush()
    if changed:
        await db.refresh(user, ["group"])
        await attach_recent_messages(db, user, datetime.now(timezone.utc))
    await db.commit()
    return user
