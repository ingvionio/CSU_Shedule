"""Личные дедлайны Moodle без сохранения событий в базе."""

from datetime import date, datetime, time, timedelta, timezone
import json
import logging
from time import monotonic
from urllib.parse import urlparse

import httpx

from app.core.config import get_settings
from app.core.crypto import decrypt_secret
from app.core.db import SessionLocal
from app.core.local_time import LOCAL_TZ
from app.models import User
from app.schemas.deadlines import Deadline, DeadlineList
from app.services.moodle import MoodleAuthError, MoodleClient, MoodleError
from app.services.moodle_sessions import session_active

logger = logging.getLogger(__name__)
CACHE_SECONDS = 300
_cache: dict[tuple[int, date, date], tuple[float, DeadlineList]] = {}


def _safe_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = urlparse(value)
        host = urlparse(get_settings().moodle_base_url).hostname
        if parsed.scheme == "https" and parsed.hostname == host and not parsed.username and not parsed.password:
            return value
    except ValueError:
        pass
    return None


def _parse_event(event: dict) -> tuple[float, Deadline]:
    timestamp = event["timesort"]
    if type(timestamp) not in (int, float):
        raise ValueError("Некорректное время события")
    moment = datetime.fromtimestamp(timestamp, timezone.utc).astimezone(LOCAL_TZ)
    kind = event.get("eventtype")
    kind = kind if kind in ("due", "close") else "other"
    text = {"due": "Срок сдачи", "close": "Тест закрывается"}.get(kind)
    course = event.get("course")
    return timestamp, Deadline(
        id=event["id"], title=event.get("activityname") or event["name"], kind=kind,
        kind_text=text or event.get("normalisedeventtypetext") or "Событие",
        course=course.get("fullname") if isinstance(course, dict) else None,
        date=moment.date(), time=moment.strftime("%H:%M"), overdue=bool(event.get("overdue")),
        url=_safe_url(event.get("url")),
    )


def _mock_deadlines(start: date, end: date) -> DeadlineList:
    dates = [start, start + timedelta(days=(end - start).days // 2), end]
    return DeadlineList(status="ok", items=[
        Deadline(id=index + 1, title=title, kind=kind, kind_text=text, course="Учебный курс (пример)",
                 date=day, time=hour, overdue=index == 2, url=None)
        for index, (day, hour, title, kind, text) in enumerate(zip(
            dates, ["12:00", "18:00", "23:59"], ["Лабораторная работа", "Итоговый тест", "Практическое задание"],
            ["due", "close", "due"], ["Срок сдачи", "Тест закрывается", "Срок сдачи"],
        ))
    ])


async def fetch_deadlines(user_id: int, start: date, end: date) -> DeadlineList:
    async with SessionLocal() as db:
        user = await db.get(User, user_id)
        if user is None or not session_active(user, datetime.now(timezone.utc)):
            return DeadlineList(status="session_expired")
        encrypted_cookies = user.moodle_encrypted_cookies
        encrypted_sesskey = user.moodle_encrypted_sesskey

    key = (user_id, start, end)
    now = monotonic()
    for expired in [cache_key for cache_key, (until, _) in _cache.items() if until <= now]:
        del _cache[expired]
    if key in _cache:
        return _cache[key][1].model_copy(deep=True)

    try:
        if get_settings().moodle_mock:
            result = _mock_deadlines(start, end)
        else:
            cookies = json.loads(decrypt_secret(encrypted_cookies, f"user:{user_id}:cookies"))
            sesskey = decrypt_secret(encrypted_sesskey, f"user:{user_id}:sesskey")
            if not isinstance(cookies, dict) or not cookies or not all(isinstance(k, str) and isinstance(v, str) for k, v in cookies.items()):
                raise ValueError("Некорректные cookies")
            time_from = int(datetime.combine(start, time.min, LOCAL_TZ).timestamp())
            time_to = int(datetime.combine(end, time(23, 59, 59), LOCAL_TZ).timestamp())
            async with MoodleClient() as client:
                client.session.cookies.update(cookies)
                events = await client.get_action_events(sesskey, time_from, time_to)
            if not isinstance(events, list) or any(not isinstance(event, dict) for event in events):
                raise ValueError("Некорректные события")
            unique: dict[int, tuple[float, Deadline]] = {}
            for event in events:
                timestamp, item = _parse_event(event)
                if start <= item.date <= end:
                    unique[item.id] = (timestamp, item)
            result = DeadlineList(status="ok", items=[item for _, item in sorted(unique.values(), key=lambda row: (row[0], row[1].id))])
    except MoodleAuthError:
        logger.warning("Сессия Moodle недоступна для дедлайнов пользователя %s", user_id)
        return DeadlineList(status="session_expired")
    except (MoodleError, httpx.HTTPError, TimeoutError, ValueError, TypeError, KeyError, OverflowError, OSError):
        logger.warning("Ошибка загрузки дедлайнов Moodle пользователя %s", user_id)
        return DeadlineList(status="unavailable")

    _cache[key] = (monotonic() + CACHE_SECONDS, result.model_copy(deep=True))
    return result
