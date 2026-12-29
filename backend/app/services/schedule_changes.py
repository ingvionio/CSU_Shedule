"""Запись уведомлений в транзакции изменения и короткие русские тексты."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from itertools import groupby
from typing import Literal

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Group, Lesson, LessonOverride
from app.models.exam import ExamEvent
from app.models.schedule_change import ScheduleChange
from app.schemas.message import ChangeDay, ChangeEntry, ChangedField, ScheduleUpdate

MONTHS = ("января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря")
WEEKDAYS = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")
Source = Literal["override", "exam", "import"]
Action = Literal["created", "changed", "removed", "uploaded"]


def today() -> date:
    return date.today()


async def record(db: AsyncSession, *, group_id: int, source: Source, action: Action, text: str,
                 ref_id: int | None = None, day: date | None = None, now: datetime | None = None,
                 detail: ChangeEntry | None = None) -> ScheduleChange | None:
    if day is not None and day < today():
        return None
    # Сериализуем запись с другими писателями и сборщиком; NO KEY UPDATE
    # совместим с проверкой FK у уже созданного изменения.
    await db.scalar(select(Group.id).where(Group.id == group_id).with_for_update(key_share=True))
    if source == "import":
        detail = ChangeEntry(kind="uploaded", description=text)
    item = ScheduleChange(group_id=group_id, source=source, ref_id=ref_id, action=action, day=day,
                          text=text if len(text) <= 300 else text[:297] + "…",
                          detail=detail.model_dump(mode="json") if detail else None,
                          created_at=now or datetime.now(timezone.utc))
    db.add(item)
    return item


def date_label(day: date) -> str:
    return f"{day.day} {MONTHS[day.month - 1]} ({WEEKDAYS[day.weekday()]})"


def _value(value: object) -> str:
    return str(value) if value is not None and value != "" else "—"


def _time(value: time | None) -> str:
    return value.strftime("%H:%M") if value else "время не указано"


def _position(slot: int | None, start: time | None) -> str:
    return f"{slot} пара" if slot is not None else _time(start)


def _lesson_fields(item: Lesson | LessonOverride) -> dict[str, str | None]:
    return {
        "Дисциплина": item.subject.name if item.subject else None,
        "Время": f"{_time(item.start_time)}–{_time(item.end_time)}" if item.start_time and item.end_time else None,
        "Аудитория": item.room.name if item.room else None,
        "Преподаватель": item.teacher.full_name if item.teacher else None,
        "Формат": item.type.name if item.type else None,
    }


def _field_changes(before: dict[str, str | None], after: dict[str, str | None]) -> list[ChangedField]:
    return [ChangedField(label=label, before=before.get(label), after=value)
            for label, value in after.items() if before.get(label) != value]


async def record_override(db: AsyncSession, item: LessonOverride, removed: bool = False) -> None:
    lesson = item.lesson
    source = lesson or item
    before = _lesson_fields(lesson) if lesson else {}
    after = _lesson_fields(item)
    kind = {"add": "added", "cancel": "cancelled", "move": "moved", "replace": "changed"}[item.kind]
    if item.target_date is not None:
        before["Дата"] = date_label(item.date)
        after["Дата"] = date_label(item.target_date)
    if removed:
        kind = "restored" if lesson else "removed"
        if item.kind == "cancel":
            before, after = {}, before
        else:
            before, after = after, before
    elif item.kind == "cancel":
        before = {}
        after = _lesson_fields(lesson)
    if kind == "removed":
        before, after = {}, before
    if kind in {"added", "cancelled", "removed", "restored"} or before.get("Дисциплина") == after.get("Дисциплина"):
        before.pop("Дисциплина", None)
        after.pop("Дисциплина", None)
    await record(
        db, group_id=item.group_id, source="override", ref_id=item.id, action="removed" if removed else "created",
        day=item.date, text=override_text(item, removed),
        detail=ChangeEntry(kind=kind, subject=source.subject.name, slot=source.slot,
                           start_time=_time(source.start_time) if source.start_time else None,
                           fields=_field_changes(before, after)),
    )


def message_details(rows: list[ScheduleChange]) -> dict | None:
    if not rows or any(row.detail is None for row in rows):
        return None
    days = []
    try:
        for day, group in groupby(rows, key=lambda row: row.day):
            entries = [ChangeEntry.model_validate(row.detail) for row in group]
            entries.sort(key=lambda entry: (entry.start_time is None, entry.start_time or "", entry.slot or 0))
            days.append(ChangeDay(date=day, entries=entries))
    except ValidationError:
        return None
    return ScheduleUpdate(days=days).model_dump(mode="json")


def override_text(item: LessonOverride, removed: bool = False) -> str:
    lesson = item.lesson
    source = lesson or item
    subject = source.subject.name
    prefix = f"{date_label(item.date)}, {_position(source.slot, source.start_time)} — {subject}: "
    if removed:
        return prefix + "изменение отменено, пара по обычному расписанию"
    if item.kind == "cancel":
        return prefix + "отменена"
    if item.kind == "move":
        return prefix + f"перенесена на {date_label(item.target_date)}, {_position(item.slot, item.start_time)}"
    if item.kind == "add":
        return prefix + "дополнительная пара"
    changes = []
    fields = (
        ("ауд.", lesson.room.name if lesson.room else None, item.room.name if item.room else None),
        ("преподаватель", lesson.teacher.full_name if lesson.teacher else None, item.teacher.full_name if item.teacher else None),
        ("предмет", lesson.subject.name, item.subject.name),
        ("формат", lesson.type.name, item.type.name),
        ("время", f"{_time(lesson.start_time)}–{_time(lesson.end_time)}", f"{_time(item.start_time)}–{_time(item.end_time)}"),
    )
    for label, before, after in fields:
        if before != after:
            changes.append(f"{label} {_value(before)} → {_value(after)}")
    return prefix + "изменения" + (": " + ", ".join(changes) if changes else "")


def exam_snapshot(item: ExamEvent) -> dict:
    return {field: getattr(item, field) for field in ("date", "start_time", "room", "teacher", "subject", "note", "event_type", "kind", "cancelled")} | {
        "groups": ", ".join(group.display_name for group in item.groups),
    }


def exam_text(item: ExamEvent, action: Action, before: dict | None = None) -> str:
    kind = "Пересдача" if item.kind == "retake" else "Сессия"
    prefix = f"{kind} {date_label(item.date)}" + (f", {_time(item.start_time)}" if item.start_time else "") + f" — {item.subject}: "
    if action == "created":
        return prefix + "добавлена"
    if action == "removed":
        return prefix + "удалена"
    current = exam_snapshot(item)
    changes = []
    before = before or {}
    if "date" in before and before["date"] != item.date:
        changes.append(f"перенесена с {date_label(before['date'])}")
    for field, label in (("start_time", "время"), ("room", "аудитория"), ("teacher", "преподаватель"),
                         ("subject", "предмет"), ("note", "примечание"), ("event_type", "формат"), ("groups", "группы"), ("kind", "вид расписания")):
        if field in before and before[field] != current[field]:
            old, new = before[field], current[field]
            if field == "start_time":
                old, new = _time(old), _time(new)
            elif field == "event_type":
                names = {"exam": "Экзамен", "consultation": "Консультация", "credit": "Зачёт", "graded_credit": "Дифф. зачёт", "other": "Другое"}
                old, new = names.get(old), names.get(new)
            elif field == "kind":
                old, new = ("Сессия" if old == "session" else "Пересдача"), ("Сессия" if new == "session" else "Пересдача")
            changes.append(f"{label} {_value(old)} → {_value(new)}")
    if "cancelled" in before and before["cancelled"] != item.cancelled:
        changes.append("отменена" if item.cancelled else "восстановлена")
    return prefix + (", ".join(changes) or "изменена")


async def record_exam(db: AsyncSession, item: ExamEvent, action: Action, before: dict | None = None,
                group_ids: set[int] | None = None) -> None:
    current = exam_snapshot(item)
    kind = {"created": "added", "removed": "removed", "changed": "changed"}[action]
    if before and before["date"] != item.date:
        kind = "moved"
    if before and before["cancelled"] != item.cancelled:
        kind = "cancelled" if item.cancelled else "restored"
    labels = {"date": "Дата", "start_time": "Время", "room": "Аудитория", "teacher": "Преподаватель",
              "subject": "Дисциплина", "note": "Примечание", "groups": "Группы"}

    def fields(snapshot: dict) -> dict[str, str | None]:
        values = {label: str(snapshot[key]) if snapshot.get(key) else None for key, label in labels.items()}
        values["Дата"] = date_label(snapshot["date"]) if snapshot.get("date") else None
        values["Время"] = _time(snapshot["start_time"]) if snapshot.get("start_time") else None
        values["Формат"] = {"exam": "Экзамен", "consultation": "Консультация", "credit": "Зачёт",
                             "graded_credit": "Дифференцированный зачёт", "other": "Другое"}.get(snapshot.get("event_type"))
        values["Раздел"] = {"session": "Сессия", "retake": "Пересдачи"}.get(snapshot.get("kind"))
        return values

    previous_fields = fields(before) if before else {}
    current_fields = fields(current)
    if not before or before["date"] == item.date:
        current_fields.pop("Дата")
    if not before or before["subject"] == item.subject:
        current_fields.pop("Дисциплина")
    detail = ChangeEntry(kind=kind, subject=item.subject, start_time=_time(item.start_time) if item.start_time else None,
                         fields=_field_changes(previous_fields, current_fields))
    for group_id in sorted(group_ids if group_ids is not None else {group.id for group in item.groups}):
        await record(db, group_id=group_id, source="exam", ref_id=item.id, action=action, day=item.date,
                     text=exam_text(item, action, before), detail=detail)


def weekly_text(number: int, monday: date) -> str:
    sunday = monday + timedelta(days=6)
    period = f"{monday.day}–{sunday.day} {MONTHS[sunday.month - 1]}" if monday.month == sunday.month else f"{monday.day} {MONTHS[monday.month - 1]} – {sunday.day} {MONTHS[sunday.month - 1]}"
    return f"Загружено расписание на неделю {number} ({period})"
