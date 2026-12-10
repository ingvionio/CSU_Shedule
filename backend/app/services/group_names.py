"""Единое правило написания и показа названий групп, без обращений к БД."""

from __future__ import annotations

import re
from typing import Literal, NamedTuple

Level = Literal["bachelor", "master"]
DIRECTIONS = {"пи": "ПИ", "при": "ПрИ", "би": "БИ", "ит": "ИТ"}
MASTER_DIRECTIONS = ("МПрИ", "МИТ", "МПИ", "МБИ")
SEPARATOR = r"[\s\-–—−]*"
OFFICIAL_PATTERN = rf"ИТ[1-6]?{SEPARATOR}(?:ПрИ|ПИ|БИ|ИТ)[бм]{SEPARATOR}[1-6][1-9]"
LEGACY_PATTERN = rf"(?:МПрИ|МПИ|МБИ|МИТ|ПрИ|ПИ|БИ|КБ){SEPARATOR}\d{{1,3}}"
COURSE_GROUP_TAG = re.compile(rf"\b(?:{OFFICIAL_PATTERN}|{LEGACY_PATTERN})\b", re.IGNORECASE)


class GroupKey(NamedTuple):
    direction: str
    level: Level
    course: int
    number: int


def normalize_name(name: str) -> str:
    return re.sub(r"[\s\-_—–]", "", name).lower()


def parse_group_name(name: str) -> GroupKey | None:
    compact = re.sub(SEPARATOR, "", name).lower()
    # Цифра курса после «ИТ» необязательна: методисты пишут и «ИТ-ПрИб-11».
    official = re.fullmatch(r"ит([1-6]?)(при|пи|би|ит)([бм])([1-6])([1-9])", compact)
    if official:
        prefix, direction, level, course, number = official.groups()
        if prefix not in ("", course) or (direction == "ит" and level == "б"):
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


def short_name(key: GroupKey) -> str:
    return f"{direction_name(key)}-{key.course}{key.number}"


def direction_name(key: GroupKey) -> str:
    return ("М" if key.level == "master" else "") + key.direction


def is_official(name: str) -> bool:
    return parse_group_name(name) is not None and normalize_name(name).startswith("ит")


def _name_rank(name: str) -> int:
    key = parse_group_name(name)
    if key and name == official_name(key):
        return 2
    return 1 if is_official(name) else 0


def preferred_name(current: str, incoming: str) -> str:
    """Каноническое официальное имя важнее любого другого официального, а то — старого."""
    return current if _name_rank(current) >= _name_rank(incoming) and is_official(current) else incoming


def display_name(name: str) -> str:
    key = parse_group_name(name)
    return f"{name} ({short_name(key)})" if key and is_official(name) else name


def matches_query(name: str, query: str) -> bool:
    key = parse_group_name(name)
    names = [name]
    if key:
        names.extend((official_name(key), short_name(key), f"{direction_name(key)} {key.course}0{key.number}"))
    normalized = normalize_name(query)
    return any(normalized in normalize_name(alias) for alias in names)
