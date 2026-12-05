"""Сборка расписания группы на неделю.

Ядро бэкенда: по группе и номеру недели отбирает постоянные пары с учётом
чётности и срока действия, применяет к ним временные изменения
(`lesson_overrides`) и отдаёт готовую структуру.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date, time, timedelta
import hashlib
from itertools import groupby
import json

from sqlalchemy import Select, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Group,
    Lesson,
    LessonOverride,
    LessonStatus,
    OverrideKind,
    PublishStatus,
    Semester,
    TimeSlot,
    WeekParity,
)
from app.models.exam import ExamEvent
from app.services import weeks
from app.services.weeks import WeekInfo
from app.services.groups import level_of

# Поля пары, которые может поменять `replace`; их прежние значения уходят в change.original.
CHANGEABLE_FIELDS = ("start_time", "end_time", "slot", "subject", "type", "room", "teacher")


class ScheduleError(Exception):
    """Расписание не может быть собрано (нет семестра, группы или недели)."""


async def active_semester(session: AsyncSession) -> Semester:
    semester = await session.scalar(select(Semester).where(Semester.is_active.is_(True)))
    if semester is None:
        raise ScheduleError("активный семестр не настроен")
    return semester


async def get_group(session: AsyncSession, group_id: int) -> Group:
    group = await session.get(Group, group_id)
    if group is None:
        raise ScheduleError(f"группа {group_id} не найдена")
    return group


def _group_exam_events(semester_id: int, group_id: int) -> Select[tuple[ExamEvent]]:
    return select(ExamEvent).where(ExamEvent.semester_id == semester_id, ExamEvent.groups.any(Group.id == group_id))


async def _exam_slots(session: AsyncSession) -> dict[time, int]:
    return {slot.start_time: slot.number for slot in await session.scalars(select(TimeSlot))}


async def build_session_schedule(session: AsyncSession, group_id: int, today: date) -> list[dict]:
    try:
        semester = await active_semester(session)
    except ScheduleError:
        return []
    events = (await session.scalars(
        _group_exam_events(semester.id, group_id)
        .where(ExamEvent.date >= weeks.first_monday(semester))
        .order_by(ExamEvent.date, ExamEvent.start_time.asc().nulls_last(), ExamEvent.id)
    )).all()
    slots = await _exam_slots(session) if events else {}
    return [
        {"date": day, "weekday": day.isoweekday(), "is_today": day == today,
         "lessons": [_serialize_exam(event, slots) for event in items]}
        for day, items in groupby(events, key=lambda event: event.date)
    ]


async def build_week_schedule(
    session: AsyncSession,
    group: Group,
    semester: Semester,
    week_number: int,
    today: date,
    *,
    include_exams: bool = False,
) -> tuple[WeekInfo, list[dict]]:
    """Возвращает информацию о неделе и дни недели с парами.

    Дни отдаются пн-сб целиком; воскресенье — только с событием.
    """
    last_week = await weeks.last_available_week(session, semester)
    if not 1 <= week_number <= last_week:
        raise ScheduleError(
            f"неделя {week_number} вне семестра (1..{last_week})"
        )

    week = weeks.build_week_info(semester, week_number, today, last_week)
    days = await _assemble_days(session, group, semester, week, today, include_exams=include_exams)
    pending = (level_of(group.direction) == "master"
               and week_number >= weeks.current_week_number(semester, today, last_week)
               and not any(day["lessons"] for day in days))
    return replace(week, schedule_pending=pending), days


async def build_day(session: AsyncSession, group: Group, semester: Semester, day: date, today: date) -> dict:
    """Один собранный день — для проверки пересечений при создании изменений."""
    number = weeks.week_number_for_date(semester, day)
    if number is None:
        raise ScheduleError(f"дата {day:%d.%m.%Y} вне семестра")
    if day.isoweekday() == 7:
        raise ScheduleError(f"дата {day:%d.%m.%Y} вне расписания")
    week = weeks.build_week_info(semester, number, today)
    return next(item for item in await _assemble_days(session, group, semester, week, today) if item["date"] == day)


def lesson_occurs_on(semester: Semester, lesson: Lesson, day: date) -> bool:
    """Стоит ли постоянная пара в расписании на эту дату."""
    number = weeks.week_number_for_date(semester, day)
    if number is None or lesson.weekday != day.isoweekday():
        return False
    if lesson.week_parity not in (weeks.parity_of_week(semester, number), WeekParity.BOTH.value):
        return False
    return _is_valid_on(lesson, day)


async def _assemble_days(
    session: AsyncSession, group: Group, semester: Semester, week: WeekInfo, today: date,
    include_exams: bool = False,
) -> list[dict]:
    lessons = (await session.scalars(
        select(Lesson)
        .where(
            Lesson.group_id == group.id,
            Lesson.semester_id == semester.id,
            Lesson.status == PublishStatus.PUBLISHED.value,
            Lesson.week_parity.in_([week.parity, WeekParity.BOTH.value]),
        )
        .order_by(Lesson.weekday, Lesson.start_time)
    )).all() if week.number <= semester.total_weeks else []

    # Изменения, у которых исходная или новая дата попадает в неделю:
    # перенос может пересекать границу недели.
    overrides = (await session.scalars(
        select(LessonOverride).where(
            LessonOverride.group_id == group.id,
            LessonOverride.semester_id == semester.id,
            LessonOverride.status == PublishStatus.PUBLISHED.value,
            or_(
                LessonOverride.date.between(week.start_date, week.end_date),
                LessonOverride.target_date.between(week.start_date, week.end_date),
            ),
        )
    )).unique().all()
    by_source = {(item.lesson_id, item.date): item for item in overrides if item.lesson_id is not None}

    events = (await session.scalars(
        _group_exam_events(semester.id, group.id)
        .where(ExamEvent.date.between(week.start_date, week.end_date))
        .order_by(ExamEvent.id)
    )).all() if include_exams else []
    slots = await _exam_slots(session) if events else {}
    days: list[dict] = []
    for offset in range(7 if any(event.date == week.end_date for event in events) else 6):
        day_date = week.start_date + timedelta(days=offset)
        weekday = offset + 1

        day_lessons = [
            _apply_override(lesson, by_source.get((lesson.id, day_date)))
            for lesson in lessons
            if lesson.weekday == weekday and _is_valid_on(lesson, day_date)
        ]
        for override in overrides:
            if override.kind == OverrideKind.ADD.value and override.date == day_date:
                day_lessons.append(_serialize_added(override))
            elif override.kind == OverrideKind.MOVE.value and override.target_date == day_date:
                day_lessons.append(_serialize_moved_in(override))

        # Identity uses the original occurrence, so moves keep the same private note.
        # A repeated Excel import with unchanged content also retains this identity.
        for item in day_lessons:
            if item["id"].startswith("l-"):
                source = next(lesson for lesson in lessons if item["id"] == f"l-{lesson.id}")
                origin_date = day_date
            else:
                override = next(value for value in overrides if item["id"] == f"o-{value.id}")
                source = override.lesson
                origin_date = override.date
            if source is not None:
                identity = [semester.id, group.id, origin_date.isoformat(), source.start_time.isoformat(),
                            source.end_time.isoformat(), source.subject.name, source.lesson_type, source.subgroup]
            else:
                identity = [semester.id, group.id, "added", override.id]
            item["note_key"] = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()

        day_lessons.extend(_serialize_exam(event, slots) for event in events if event.date == day_date)
        day_lessons.sort(key=lambda item: (item["start_time"] or "", item["subject"]))

        days.append(
            {
                "date": day_date,
                "weekday": weekday,
                "is_today": day_date == today,
                "lessons": day_lessons,
            }
        )

    return days


def _is_valid_on(lesson: Lesson, day: date) -> bool:
    """Действует ли пара в эту дату (ограничения вида "(9-15 НЕД.)")."""
    if lesson.valid_from and day < lesson.valid_from:
        return False
    if lesson.valid_to and day > lesson.valid_to:
        return False
    return True


def _hhmm(value: time) -> str:
    return value.strftime("%H:%M")


def _point(day: date, slot: int | None, start: time, end: time) -> dict:
    """Куда / откуда перенесена пара."""
    return {"date": day.isoformat(), "slot": slot, "start_time": _hhmm(start), "end_time": _hhmm(end)}


def _change(override: LessonOverride, **details) -> dict:
    return {
        "override_id": override.id,
        "kind": override.kind,
        "comment": override.comment,
        "original": None,
        "moved_to": None,
        "moved_from": None,
        **details,
    }


def _serialize_lesson(lesson: Lesson) -> dict:
    return {
        "id": f"l-{lesson.id}",
        "start_time": _hhmm(lesson.start_time),
        "end_time": _hhmm(lesson.end_time),
        "slot": lesson.slot,
        "subject": lesson.subject.name,
        "type": {"code": lesson.type.code, "name": lesson.type.name},
        "room": lesson.room.name if lesson.room else None,
        "online_url": lesson.online_url,
        "event": None,
        "teacher": lesson.teacher.full_name if lesson.teacher else None,
        "subgroup": lesson.subgroup,
        "status": LessonStatus.REGULAR.value,
        "change": None,
    }


def _override_fields(override: LessonOverride) -> dict:
    """Поля итоговой пары из изменения (move / replace / add)."""
    return {
        "start_time": _hhmm(override.start_time),
        "end_time": _hhmm(override.end_time),
        "slot": override.slot,
        "subject": override.subject.name,
        "type": {"code": override.type.code, "name": override.type.name},
        "room": override.room.name if override.room else None,
        "teacher": override.teacher.full_name if override.teacher else None,
        "subgroup": override.subgroup,
    }


def _apply_override(lesson: Lesson, override: LessonOverride | None) -> dict:
    """Постоянная пара с применённым изменением на её дату."""
    item = _serialize_lesson(lesson)
    if override is None:
        return item

    if override.kind == OverrideKind.CANCEL.value:
        return {**item, "status": LessonStatus.CANCELLED.value, "change": _change(override)}

    if override.kind == OverrideKind.MOVE.value:
        moved_to = _point(override.target_date, override.slot, override.start_time, override.end_time)
        return {**item, "status": LessonStatus.MOVED_OUT.value, "change": _change(override, moved_to=moved_to)}

    # replace: поля заменяются, прежние значения — в original.
    replaced = {**item, **_override_fields(override)}
    original = {field: item[field] for field in CHANGEABLE_FIELDS if item[field] != replaced[field]}
    return {
        **replaced,
        "status": LessonStatus.CHANGED.value,
        "change": _change(override, original=original or None),
    }


def _serialize_added(override: LessonOverride) -> dict:
    return {
        "id": f"o-{override.id}",
        "online_url": None,
        "event": None,
        **_override_fields(override),
        "status": LessonStatus.ADDED.value,
        "change": _change(override),
    }


def _serialize_moved_in(override: LessonOverride) -> dict:
    source = override.lesson
    moved_from = _point(override.date, source.slot, source.start_time, source.end_time)
    return {
        "id": f"o-{override.id}",
        "online_url": source.online_url,
        "event": None,
        **_override_fields(override),
        "status": LessonStatus.MOVED_IN.value,
        "change": _change(override, moved_from=moved_from),
    }


EVENT_TYPE_NAMES = {
    "exam": "Экзамен", "consultation": "Консультация", "credit": "Зачёт",
    "graded_credit": "Дифф. зачёт", "other": "Аттестация", "retake": "Пересдача",
}


def _serialize_exam(event: ExamEvent, slots: dict[time, int]) -> dict:
    code = "retake" if event.kind == "retake" else event.event_type or "other"
    # Пустое прежнее значение не показываем: поле дополнили, а не изменили (решение Лёши).
    original = {field: value for field, value in (event.original or {}).items()
                if field in ("date", "start_time", "room") and value is not None}
    return {
        "id": f"e-{event.id}", "start_time": _hhmm(event.start_time) if event.start_time else None,
        "end_time": None, "slot": slots.get(event.start_time),
        "subject": event.subject, "teacher": event.teacher, "room": event.room,
        "online_url": None, "subgroup": None, "note_key": None, "stream_diff": None,
        "type": {"code": code, "name": EVENT_TYPE_NAMES[code]},
        "status": "cancelled" if event.cancelled else "changed" if original else "regular",
        "change": {"original": original} if original and not event.cancelled else None,
        "event": {"kind": event.kind, "note": event.note, "groups": [group.display_name for group in event.groups]},
    }
