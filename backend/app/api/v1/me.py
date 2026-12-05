"""Эндпоинты студента с профилем: /me. Требуют студенческий токен."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Body, Depends, Header, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.auth import profile_out
from app.core.db import get_db
from app.core.security import require_student
from app.models import User
from app.schemas.deadlines import DeadlineList
from app.schemas.schedule import DayOut
from app.schemas.student import MeOut, PushSubscriptionIn, PushSubscriptionOut
from app.services import messages as messages_service
from app.services import moodle_deadlines
from app.services import product_events
from app.services import push as push_service
from app.services import schedule as schedule_service
from app.services import students as students_service

router = APIRouter(prefix="/me")


async def current_student(user_id: int = Depends(require_student), db: AsyncSession = Depends(get_db, scope="function")) -> User:
    try:
        return await students_service.get_student(db, user_id)
    except students_service.StudentError as error:
        raise HTTPException(error.status_code, str(error)) from error


@router.get("/deadlines", response_model=DeadlineList, summary="Личные дедлайны Moodle")
async def deadlines(
    start: date, end: date,
    user: User = Depends(current_student),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> DeadlineList:
    if end < start or (end - start).days + 1 > 42:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Диапазон должен составлять от 1 до 42 дней")
    user_id = user.id
    # Чтение профиля в зависимости тоже открывает транзакцию; завершаем её до сети.
    await db.rollback()
    return await moodle_deadlines.fetch_deadlines(user_id, start, end)


@router.get("", response_model=MeOut, summary="Профиль и число непрочитанных")
async def me(user: User = Depends(current_student), db: AsyncSession = Depends(get_db, scope="function")) -> MeOut:
    return MeOut(**profile_out(user).model_dump(), unread_count=await messages_service.unread_count(db, user.id))


@router.get("/session-schedule", response_model=list[DayOut], summary="Расписание сессии своей группы")
async def session_schedule(
    user: User = Depends(current_student),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[dict]:
    if user.group_id is None:
        return []
    return await schedule_service.build_session_schedule(db, user.group_id, date.today())


@router.post(
    "/push-subscriptions",
    response_model=PushSubscriptionOut,
    status_code=status.HTTP_201_CREATED,
    summary="Подписать это устройство на push",
)
async def subscribe_push(
    data: PushSubscriptionIn = Body(),
    user_agent: str | None = Header(default=None),
    user: User = Depends(current_student),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> PushSubscriptionOut:
    if data.platform == "fcm":
        subscription = await push_service.subscribe(db, user.id, data.token, None, None, user_agent, platform="fcm")
    else:
        if not push_service.allowed_endpoint(data.endpoint):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Недопустимый адрес push-сервиса")
        subscription = await push_service.subscribe(db, user.id, data.endpoint, data.keys.p256dh, data.keys.auth, user_agent)
    response = PushSubscriptionOut(id=subscription.id)
    await product_events.record_server_event(db, product_events.PUSH_SUBSCRIBED, user_id=user.id)
    return response


@router.delete("/push-subscriptions/{subscription_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Отписаться")
async def unsubscribe_push(subscription_id: int, user: User = Depends(current_student), db: AsyncSession = Depends(get_db, scope="function")) -> None:
    if not await push_service.unsubscribe(db, user.id, subscription_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "подписка не найдена")
