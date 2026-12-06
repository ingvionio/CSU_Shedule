"""Обращения студентов и папки в админке."""

from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.security import require_admin, require_student_profile
from app.models import FeedbackAttachment, FeedbackKind, FeedbackMessage, FeedbackRecipient, FeedbackReply, User
from app.schemas.archive import ArchiveIn
from app.schemas.feedback import (
    AdminFeedbackOut,
    AttachmentOut,
    AdminReplyOut,
    FeedbackCreatedOut,
    FeedbackSubmission,
    FeedbackStatusLiteral,
    FeedbackKindLiteral,
    FeedbackUpdateIn,
    FolderCountOut,
    MyFeedbackOut,
    RecipientOut,
    RecipientUpdateIn,
    ReplyIn,
    ReplyOut,
)
from app.services import feedback as feedback_service
from app.services import product_events
from app.services.feedback import KIND_TITLES

router = APIRouter()
admin_router = APIRouter(prefix="/admin/feedback", dependencies=[Depends(require_admin)])

# Ключ устройства для статистики.
TokenHeader = Header(default=None, alias="X-Feedback-Token", min_length=16, max_length=128)


def _reply_title(message: FeedbackMessage, reply: FeedbackReply) -> str:
    return KIND_TITLES[feedback_service.recipient_kind(message.kind)] if reply.author_kind == "staff" else "Вы"


def _attachments(reply: FeedbackReply) -> list[AttachmentOut]:
    return [
        AttachmentOut(id=item.id, filename=item.filename, content_type=item.content_type, size=item.size)
        for item in reply.attachments
    ]


def _file_response(attachment: FeedbackAttachment) -> Response:
    ascii_name = attachment.filename.encode("ascii", "replace").decode().replace('"', "_").replace("?", "_")
    return Response(
        attachment.data,
        media_type=attachment.content_type,
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(attachment.filename)}",
        },
    )


def _my_out(message: FeedbackMessage) -> MyFeedbackOut:
    return MyFeedbackOut(
        id=message.id,
        archived=message.student_archived,
        kind=message.kind,
        kind_title=KIND_TITLES[message.kind],
        text=message.text,
        purpose=message.certificate_purpose,
        copies=message.certificate_copies,
        delivery=message.certificate_delivery,
        address=message.certificate_address,
        status=message.status,
        created_at=message.created_at,
        replies=[
            ReplyOut(
                id=reply.id,
                author_kind=reply.author_kind,
                author_title=_reply_title(message, reply),
                text=reply.text,
                created_at=reply.created_at,
                attachments=_attachments(reply),
            )
            for reply in message.replies
        ],
    )


def _admin_out(message: FeedbackMessage) -> AdminFeedbackOut:
    return AdminFeedbackOut(
        id=message.id,
        archived=message.admin_archived,
        kind=message.kind,
        kind_title=KIND_TITLES[message.kind],
        recipient_title=message.recipient.title if message.recipient else None,
        text=message.text,
        purpose=message.certificate_purpose,
        copies=message.certificate_copies,
        delivery=message.certificate_delivery,
        address=message.certificate_address,
        status=message.status,
        group_id=message.group_id,
        group_name=message.group.display_name if message.group else None,
        author_name=message.author_name,
        contact=message.contact,
        contact_is_email=feedback_service.is_email(message.contact),
        admin_note=message.admin_note,
        created_at=message.created_at,
        replies=[
            AdminReplyOut(
                id=reply.id,
                author_kind=reply.author_kind,
                author_title=_reply_title(message, reply),
                author_name=reply.author_name,
                text=reply.text,
                created_at=reply.created_at,
                attachments=_attachments(reply),
            )
            for reply in message.replies
        ],
    )


def _recipient_out(recipient: FeedbackRecipient) -> RecipientOut:
    return RecipientOut(
        id=recipient.id,
        kind=recipient.kind,
        title=recipient.title,
        emails=list(recipient.emails or []),
        is_active=recipient.is_active,
    )


def _raise(error: feedback_service.FeedbackError) -> HTTPException:
    headers = {"Retry-After": str(error.retry_after)} if error.retry_after is not None else None
    return HTTPException(error.status_code, str(error), headers=headers)


# --- студент ---


@router.post(
    "/feedback",
    response_model=FeedbackCreatedOut,
    status_code=status.HTTP_201_CREATED,
    summary="Отправить обращение",
)
async def create_feedback(
    data: FeedbackSubmission,
    request: Request,
    token: str | None = TokenHeader,
    author: User = Depends(require_student_profile),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> FeedbackCreatedOut:
    try:
        message, _ = await feedback_service.create_message(
            db, data, request.client.host if request.client else None, author=author
        )
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error

    response = FeedbackCreatedOut(id=message.id, kind_title=KIND_TITLES[message.kind])
    await product_events.record_server_event(
        db,
        product_events.FEEDBACK_SENT,
        user_id=author.id,
        device_key=token,
        platform=request.headers.get("X-Client-Platform"),
        app_version=request.headers.get("X-Client-Version"),
    )

    return response


@router.get("/feedback/mine", response_model=list[MyFeedbackOut], summary="Мои обращения и ответы на них")
async def my_feedback(
    author: User = Depends(require_student_profile),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[MyFeedbackOut]:
    return [_my_out(message) for message in await feedback_service.list_for_student(db, author.id)]


@router.put("/feedback/mine/{message_id}/archive", status_code=204, summary="Изменить личный архив обращений")
async def archive_my_feedback(
    message_id: int, data: ArchiveIn, author: User = Depends(require_student_profile),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    try:
        await feedback_service.set_archive(db, message_id, data.archived, author_id=author.id)
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error


@router.get("/feedback/attachments/{attachment_id}", summary="Скачать файл из ответа на своё обращение")
async def my_attachment(
    attachment_id: int,
    author: User = Depends(require_student_profile),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> Response:
    try:
        return _file_response(await feedback_service.get_attachment(db, attachment_id, author.id))
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error


# --- админка ---


@admin_router.get("", response_model=list[AdminFeedbackOut], summary="Обращения в папке")
async def admin_feedback(
    kind: FeedbackKindLiteral | None = Query(default=None, description="Папка"),
    status_: FeedbackStatusLiteral | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=200),
    before_id: int | None = Query(default=None, ge=1),
    archived: bool | None = None,
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[AdminFeedbackOut]:
    return [_admin_out(message) for message in await feedback_service.admin_list(db, kind, status_, limit, before_id, archived)]


@admin_router.get("/folders", response_model=list[FolderCountOut], summary="Папки и число новых обращений")
async def feedback_folders(
    archived: bool | None = None, db: AsyncSession = Depends(get_db, scope="function"),
) -> list[FolderCountOut]:
    summary = await feedback_service.folder_summary(db, archived)
    return [
        FolderCountOut(
            kind=kind,
            title="Справки" if kind == FeedbackKind.CERTIFICATE.value else title,
            total=summary[kind]["total"],
            new=summary[kind]["new"],
        )
        for kind, title in KIND_TITLES.items()
    ]


@admin_router.get("/recipients", response_model=list[RecipientOut], summary="Адресаты и их почта")
async def feedback_recipients(db: AsyncSession = Depends(get_db, scope="function")) -> list[RecipientOut]:
    return [_recipient_out(item) for item in await feedback_service.list_recipients(db)]


@admin_router.patch("/recipients/{recipient_id}", response_model=RecipientOut, summary="Изменить адресата")
async def update_recipient(recipient_id: int, data: RecipientUpdateIn, db: AsyncSession = Depends(get_db, scope="function")) -> RecipientOut:
    try:
        return _recipient_out(await feedback_service.update_recipient(db, recipient_id, data))
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error


@admin_router.put("/{message_id}/archive", status_code=204, summary="Изменить архив обращений методиста")
async def archive_admin_feedback(
    message_id: int, data: ArchiveIn, db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    try:
        await feedback_service.set_archive(db, message_id, data.archived)
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error


@admin_router.patch("/{message_id}", response_model=AdminFeedbackOut, summary="Статус, заметка, перенос в папку")
async def update_feedback(
    message_id: int,
    data: FeedbackUpdateIn,
    db: AsyncSession = Depends(get_db, scope="function"),
) -> AdminFeedbackOut:
    try:
        message, _ = await feedback_service.update_message(db, message_id, data)
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error
    return _admin_out(message)


@admin_router.post(
    "/{message_id}/replies",
    response_model=AdminFeedbackOut,
    status_code=status.HTTP_201_CREATED,
    summary="Ответить студенту",
)
async def reply_feedback(
    message_id: int,
    data: ReplyIn,
    db: AsyncSession = Depends(get_db, scope="function"),
    admin: str = Depends(require_admin),
) -> AdminFeedbackOut:
    try:
        message, _ = await feedback_service.add_reply(db, message_id, data.text, admin)
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error
    return _admin_out(message)


@admin_router.get("/attachments/{attachment_id}", summary="Скачать файл из ответа")
async def admin_attachment(attachment_id: int, db: AsyncSession = Depends(get_db, scope="function")) -> Response:
    try:
        return _file_response(await feedback_service.get_attachment(db, attachment_id))
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error


@admin_router.post(
    "/{message_id}/replies/files",
    response_model=AdminFeedbackOut,
    status_code=status.HTTP_201_CREATED,
    summary="Ответить студенту с файлами (скан справки)",
)
async def reply_feedback_with_files(
    message_id: int,
    text: str = Form(default="", max_length=4000),
    files: list[UploadFile] = File(default_factory=list),
    db: AsyncSession = Depends(get_db, scope="function"),
    admin: str = Depends(require_admin),
) -> AdminFeedbackOut:
    try:
        ReplyIn.check_controls_only(text)
        uploads = []
        for upload in files[: feedback_service.MAX_ATTACHMENTS + 1]:
            data = await upload.read(feedback_service.MAX_ATTACHMENT_BYTES + 1)
            uploads.append(feedback_service.AttachmentIn(upload.filename or "файл", data))
        message, _ = await feedback_service.add_reply(db, message_id, text, admin, uploads)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except feedback_service.FeedbackError as error:
        raise _raise(error) from error
    finally:
        for upload in files:
            await upload.close()
    return _admin_out(message)
