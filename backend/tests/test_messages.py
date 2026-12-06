"""Рассылка: адресация, инбокс, прочтение и «Ознакомлен», напоминания, досылка."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import delete, event, select, update

from app.core.db import SessionLocal, engine
from app.models import Group, Message, MessageRecipient, PushDelivery, PushSubscription
from app.core.config import get_settings

from tests.moodle_helpers import login_student

API = "/api/v1"


@pytest.fixture(autouse=True)
async def _clean_messages(db_schema):
    yield
    async with SessionLocal() as session:
        await session.execute(delete(PushDelivery))
        await session.execute(delete(PushSubscription))
        await session.execute(delete(MessageRecipient))
        await session.execute(delete(Message))
        await session.commit()


@pytest.fixture
async def pushed(monkeypatch, students):
    """По одному устройству у студента; проверяем реальные строки очереди."""
    monkeypatch.setattr(get_settings(), "vapid_public_key", "public")
    monkeypatch.setattr(get_settings(), "vapid_private_key", "private")
    async with SessionLocal() as session:
        session.add_all(PushSubscription(user_id=user_id, endpoint=f"https://push.example.com/{user_id}", p256dh="key", auth="auth")
                        for user_id, _ in students.values())
        await session.commit()


async def deliveries(message_id, kind="message"):
    async with SessionLocal() as session:
        return list((await session.scalars(select(PushDelivery).where(PushDelivery.message_id == message_id, PushDelivery.kind == kind))).all())


async def student(client, group_id, name, device):
    response = await login_student(client, group_id, name, device)
    assert response.status_code == 200, response.text
    body = response.json()
    return body["profile"]["id"], {"Authorization": f"Bearer {body['access_token']}"}


@pytest.fixture
async def students(bare_client, test_groups):
    """Аня и Борис в ПИ 1 курса, Вера в ПИ 2 курса, Глеб в БИ 1 курса."""
    return {
        "anya": await student(bare_client, test_groups["ТЕСТ ПИ 991"], "Аня Андреева", "device-anya-0000000"),
        "boris": await student(bare_client, test_groups["ТЕСТ ПИ 991"], "Борис Белов", "device-boris-000000"),
        "vera": await student(bare_client, test_groups["ТЕСТ ПИ 992"], "Вера Волкова", "device-vera-0000000"),
        "gleb": await student(bare_client, test_groups["ТЕСТ БИ 991"], "Глеб Громов", "device-gleb-0000000"),
    }


async def send(client, headers, target, importance="normal", title="Перенос пары"):
    response = await client.post(
        f"{API}/admin/messages",
        json={"title": title, "body": "Пара переносится на четверг.", "importance": importance, "target": target},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
async def master_group(test_groups):
    async with SessionLocal() as session:
        group = Group(name="ТЕСТ МПИ 991", course=1, direction="МПИ")
        session.add(group)
        await session.commit()
        return group.id


@pytest.mark.parametrize(("courses", "master_courses", "expected", "title"), [
    ([1], [], {"Аня Андреева", "Борис Белов", "Глеб Громов"}, "Курс 1"),
    ([], [1], {"Михаил Магистров"}, "Магистратура, 1 курс"),
    ([1], [1], {"Аня Андреева", "Борис Белов", "Глеб Громов", "Михаил Магистров"}, "Курс 1; магистратура, 1 курс"),
    ([2, 1], [2, 1], {"Аня Андреева", "Борис Белов", "Вера Волкова", "Глеб Громов", "Михаил Магистров"}, "Курс 1, 2; магистратура, 1, 2 курс"),
])
async def test_курсы_по_уровням(bare_client, bare_admin_headers, students, master_group, courses, master_courses, expected, title):
    await student(bare_client, master_group, "Михаил Магистров", "device-master-000000")
    target = {"type": "course", "courses": courses, "master_courses": master_courses}
    message = await send(bare_client, bare_admin_headers, target)
    assert message["target"] == target
    assert message["target_title"] == title
    assert await recipients(bare_client, bare_admin_headers, message["id"]) == expected


@pytest.mark.parametrize("target", [
    {"type": "course"}, {"type": "course", "courses": [], "master_courses": []},
    {"type": "course", "courses": [1], "master_courses": [0]},
    {"type": "course", "courses": [1], "master_courses": [3]},
    {"type": "course", "courses": [1], "master_courses": [1, 2, 1]},
])
async def test_неверные_курсы(bare_client, bare_admin_headers, target):
    response = await bare_client.post(f"{API}/admin/messages", headers=bare_admin_headers,
                                     json={"title": "x", "body": "y", "target": target})
    assert response.status_code == 422


async def test_досылка_курсов_старого_и_нового_формата(bare_client, bare_admin_headers, students, master_group, test_groups):
    await student(bare_client, test_groups["ТЕСТ ПИ 992"], "Михаил Магистров", "device-master-000000")
    bachelor = await send(bare_client, bare_admin_headers, {"type": "course", "courses": [1]})
    assert bachelor["target"]["master_courses"] == []
    master = await send(bare_client, bare_admin_headers, {"type": "course", "master_courses": [1]})
    assert master["target"]["courses"] == []
    async with SessionLocal() as session:
        old = Message(title="Старая рассылка", body="Текст", importance="normal",
                      target={"type": "course", "courses": [1]}, sent_at=datetime.now(timezone.utc))
        session.add(old)
        await session.commit()
        old_id = old.id
    _, headers = await student(bare_client, master_group, "Михаил Магистров", "device-master-000000")
    inbox = (await bare_client.get(f"{API}/me/messages", headers=headers)).json()
    assert {item["id"] for item in inbox["messages"]} == {old_id, master["id"]}
    detail = (await bare_client.get(f"{API}/admin/messages/{old_id}", headers=bare_admin_headers)).json()
    assert detail["target_title"] == "Курс 1"


@pytest.mark.parametrize("path", ["/admin/users", "/admin/messages/students"])
async def test_фильтр_уровня(bare_client, bare_admin_headers, students, master_group, path):
    await student(bare_client, master_group, "Михаил Магистров", "device-master-000000")
    for level, expected in [(None, {"Аня Андреева", "Борис Белов", "Глеб Громов", "Михаил Магистров"}),
                            ("bachelor", {"Аня Андреева", "Борис Белов", "Глеб Громов"}),
                            ("master", {"Михаил Магистров"})]:
        params = {"course": 1}
        if level:
            params["level"] = level
        response = await bare_client.get(f"{API}{path}", params=params, headers=bare_admin_headers)
        assert response.status_code == 200, response.text
        assert {item["full_name"] for item in response.json()} == expected
    assert (await bare_client.get(f"{API}{path}", params={"level": "invalid"}, headers=bare_admin_headers)).status_code == 422


async def recipients(client, headers, message_id) -> set[str]:
    detail = (await client.get(f"{API}/admin/messages/{message_id}", headers=headers)).json()
    return {item["full_name"] for item in detail["recipients"]}


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ({"type": "all"}, {"Аня Андреева", "Борис Белов", "Вера Волкова", "Глеб Громов"}),
        ({"type": "course", "courses": [1]}, {"Аня Андреева", "Борис Белов", "Глеб Громов"}),
        ({"type": "direction", "directions": ["ПИ"]}, {"Аня Андреева", "Борис Белов", "Вера Волкова"}),
        ({"type": "direction", "directions": ["ПИ"], "courses": [2]}, {"Вера Волкова"}),
    ],
)
async def test_адресация(bare_client, bare_admin_headers, students, pushed, target, expected):
    message = await send(bare_client, bare_admin_headers, target)
    assert message["recipients_total"] == len(expected)
    assert await recipients(bare_client, bare_admin_headers, message["id"]) == expected


async def test_адресация_группе_и_студентам(bare_client, bare_admin_headers, students, test_groups, pushed):
    to_group = await send(bare_client, bare_admin_headers, {"type": "group", "group_ids": [test_groups["ТЕСТ БИ 991"]]})
    assert await recipients(bare_client, bare_admin_headers, to_group["id"]) == {"Глеб Громов"}
    assert to_group["target_title"] == "Группа ТЕСТ БИ 991"

    ids = [students["anya"][0], students["vera"][0]]
    personal = await send(bare_client, bare_admin_headers, {"type": "students", "user_ids": ids})
    assert await recipients(bare_client, bare_admin_headers, personal["id"]) == {"Аня Андреева", "Вера Волкова"}


async def test_пустая_адресация_отклоняется(bare_client, bare_admin_headers, students):
    response = await bare_client.post(
        f"{API}/admin/messages",
        json={"title": "x", "body": "y", "target": {"type": "group", "group_ids": []}},
        headers=bare_admin_headers,
    )
    assert response.status_code == 422


async def test_push_уходит_всем_кроме_неважных(bare_client, bare_admin_headers, students, pushed):
    normal = await send(bare_client, bare_admin_headers, {"type": "course", "courses": [2]})
    low = await send(bare_client, bare_admin_headers, {"type": "course", "courses": [2]}, importance="low")
    assert [item.user_id for item in await deliveries(normal["id"])] == [students["vera"][0]]
    assert await deliveries(low["id"]) == []


async def test_прочтение_обычного_сообщения(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"})
    _, anya = students["anya"]

    inbox = (await bare_client.get(f"{API}/me/messages", headers=anya)).json()
    assert inbox["unread_count"] == 1
    assert inbox["messages"][0]["requires_ack"] is False

    opened = (await bare_client.get(f"{API}/me/messages/{message['id']}", headers=anya)).json()
    assert opened["read_at"] is not None
    assert opened["is_unread"] is False
    assert (await bare_client.get(f"{API}/me", headers=anya)).json()["unread_count"] == 0

    # «Ознакомлен» у обычных сообщений нет.
    assert (await bare_client.post(f"{API}/me/messages/{message['id']}/acknowledge", headers=anya)).status_code == 400

    listed = (await bare_client.get(f"{API}/admin/messages", headers=bare_admin_headers)).json()[0]
    assert (listed["recipients_total"], listed["read_count"], listed["acknowledged_count"]) == (4, 1, 0)


async def test_важное_прочитано_не_значит_ознакомлен(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"}, importance="high")
    _, anya = students["anya"]

    opened = (await bare_client.get(f"{API}/me/messages/{message['id']}", headers=anya)).json()
    assert opened["requires_ack"] is True
    assert opened["read_at"] is not None
    assert opened["is_unread"] is True
    assert (await bare_client.get(f"{API}/me", headers=anya)).json()["unread_count"] == 1

    acknowledged = (await bare_client.post(f"{API}/me/messages/{message['id']}/acknowledge", headers=anya)).json()
    assert acknowledged["acknowledged_at"] is not None
    assert acknowledged["is_unread"] is False

    detail = (await bare_client.get(f"{API}/admin/messages/{message['id']}", headers=bare_admin_headers)).json()
    assert (detail["read_count"], detail["acknowledged_count"]) == (1, 1)


async def test_чужое_сообщение_не_открыть(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "students", "user_ids": [students["anya"][0]]})
    _, boris = students["boris"]
    assert (await bare_client.get(f"{API}/me/messages/{message['id']}", headers=boris)).status_code == 404


async def test_архив_рассылки_и_получателей_независим(bare_client, bare_admin_headers, students, pushed):
    import asyncio

    client = bare_client
    anya_id, anya = students["anya"]
    boris_id, boris = students["boris"]
    _, vera = students["vera"]
    message = await send(client, bare_admin_headers, {"type": "students", "user_ids": [anya_id, boris_id]}, "high")
    student_path = f"{API}/me/messages/{message['id']}"
    admin_path = f"{API}/admin/messages/{message['id']}"

    for headers, expected in [(vera, 404), ({}, 401)]:
        for archived in [True, False]:
            assert (await client.put(f"{student_path}/archive", headers=headers, json={"archived": archived})).status_code == expected
    assert (await client.put(f"{admin_path}/archive", headers=anya, json={"archived": True})).status_code == 403
    for invalid in [{"archived": "true"}, {"archived": True, "user_id": anya_id}]:
        assert (await client.put(f"{student_path}/archive", headers=anya, json=invalid)).status_code == 422

    results = await asyncio.gather(*[
        client.put(f"{path}/archive", headers=headers, json={"archived": True})
        for path, headers in [(student_path, anya), (student_path, anya), (admin_path, bare_admin_headers)]
    ])
    assert [result.status_code for result in results] == [204, 204, 204]
    inbox = (await client.get(f"{API}/me/messages", headers=anya)).json()
    assert inbox["unread_count"] == 1
    [entry] = inbox["messages"]
    assert (entry["archived"], entry["read_at"], entry["acknowledged_at"]) == (True, None, None)
    [entry] = (await client.get(f"{API}/me/messages", headers=boris)).json()["messages"]
    assert entry["archived"] is False
    assert (await client.post(f"{admin_path}/remind", headers=bare_admin_headers)).json()["reminded"] == 2

    opened = (await client.get(student_path, headers=anya)).json()
    assert opened["archived"] and opened["read_at"] and opened["is_unread"]
    acknowledged = (await client.post(f"{student_path}/acknowledge", headers=anya)).json()
    assert acknowledged["acknowledged_at"] and not acknowledged["is_unread"]
    detail = (await client.get(admin_path, headers=bare_admin_headers)).json()
    assert (detail["archived"], detail["read_count"], detail["acknowledged_count"]) == (True, 1, 1)
    for path, headers in [(student_path, anya), (admin_path, bare_admin_headers)]:
        assert (await client.put(f"{path}/archive", headers=headers, json={"archived": False})).status_code == 204
        assert (await client.get(path, headers=headers)).json()["archived"] is False


async def test_напоминание_непрочитавшим_и_пауза(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "course", "courses": [1]}, importance="high")
    anya_id, anya = students["anya"]
    boris_id, boris = students["boris"]
    gleb_id, _ = students["gleb"]

    # Аня подтвердила, Борис только открыл — у важного ему тоже напоминаем.
    await bare_client.post(f"{API}/me/messages/{message['id']}/acknowledge", headers=anya)
    await bare_client.get(f"{API}/me/messages/{message['id']}", headers=boris)
    async with SessionLocal() as session:
        session.add(PushSubscription(user_id=boris_id, endpoint="https://push.example.com/boris-tablet", p256dh="key", auth="auth"))
        await session.commit()

    response = await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)
    assert response.json() == {"reminded": 2, "devices": 3, "push_configured": True}
    user_ids = [item.user_id for item in await deliveries(message["id"], "reminder")]
    assert set(user_ids) == {boris_id, gleb_id}
    assert anya_id not in user_ids

    again = await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)
    assert again.status_code == 429

    # Пауза прошла.
    async with SessionLocal() as session:
        await session.execute(
            update(Message).values(last_reminded_at=datetime.now(timezone.utc) - timedelta(hours=7))
        )
        await session.commit()
    assert (await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)).status_code == 200


async def test_у_неважных_нет_напоминаний(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"}, importance="low")
    assert (await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)).status_code == 400


async def test_досылка_новичку_и_при_смене_группы(bare_client, bare_admin_headers, test_groups, students, pushed):
    to_group = await send(bare_client, bare_admin_headers, {"type": "group", "group_ids": [test_groups["ТЕСТ ПИ 992"]]})
    await send(bare_client, bare_admin_headers, {"type": "students", "user_ids": [students["anya"][0]]}, title="Личное")
    original_deliveries = len(await deliveries(to_group["id"]))

    # Новый студент группы получает групповое сообщение, но не чужое личное.
    _, dima = await student(bare_client, test_groups["ТЕСТ ПИ 992"], "Дима Добров", "device-dima-0000000")
    titles = [item["title"] for item in (await bare_client.get(f"{API}/me/messages", headers=dima)).json()["messages"]]
    assert titles == ["Перенос пары"]

    # Глеб перешёл в ПИ 992 — тоже получает.
    _, gleb = await student(bare_client, test_groups["ТЕСТ ПИ 992"], "Глеб Громов", "device-gleb-0000000")
    ids = [item["id"] for item in (await bare_client.get(f"{API}/me/messages", headers=gleb)).json()["messages"]]
    assert to_group["id"] in ids
    assert len(await deliveries(to_group["id"])) == original_deliveries


async def test_удаление_скрывает_сообщение(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"})
    _, anya = students["anya"]
    assert (await bare_client.delete(f"{API}/admin/messages/{message['id']}", headers=bare_admin_headers)).status_code == 204
    assert (await bare_client.get(f"{API}/me/messages", headers=anya)).json() == {"unread_count": 0, "messages": []}
    assert (await bare_client.get(f"{API}/admin/messages", headers=bare_admin_headers)).json() == []


async def test_список_студентов_для_адресации(bare_client, bare_admin_headers, students, test_groups):
    found = (await bare_client.get(f"{API}/admin/users", params={"course": 1}, headers=bare_admin_headers)).json()
    assert {item["full_name"] for item in found} == {"Аня Андреева", "Борис Белов", "Глеб Громов"}

    by_group = (await bare_client.get(
        f"{API}/admin/users", params={"group_id": test_groups["ТЕСТ ПИ 992"]}, headers=bare_admin_headers
    )).json()
    assert [item["full_name"] for item in by_group] == ["Вера Волкова"]

    student_token = students["anya"][1]
    assert (await bare_client.get(f"{API}/admin/users", headers=student_token)).status_code == 403


async def test_статистика_push_в_списке_и_деталях(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"})
    assert message["push"] == {"configured": True, "total": 4, "sent": 0, "pending": 4, "failed": 0}
    await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)
    async with SessionLocal() as session:
        items = (await session.scalars(select(PushDelivery).order_by(PushDelivery.id))).all()
        for item, status in zip(items, ["sent", "failed", "gone", "skipped"]):
            item.status = status
        await session.commit()
    expected = {"configured": True, "total": 8, "sent": 1, "pending": 4, "failed": 3}
    listed = (await bare_client.get(f"{API}/admin/messages", headers=bare_admin_headers)).json()
    detail = (await bare_client.get(f"{API}/admin/messages/{message['id']}", headers=bare_admin_headers)).json()
    assert listed[0]["push"] == detail["push"] == expected


async def test_напоминание_без_push_честно_возвращает_устройства(bare_client, bare_admin_headers, students, monkeypatch):
    monkeypatch.setattr(get_settings(), "vapid_private_key", "")
    message = await send(bare_client, bare_admin_headers, {"type": "all"})
    assert message["push"] == {"configured": False, "total": 0, "sent": 0, "pending": 0, "failed": 0}
    response = await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)
    assert response.json() == {"reminded": 4, "devices": 0, "push_configured": False}
    assert await deliveries(message["id"], "reminder") == []


async def test_обычное_напоминание_только_непрочитавшим(bare_client, bare_admin_headers, students, pushed):
    message = await send(bare_client, bare_admin_headers, {"type": "all"})
    await bare_client.get(f"{API}/me/messages/{message['id']}", headers=students["anya"][1])
    response = await bare_client.post(f"{API}/admin/messages/{message['id']}/remind", headers=bare_admin_headers)
    assert response.json() == {"reminded": 3, "devices": 3, "push_configured": True}
    assert students["anya"][0] not in [item.user_id for item in await deliveries(message["id"], "reminder")]


async def test_список_без_n_plus_one(bare_client, bare_admin_headers, test_groups, students, pushed):
    for _ in range(4):
        await send(bare_client, bare_admin_headers, {"type": "group", "group_ids": [test_groups["ТЕСТ ПИ 991"]]})
    queries = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT"):
            queries.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", capture)
    try:
        response = await bare_client.get(f"{API}/admin/messages", headers=bare_admin_headers)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", capture)
    assert response.status_code == 200 and len(response.json()) == 4
    assert sum("FROM admin_revocations" in query for query in queries) == 1
    assert len([query for query in queries if "FROM admin_revocations" not in query]) == 3
    assert sum("FROM push_deliveries" in query for query in queries) == 1
