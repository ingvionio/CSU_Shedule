"""Локальный стенд календаря на тестовой SQLite, без обращения к Moodle."""
from contextlib import asynccontextmanager
from datetime import date, datetime, time, timedelta, timezone
from os import environ
from pathlib import Path
from unittest.mock import AsyncMock

import uvicorn
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from tests.conftest import TEST_DB, app, engine, Base, SessionLocal
from tests.test_exam_parser import HEADER, book_bytes
from tests.test_session_grid_parser import grid_bytes
from app.models import Group, Semester, User
from app.models.exam import ExamEvent
from app.services import moodle, moodle_sessions

FIXTURES = TEST_DB.parent
DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_):
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with SessionLocal() as db:
        semester = Semester(title="Тестовый семестр", start_date=date(2026, 9, 1),
                            end_date=date(2027, 1, 31), total_weeks=22, is_active=True)
        groups = [Group(name="ИТ1-ПИб-11", course=1, direction="ПИ"),
                  Group(name="ИТ2-ПИб-21", course=2, direction="ПИ"),
                  Group(name="ИТ2-БИб-21", course=2, direction="БИ"),
                  Group(name="ИТ3-ПИб-31", course=3, direction="ПИ")]
        now = datetime.now(timezone.utc)
        student = User(full_name="Тестовый Студент", group=groups[0], moodle_username="fixture",
                       moodle_session_id="local-session", session_last_active_at=now,
                       moodle_session_expires_at=now + timedelta(days=1),
                       moodle_encrypted_cookies="fixture", moodle_encrypted_sesskey="fixture")
        db.add_all([semester, *groups, student])
        await db.flush()
        for day, kind, event_type, start, subject, targets in [
            (date(2026, 11, 9), "session", "consultation", time(9), "Консультация по алгоритмам", groups[:2]),
            (date(2026, 11, 9), "session", "exam", time(11), "Дискретная математика", [groups[0], groups[2]]),
            (date(2026, 11, 9), "session", "credit", None, "Проектная практика", groups[1:3]),
            (date(2026, 11, 24), "session", "exam", time(10), "Базы данных", groups[3:]),
            (date(2026, 12, 4), "retake", None, time(13), "Теория вероятностей", groups[:1]),
        ]:
            db.add(ExamEvent(semester_id=semester.id, kind=kind, event_type=event_type, date=day,
                             start_time=start, subject=subject, groups=targets, source="manual",
                             teacher="Тестовый преподаватель", room="Онлайн" if start == time(9) else "331"))
        await db.commit()
    grid_bytes(FIXTURES, groups=("ПИ-301",), blocks=[
        (13, "17 НОЯБРЯ", {2: ("ИМПОРТИРОВАННЫЙ ЭКЗАМЕН", "(ЭКЗАМЕН)", "13:40, АУД. 120")}),
    ], header=False)
    (FIXTURES / "retake.xlsx").write_bytes(book_bytes(FIXTURES, [
        HEADER, ["18.11.26", "13:40", "ПИ-101", "Импортированная пересдача"],
    ]))
    yield
    await engine.dispose()


@app.get("/__fixture/workbooks/{kind}")
async def workbook(kind: str):
    return FileResponse(FIXTURES / ("session.xlsx" if kind == "session" else "retake.xlsx"))


async def fixture_moodle_login(db, username, password):
    if (username, password) != ("fixture", "fixture"):
        raise moodle.MoodleAuthError("Используйте тестовую учётную запись fixture")
    return await db.scalar(select(User).where(User.moodle_username == username))


async def fixture_student(db, moodle_data, device_key, ip):
    return moodle_data, False


if __name__ == "__main__":
    app.router.lifespan_context = lifespan
    moodle_sessions.run_worker = AsyncMock()
    moodle.authenticate_and_detect_student = fixture_moodle_login
    moodle.save_or_update_student = fixture_student
    app.mount("/", StaticFiles(directory=environ.get("SESSION_TEST_DIST", DIST), html=True))
    uvicorn.run(app, host="127.0.0.1", port=int(environ.get("SESSION_TEST_PORT", "4183")))
