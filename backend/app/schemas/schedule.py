"""Pydantic-схемы контракта бэкенд -> фронтенд (см. 03-schedule-json.md)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, computed_field

from app.services.groups import level_of
from app.services.group_names import display_name, parse_group_name

LessonStatusLiteral = Literal["regular", "changed", "cancelled", "moved_out", "moved_in", "added"]
ParityLiteral = Literal["odd", "even"]


class GroupOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    course: int
    direction: str | None = None

    @computed_field
    @property
    def display_name(self) -> str:
        return display_name(self.name)

    @computed_field
    @property
    def level(self) -> Literal["bachelor", "master"]:
        key = parse_group_name(self.name)
        return key.level if key else level_of(self.direction)


class DirectionOut(BaseModel):
    code: str
    courses: list[int] = Field(description="Курсы, на которых есть группы этого направления")


class TimeSlotOut(BaseModel):
    """Сетка звонков: номер пары и её время."""

    number: int
    start_time: str
    end_time: str


class LessonTypeOut(BaseModel):
    code: str
    name: str


class ChangeOut(BaseModel):
    """Детали временного изменения."""

    override_id: int = Field(description="id изменения — чтобы админ мог его откатить")
    kind: Literal["cancel", "replace", "move", "add"]
    comment: str | None = None
    original: dict | None = None
    moved_to: dict | None = None
    moved_from: dict | None = None


class EventChangeOut(BaseModel):
    original: dict[Literal["date", "start_time", "room"], str | None]


class ScheduleEventOut(BaseModel):
    kind: Literal["session", "retake"]
    note: str | None = None
    groups: list[str]


class LessonOut(BaseModel):
    id: str
    note_key: str | None = None
    stream_diff: list[str] | None = None
    start_time: str | None = Field(description="HH:MM; null — время события не указано")
    end_time: str | None
    slot: int | None = Field(default=None, description="Номер в сетке звонков; null -- пара вне сетки")
    subject: str
    type: LessonTypeOut
    room: str | None = None
    online_url: str | None = None
    teacher: str | None = None
    subgroup: int | None = Field(default=None, description="Подгруппа из Excel; null -- вся группа")
    status: LessonStatusLiteral = "regular"
    change: ChangeOut | EventChangeOut | None = None
    event: ScheduleEventOut | None = None


class DayOut(BaseModel):
    date: date
    weekday: int = Field(description="1 = пн ... 7 = вс")
    is_today: bool
    lessons: list[LessonOut]


class WeekOut(BaseModel):
    schedule_pending: bool = False
    number: int
    parity: ParityLiteral
    start_date: date
    end_date: date
    is_current: bool
    prev: int | None = None
    next: int | None = None


class SemesterOut(BaseModel):
    id: int
    title: str
    total_weeks: int


class WeekScheduleOut(BaseModel):
    """Ответ GET /groups/{group_id}/schedule?week=N."""

    group: GroupOut
    week: WeekOut
    generated_at: datetime
    days: list[DayOut]


class CurrentWeekOut(BaseModel):
    """Ответ GET /weeks/current."""

    number: int
    parity: ParityLiteral
    start_date: date
    end_date: date
    semester: SemesterOut
