"""Официальные имена магистров и слияние записей одной группы.

Revision ID: fd72e3b8f041
Revises: fc61d2a7e930
"""

import re
from typing import Literal, NamedTuple

from alembic import op
import sqlalchemy as sa

revision = "fd72e3b8f041"
down_revision = "fc61d2a7e930"
branch_labels = None
depends_on = None


# Замороженное правило имён: миграция не зависит от будущих изменений сервисов.
Level = Literal["bachelor", "master"]
DIRECTIONS = {"пи": "ПИ", "при": "ПрИ", "би": "БИ", "ит": "ИТ"}
SEPARATOR = r"[\s\-–—−]*"


class GroupKey(NamedTuple):
    direction: str
    level: Level
    course: int
    number: int


def normalize_name(name: str) -> str:
    return re.sub(r"[\s\-_—–]", "", name).lower()


def parse_group_name(name: str) -> GroupKey | None:
    compact = re.sub(SEPARATOR, "", name).lower()
    official = re.fullmatch(r"ит([1-6])(при|пи|би|ит)([бм])([1-6])([1-9])", compact)
    if official:
        prefix, direction, level, course, number = official.groups()
        if prefix != course or (direction == "ит" and level == "б"):
            return None
        return GroupKey(DIRECTIONS[direction], "master" if level == "м" else "bachelor", int(course), int(number))
    old = re.fullmatch(r"(м?)(при|пи|би|ит)([1-6])0?([1-9])", compact)
    if old:
        master, direction, course, number = old.groups()
        if direction == "ит" and not master:
            return None
        return GroupKey(DIRECTIONS[direction], "master" if master else "bachelor", int(course), int(number))
    return None


def group_key(name: str) -> GroupKey | str:
    return parse_group_name(name) or normalize_name(name)


def official_name(key: GroupKey) -> str:
    suffix = "м" if key.level == "master" else "б"
    return f"ИТ{key.course}-{key.direction}{suffix}-{key.course}{key.number}"


def direction_name(key: GroupKey) -> str:
    return ("М" if key.level == "master" else "") + key.direction


def is_official(name: str) -> bool:
    return parse_group_name(name) is not None and normalize_name(name).startswith("ит")


def _merge(connection: sa.Connection, metadata: sa.MetaData, old_id: int, new_id: int) -> None:
    # У связей многие-ко-многим и редакторов возможны совпадающие ключи.
    editors = metadata.tables["group_editors"]
    for editor in connection.execute(sa.select(editors).where(editors.c.group_id == old_id)).mappings().all():
        existing = connection.execute(sa.select(editors).where(
            editors.c.group_id == new_id, editors.c.user_id == editor["user_id"],
        )).mappings().first()
        if existing:
            connection.execute(editors.update().where(editors.c.id == existing["id"]).values(
                active=existing["active"] or editor["active"],
            ))
            connection.execute(editors.delete().where(editors.c.id == editor["id"]))
    events = metadata.tables["exam_event_groups"]
    connection.execute(events.delete().where(
        events.c.group_id == old_id,
        events.c.event_id.in_(sa.select(events.c.event_id).where(events.c.group_id == new_id)),
    ))
    # Включает снимки получателей без FK, заметки, обращения и очередь уведомлений.
    for table in metadata.sorted_tables:
        if "group_id" in table.c:
            connection.execute(table.update().where(table.c.group_id == old_id).values(group_id=new_id))
    messages = metadata.tables["messages"]
    for message in connection.execute(sa.select(messages.c.id, messages.c.target)).mappings().all():
        target = message["target"]
        if target.get("type") == "group" and old_id in target.get("group_ids", []):
            target = {**target, "group_ids": list(dict.fromkeys(new_id if item == old_id else item for item in target["group_ids"]))}
            connection.execute(messages.update().where(messages.c.id == message["id"]).values(target=target))
    groups = metadata.tables["groups"]
    connection.execute(groups.delete().where(groups.c.id == old_id))


def upgrade() -> None:
    connection = op.get_bind()
    metadata = sa.MetaData()
    metadata.reflect(connection)
    groups = metadata.tables["groups"]
    by_key = {}
    for row in connection.execute(sa.select(groups).order_by(groups.c.id)).mappings():
        by_key.setdefault(group_key(row["name"]), []).append(row)
    for key, rows in by_key.items():
        survivor = next((row for row in rows if is_official(row["name"])), rows[0])
        moodle_code = survivor["moodle_code"] or next((row["moodle_code"] for row in rows if row["moodle_code"]), None)
        editors = metadata.tables["group_editors"]
        if len(rows) > 1:
            # Основной survivor имеет приоритет; иначе берём основного из дублей по id.
            primary_user_id = connection.execute(sa.select(editors.c.user_id).where(
                editors.c.group_id.in_([row["id"] for row in rows]), editors.c.is_primary.is_(True),
            ).order_by(
                sa.case((editors.c.group_id == survivor["id"], 0), else_=1),
                editors.c.group_id, editors.c.id,
            )).scalars().first()
        for row in rows:
            if row["id"] != survivor["id"]:
                _merge(connection, metadata, row["id"], survivor["id"])
        if len(rows) > 1:
            connection.execute(editors.update().where(editors.c.group_id == survivor["id"]).values(
                is_primary=editors.c.user_id == primary_user_id if primary_user_id is not None else False,
            ))
            connection.execute(groups.update().where(groups.c.id == survivor["id"]).values(moodle_code=moodle_code))
        if isinstance(key, GroupKey) and key.level == "master":
            connection.execute(groups.update().where(groups.c.id == survivor["id"]).values(
                name=official_name(key), course=key.course, direction=direction_name(key), moodle_code=moodle_code,
            ))


def downgrade() -> None:
    connection = op.get_bind()
    groups = sa.Table("groups", sa.MetaData(), autoload_with=connection)
    for row in connection.execute(sa.select(groups)).mappings().all():
        key = parse_group_name(row["name"])
        if key and key.level == "master" and is_official(row["name"]):
            connection.execute(groups.update().where(groups.c.id == row["id"]).values(
                name=f"{direction_name(key)} {key.course}0{key.number}",
            ))
