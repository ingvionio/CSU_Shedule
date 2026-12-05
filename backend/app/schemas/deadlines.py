from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class Deadline(BaseModel):
    id: int
    title: str
    kind: Literal["due", "close", "other"]
    kind_text: str
    course: str | None
    date: date
    time: str
    overdue: bool
    url: str | None


class DeadlineList(BaseModel):
    status: Literal["ok", "session_expired", "unavailable"]
    items: list[Deadline] = Field(default_factory=list)
