"""Сопоставление групп и атомарная замена загруженных событий."""
from dataclasses import asdict

from starlette.concurrency import run_in_threadpool

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Group, Semester
from app.models.exam import ExamEvent, ExamImport, exam_event_groups
from app.schemas.exam import ExamImportOut, ExamKind, ExamMappingOut, ExamPreviewRow
from app.services import schedule_changes
from app.services.group_names import GroupKey, display_name, group_key, is_official, preferred_name
from app.services.groups import direction_of
from app.services.exam_parser import ExamRow, ExamWarning, parse_workbook
from app.services.session_grid_parser import parse_workbook as parse_session_grid


def normalize_group(value: str) -> GroupKey | str:
    return group_key(value)


def _match_group(name: str, groups: dict[GroupKey | str, Group]) -> Group | None:
    return groups.get(group_key(name))


async def _insert_events(db: AsyncSession, records: list[tuple[ExamRow, list[Group]]], semester_id: int,
                   kind: ExamKind, import_id: int) -> None:
    for row, groups in records:
        values = {key: getattr(row, key) for key in ["date", "start_time", "subject", "teacher", "room", "note",
                                                  "original", "event_type"]}
        db.add(ExamEvent(semester_id=semester_id, kind=kind, source="import", import_id=import_id,
                         groups=groups, **values))
    await db.flush()


async def import_workbook(db: AsyncSession, payload: bytes, semester: Semester, kind: ExamKind,
                    file_name: str, uploaded_by: str, *, apply: bool = False) -> ExamImportOut:
    if kind not in ("session", "retake"):
        raise ValueError("Неизвестный вид расписания")
    parsed = (await run_in_threadpool(parse_session_grid, payload, semester.start_date)
              if kind == "session" else await run_in_threadpool(parse_workbook, payload))
    group_lookup = {normalize_group(group.name): group for group in await db.scalars(select(Group).order_by(Group.id))}
    mappings: dict[str, ExamMappingOut] = {}
    renamed: dict[int, str] = {}
    records: list[tuple[ExamRow, list[Group]]] = []
    for row in parsed.rows:
        found: dict[int, Group] = {}
        for name in row.groups:
            group = _match_group(name, group_lookup)
            if group and is_official(name):
                renamed[group.id] = preferred_name(renamed.get(group.id, group.name), name)
            mappings.setdefault(name, ExamMappingOut(short_name=name, group_id=group.id if group else None,
                                                     group_name=display_name(renamed.get(group.id, group.name)) if group else None))
            if group:
                found[group.id] = group
            else:
                parsed.warnings.append(ExamWarning(row.sheet, row.row, row.group_column, name,
                                                   f"группа не найдена: {name}"))
        if found:
            records.append((row, list(found.values())))
        elif not row.groups:
            parsed.warnings.append(ExamWarning(row.sheet, row.row, row.group_column, "", "не разобрано: нет групп"))
    report = ExamImportOut(
        events_count=len(records), warnings=[asdict(issue) for issue in parsed.warnings],
        mappings=list(mappings.values()),
        sheets=[asdict(sheet) for sheet in parsed.sheets],
        rows=[ExamPreviewRow(kind=kind, groups=[{"id": group.id, "name": renamed.get(group.id, group.name), "course": group.course}
                                               for group in groups], **{key: value for key, value in asdict(row).items()
                             if key not in ("groups", "group_column")}) for row, groups in records],
    )
    if not apply:
        return report
    try:
        for group in group_lookup.values():
            if group.id in renamed:
                group.name = renamed[group.id]
                group.direction = direction_of(group.name)
        old_ids = select(ExamEvent.id).where(ExamEvent.semester_id == semester.id, ExamEvent.kind == kind,
                                           ExamEvent.source == "import")
        affected = set(await db.scalars(select(exam_event_groups.c.group_id).where(exam_event_groups.c.event_id.in_(old_ids))))
        affected.update(group.id for _, groups in records for group in groups)
        await db.execute(delete(exam_event_groups).where(exam_event_groups.c.event_id.in_(old_ids)))
        await db.execute(delete(ExamEvent).where(ExamEvent.id.in_(old_ids)), execution_options={"synchronize_session": "fetch"})
        record = ExamImport(semester_id=semester.id, kind=kind, file_name=file_name, events_count=len(records),
                            warnings=[asdict(issue) for issue in parsed.warnings], uploaded_by=uploaded_by)
        db.add(record)
        await db.flush()
        await _insert_events(db, records, semester.id, kind, record.id)
        for group_id in sorted(affected):
            await schedule_changes.record(db, group_id=group_id, source="import", action="uploaded",
                                    text="Опубликовано расписание сессии" if kind == "session" else "Опубликовано расписание пересдач")
        report.import_id = record.id
        await db.commit()
        report.applied = True
    except Exception:
        await db.rollback()
        raise
    return report
