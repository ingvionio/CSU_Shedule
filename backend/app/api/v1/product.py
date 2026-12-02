"""ЛК продукта: приём событий от клиента и статистика для /statistic."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.config import get_settings
from app.core.rate_limit import enforce_quota
from app.core.security import optional_student, require_product
from app.schemas.product import EventsIn, ProductUserDetailOut, ProductUserEventsOut, ProductUsersOut, SummaryOut
from app.services import product_events, product_stats

router = APIRouter()
product_router = APIRouter(prefix="/product", dependencies=[Depends(require_product)])


@router.post("/events", status_code=status.HTTP_204_NO_CONTENT, summary="События для статистики (публичный)")
async def post_events(
    data: EventsIn,
    request: Request,
    user_id: int | None = Depends(optional_student),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> Response:
    """Обычные события могут быть анонимными. Запуск версии учитывается с токеном студента."""
    ip = request.client.host if request.client else "unknown"
    await enforce_quota(db, "events", 60, [(f"ip:{ip}", get_settings().product_events_ip_limit)])
    if any(event.name == product_events.VERSION_LAUNCH for event in data.events):
        if user_id is None:
            raise HTTPException(401, "Для статистики запуска требуется вход студента")
        started = data.events[0].started_at
        platform = product_events.normalize_platform(data.platform)
        version = data.app_version or ""
        now = datetime.now(timezone.utc)
        if (len(data.events) != 1 or started is None or started > now + timedelta(minutes=5)
                or not platform or not product_events.BUILD_VERSION.fullmatch(version)):
            raise HTTPException(422, "Некорректная отметка запуска сборки")
        await product_events.record_version_launch(
            db, user_id=user_id, device_key=data.device_key, platform=platform,
            app_version=version, started_at=min(started, now).astimezone(timezone.utc),
        )
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    await product_events.accept_client_events(
        db,
        names=[event.name for event in data.events],
        device_key=data.device_key,
        user_id=user_id,
        platform=data.platform,
        app_version=data.app_version,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _raise(error: product_stats.ProductStatsError) -> None:
    raise HTTPException(error.status_code, str(error)) from error


@product_router.get("/summary", response_model=SummaryOut, summary="Сводка за период: пользователи, воронка, функции, APK")
async def get_summary(
    start: date | None = Query(None, description="первый день периода по Челябинску; по умолчанию — 30 дней до end"),
    end: date | None = Query(None, description="последний день периода; по умолчанию — сегодня"),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    try:
        return await product_stats.summary(db, start, end)
    except product_stats.ProductStatsError as error:
        _raise(error)


@product_router.get("/users", response_model=ProductUsersOut, summary="Пользователи с фильтрами")
async def get_users(
    q: str | None = Query(None, max_length=100),
    group_id: int | None = None,
    last_seen_from: date | None = None,
    last_seen_to: date | None = None,
    created_from: date | None = Query(None, description="первый вход не раньше"),
    created_to: date | None = Query(None, description="первый вход не позже"),
    platform: Literal["web", "pwa", "apk", "unknown"] | None = Query(None, description="последняя платформа; unknown — не определена"),
    app_version: str | None = Query(None, min_length=1, max_length=32),
    start: date | None = None,
    end: date | None = None,
    sort: Literal["last_seen", "created", "name", "group", "active_days", "platform"] = "last_seen",
    order: Literal["asc", "desc"] | None = Query(None, description="по умолчанию: даты и дни — desc, ФИО, группа и платформа — asc"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    try:
        return await product_stats.users(
            db,
            q=q,
            group_id=group_id,
            last_seen_from=last_seen_from,
            last_seen_to=last_seen_to,
            created_from=created_from,
            created_to=created_to,
            platform=platform,
            app_version=app_version,
            start=start,
            end=end,
            sort=sort,
            order=order,
            limit=limit,
            offset=offset,
        )
    except product_stats.ProductStatsError as error:
        _raise(error)


@product_router.get("/users/{user_id}", response_model=ProductUserDetailOut, summary="Карточка пользователя")
async def get_user(user_id: int, db: AsyncSession = Depends(get_db, scope="function")) -> dict:
    try:
        return await product_stats.user_detail(db, user_id)
    except product_stats.ProductStatsError as error:
        _raise(error)


@product_router.get("/users/{user_id}/events", response_model=ProductUserEventsOut, summary="Действия пользователя")
async def get_user_events(
    user_id: int,
    limit: int = Query(100, ge=1, le=500),
    before: int | None = Query(None, ge=1),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    try:
        return await product_stats.user_events(db, user_id, limit=limit, before=before)
    except product_stats.ProductStatsError as error:
        _raise(error)
