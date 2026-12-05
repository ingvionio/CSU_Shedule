from datetime import date, datetime, timezone
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import event as sqlalchemy_event

from app.core.config import get_settings
from app.core.db import SessionLocal, engine
from app.models import User
from app.services import moodle_deadlines as service
from app.services.moodle import MoodleAuthError, MoodleClient, MoodleError
from tests.moodle_helpers import login_student

START, END = date(2026, 12, 7), date(2026, 12, 13)


def event(id=1, **fields):
    return {"id": id, "name": "Запасное название", "activityname": "Лабораторная",
            "eventtype": "due", "course": {"fullname": "Информатика"},
            "timesort": int(datetime(2026, 12, 7, 18, 59, tzinfo=timezone.utc).timestamp()),
            "overdue": False, "url": get_settings().moodle_base_url + "/mod/assign/view.php?id=1", **fields}


@pytest.fixture
async def student(bare_client, test_groups, monkeypatch):
    response = await login_student(bare_client, next(iter(test_groups.values())), device="deadlines-device-0001")
    body = response.json()
    monkeypatch.setattr(get_settings(), "moodle_mock", False)
    service._cache.clear()
    yield body["profile"]["id"], {"Authorization": "Bearer " + body["access_token"]}
    service._cache.clear()


async def test_mapping_range_sort_and_identity(student, monkeypatch):
    late = int(datetime(2026, 12, 7, 20, 30, tzinfo=timezone.utc).timestamp())
    fetch = AsyncMock(return_value=[event(2), event(1), event(2), event(3, timesort=late, eventtype="close"),
                                   event(4, activityname="", eventtype="open", normalisedeventtypetext="Открытие",
                                         course=None, url="https://foreign.example/task"),
                                   event(5, eventtype="unknown", url="http://eu.iit.csu.ru/task")])
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    result = await service.fetch_deadlines(student[0], START, END)
    assert result.status == "ok"
    assert [item.id for item in result.items] == [1, 2, 4, 5, 3]
    first, _, other, fallback, last = result.items
    assert (first.title, first.kind, first.kind_text, first.course) == ("Лабораторная", "due", "Срок сдачи", "Информатика")
    assert (first.date, first.time) == (START, "23:59")
    assert first.url == event()["url"]
    assert (last.date, last.time, last.kind_text) == (date(2026, 12, 8), "01:30", "Тест закрывается")
    assert (other.title, other.kind, other.kind_text, other.course, other.url) == ("Запасное название", "other", "Открытие", None, None)
    assert fallback.kind_text == "Событие" and fallback.url is None
    args = fetch.call_args.args
    assert args[0] == "test-sesskey"
    assert datetime.fromtimestamp(args[1], timezone.utc).isoformat() == "2026-12-06T19:00:00+00:00"
    assert datetime.fromtimestamp(args[2], timezone.utc).isoformat() == "2026-12-13T18:59:59+00:00"


@pytest.mark.parametrize("pages", [2, 4, 6])
async def test_client_pagination(monkeypatch, pages):
    responses = [{"events": [event(page * 50 + i) for i in range(50)]} for page in range(pages - 1)]
    responses.append({"events": [event(999)]})
    ajax = AsyncMock(side_effect=responses)
    monkeypatch.setattr(MoodleClient, "call_ajax", ajax)
    async with MoodleClient() as client:
        result = await client.get_action_events("key", 100, 200)
    assert ajax.await_count == min(pages, 4)
    assert len(result) == (50 * (pages - 1) + 1 if pages <= 4 else 200)
    assert ajax.call_args_list[0].args == ("key", "core_calendar_get_action_events_by_timesort",
                                         {"timesortfrom": 100, "timesortto": 200, "limitnum": 50})
    assert ajax.call_args_list[1].args[2]["aftereventid"] == 49


@pytest.mark.parametrize("payload", [{"events": None}, {"events": [None]}, {"events": [{"id": "bad"}]}])
async def test_client_rejects_malformed_pages(monkeypatch, payload):
    monkeypatch.setattr(MoodleClient, "call_ajax", AsyncMock(return_value=payload))
    async with MoodleClient() as client:
        with pytest.raises(MoodleError):
            await client.get_action_events("key", 100, 200)


async def test_api_network_holds_no_database_connection(student, bare_client, monkeypatch):
    connections = set()

    def checkout(connection, *_):
        connections.add(id(connection))

    def checkin(connection, *_):
        connections.discard(id(connection))

    async def fetch(*_):
        assert not connections
        return [event()]

    sqlalchemy_event.listen(engine.sync_engine, "checkout", checkout)
    sqlalchemy_event.listen(engine.sync_engine, "checkin", checkin)
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    try:
        response = await bare_client.get("/api/v1/me/deadlines?start=2026-12-07&end=2026-12-13", headers=student[1])
        assert response.status_code == 200 and response.json()["status"] == "ok"
    finally:
        sqlalchemy_event.remove(engine.sync_engine, "checkout", checkout)
        sqlalchemy_event.remove(engine.sync_engine, "checkin", checkin)


async def test_inactive_session_bypasses_cache_and_network(student, monkeypatch):
    fetch = AsyncMock(return_value=[event()])
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    assert (await service.fetch_deadlines(student[0], START, END)).status == "ok"
    async with SessionLocal() as db:
        user = await db.get(User, student[0])
        user.moodle_auth_error = True
        await db.commit()
    result = await service.fetch_deadlines(student[0], START, END)
    assert result.status == "session_expired" and not result.items
    assert fetch.await_count == 1


@pytest.mark.parametrize("error,status", [(MoodleAuthError(), "session_expired"), (MoodleError("личный текст"), "unavailable"),
                                        (httpx.ReadTimeout("личный текст"), "unavailable")])
async def test_errors_not_cached_or_logged_and_session_not_revoked(student, monkeypatch, caplog, error, status):
    fetch = AsyncMock(side_effect=error)
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    for _ in range(2):
        result = await service.fetch_deadlines(student[0], START, END)
        assert result.status == status and not result.items
    assert fetch.await_count == 2
    assert "личный текст" not in caplog.text
    async with SessionLocal() as db:
        user = await db.get(User, student[0])
        assert user.moodle_session_id and not user.moodle_auth_error
        assert user.moodle_encrypted_cookies and user.moodle_encrypted_sesskey


@pytest.mark.parametrize("response", [None, {}, [None], [event(timesort="wrong")]])
async def test_unexpected_response(student, monkeypatch, response):
    monkeypatch.setattr(MoodleClient, "get_action_events", AsyncMock(return_value=response))
    result = await service.fetch_deadlines(student[0], START, END)
    assert result.status == "unavailable" and not result.items


async def test_unexpected_ajax_shape_is_unavailable(student, monkeypatch):
    client = MoodleClient()
    monkeypatch.setattr(client.session, "post", AsyncMock(return_value=httpx.Response(
        200, json=[None], request=httpx.Request("POST", client.base_url),
    )))
    monkeypatch.setattr(service, "MoodleClient", lambda: client)
    result = await service.fetch_deadlines(student[0], START, END)
    assert result.status == "unavailable" and not result.items


async def test_success_cache_ttl_and_range_key(student, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(service, "monotonic", lambda: clock[0])
    fetch = AsyncMock(return_value=[event()])
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    await service.fetch_deadlines(student[0], START, END)
    clock[0] += 299
    await service.fetch_deadlines(student[0], START, END)
    assert fetch.await_count == 1
    clock[0] += 2
    await service.fetch_deadlines(student[0], START, END)
    await service.fetch_deadlines(student[0], START, date(2026, 12, 14))
    assert fetch.await_count == 3


async def test_mock_and_api(student, bare_client, monkeypatch):
    monkeypatch.setattr(get_settings(), "moodle_mock", True)
    fetch = AsyncMock(side_effect=AssertionError("Сеть запрещена"))
    monkeypatch.setattr(MoodleClient, "get_action_events", fetch)
    response = await bare_client.get("/api/v1/me/deadlines?start=2026-12-07&end=2026-12-07", headers=student[1])
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok" and len(body["items"]) == 3
    assert all(item["date"] == "2026-12-07" for item in body["items"])
    assert {item["kind"] for item in body["items"]} >= {"due", "close"}
    assert sum(item["overdue"] for item in body["items"]) == 1
    fetch.assert_not_awaited()
    assert (await bare_client.get("/api/v1/me/deadlines?start=2026-12-07&end=2026-12-07")).status_code == 401
    for query in ["start=2026-12-08&end=2026-12-07", "start=2026-12-01&end=2027-01-12", "start=wrong&end=2026-12-07"]:
        assert (await bare_client.get("/api/v1/me/deadlines?" + query, headers=student[1])).status_code == 422
    assert (await bare_client.get("/api/v1/me/deadlines?start=2026-12-01&end=2027-01-11", headers=student[1])).status_code == 200
