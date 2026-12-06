"""Группа, закреплённая вручную (`app.cli set-group`), не перезаписывается входом через Moodle."""

from datetime import datetime, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.models import Base, Group, User
from app.services.moodle import MoodleSessionData, save_or_update_student
from app.services.students import StudentError, set_manual_group


@pytest.fixture
async def db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
    await engine.dispose()


async def _setup(db):
    old = Group(name="ПрИ 202", course=2, direction="ПрИ")
    new = Group(name="ПрИ 203", course=2, direction="ПрИ")
    user = User(full_name="Студент Переведённый", moodle_id="777", moodle_username="student", group=old)
    db.add_all([old, new, user])
    await db.commit()
    return old, new, user


def _login(group):
    return MoodleSessionData(
        moodle_id="777", moodle_username="student", full_name="Студент Переведённый",
        group=group, cookies={"MoodleSession": "cookie"}, sesskey="key",
        expires_at=datetime.now(timezone.utc), timeout_seconds=7200,
    )


async def test_закреплённая_группа_не_меняется_при_входе(db):
    old, new, user = await _setup(db)

    await set_manual_group(db, user.id, "ПрИ 203")
    stored, changed = await save_or_update_student(db, _login(old), None, None)

    assert stored.id == user.id
    assert stored.group_id == new.id
    assert stored.group_locked is True
    assert changed is False


async def test_без_закрепления_группа_берётся_из_moodle(db):
    old, new, user = await _setup(db)
    user.group_id = new.id
    await db.commit()

    stored, changed = await save_or_update_student(db, _login(old), None, None)

    assert stored.group_id == old.id
    assert changed is True


async def test_снятие_закрепления_возвращает_группу_из_moodle(db):
    old, new, user = await _setup(db)
    await set_manual_group(db, user.id, "ПрИ 203")

    await set_manual_group(db, user.id, None)
    stored, _ = await save_or_update_student(db, _login(old), None, None)

    assert stored.group_locked is False
    assert stored.group_id == old.id


async def test_неизвестная_группа_или_студент(db):
    _, _, user = await _setup(db)

    with pytest.raises(StudentError, match="группы"):
        await set_manual_group(db, user.id, "ПрИ 999")
    with pytest.raises(StudentError, match="студента"):
        await set_manual_group(db, 12345, "ПрИ 203")
    await db.refresh(user)
    assert user.group_locked is False


async def test_закрепление_по_любому_написанию_группы(db):
    _, new, user = await _setup(db)

    # «ПрИ 203» в базе и официальное «ИТ2-ПрИб-23» — одна группа.
    stored = await set_manual_group(db, user.id, "ИТ2-ПрИб-23")

    assert stored.group_id == new.id
    assert stored.group_locked is True
