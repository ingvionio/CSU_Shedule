"""Чистый разбор сетки промежуточной аттестации: дата между строками события."""
from __future__ import annotations

import re
from datetime import date, datetime, time
from io import BytesIO

from openpyxl import load_workbook
from app.services.spreadsheet_archive import check_workbook
from openpyxl.cell.cell import Cell
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.worksheet.worksheet import Worksheet

from app.services.exam_parser import ExamRow, ExamSheet, ExamWarning, ParsedExams, _parts, _time, clean, original_values
from app.services.group_names import parse_group_name

_MONTHS = {name: number for number, name in enumerate(
    ("января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"), 1)}
_GROUP = re.compile(r"[A-Za-zА-Яа-яЁё]+(?:\s*[-–—−]\s*|\s+)\d+")
_DAY = re.compile(r"(\d{1,2})\s+([а-яё]+)(?:\s*\([^)]*\))?", re.I)
_YEAR = re.compile(r"(\d{4})\s*[-–—−]\s*(\d{4})\s+учебного\s+года", re.I)
_TYPES = {"консультация": "consultation", "экзамен": "exam", "зачёт": "credit", "зачет": "credit",
          "дифференцированный зачёт": "graded_credit", "дифференцированный зачет": "graded_credit",
          "диф. зачёт": "graded_credit", "диф. зачет": "graded_credit"}
_ABBREVIATIONS = {"ИТ", "ИС", "БД", "СУБД", "ОС", "ЭВМ", "ИИ", "ВКР", "БЖД", "1С", "UML", "SQL", "IT"}


def _subject(value: str) -> str:
    def word(match: re.Match[str]) -> str:
        text = match[0]
        if text.upper() in _ABBREVIATIONS or re.fullmatch(r"[A-Z][A-Z\d]*", text):
            return text.upper()
        if text.upper() == "ПО" and not value[match.end():].strip():
            return "ПО"
        return text.lower()
    text = re.sub(r"[\w]+", word, value)
    return text[:1].upper() + text[1:]


def _teacher(value: str) -> str | None:
    def word(match: re.Match[str]) -> str:
        text = match[0]
        return text.upper() if len(text) == 1 and value[match.end():].startswith(".") else text.capitalize()
    return re.sub(r"[A-Za-zА-Яа-яЁё]+", word, value) or None


def _is_group(text: str) -> bool:
    """Старые имена («ПИ-301», «ПрИ 302») и официальные 1 курса («ИТ1-ПрИб-11», «ИТ-ПРИб-11»)."""
    return bool(_GROUP.fullmatch(text) or parse_group_name(text))


def _detail_text(value: object) -> str:
    if isinstance(value, datetime):
        value = value.time()
    return value.strftime("%H:%M") if isinstance(value, time) else clean(value)


def _detail_lists(value: str) -> tuple[list[time], list[str], str]:
    """Время и аудитории по порядку, текст преподавателей — как в ячейке."""
    times: list[time] = []
    rooms: list[str] = []
    teachers = []
    for item in value.split(","):
        item = clean(item)
        if not item:
            continue
        # Черта разделяет варианты деталей, но остаётся в тексте преподавателей.
        teacher_parts = []
        only_teachers = True
        room_prefix = False
        for part in item.split("/"):
            part = clean(part)
            if not part:
                continue
            if re.fullmatch(r"\d{1,2}[:.]\d{2}", part):
                times.append(_time(part))
                room_prefix = False
                only_teachers = False
            elif match := re.match(r"^АУД\.?\s*(.*)$", part, re.I):
                room_prefix = True
                only_teachers = False
                if match[1]:
                    rooms.append(re.sub(r"(?<=\d)[A-Za-zА-Яа-яЁё]+", lambda m: m[0].lower(), match[1]))
            elif room_prefix and re.fullmatch(r"[\w-]+", part):
                rooms.append(re.sub(r"(?<=\d)[A-Za-zА-Яа-яЁё]+", lambda m: m[0].lower(), part))
                only_teachers = False
            else:
                teacher_parts.append(part)
                room_prefix = False
        if teacher_parts:
            teachers.append(item if only_teachers else "/ ".join(teacher_parts))
    return times, rooms, ", ".join(teachers)


def _details(value: str, *, subgroups: bool = False) -> tuple[time | None, str | None, str | None, bool]:
    times, rooms, teachers = _detail_lists(value)
    subgroups = subgroups or "/" in value
    ambiguous_time = subgroups and len(set(times)) > 1
    ambiguous_room = subgroups and len(set(rooms)) > 1
    return (times[-1] if times and not ambiguous_time else None,
            rooms[-1] if rooms and not ambiguous_room else None,
            _teacher(teachers), ambiguous_time or ambiguous_room)


def _pick(values: list, index: int, count: int):
    """Значение подгруппы: своё, если их столько же, сколько подгрупп, иначе общее."""
    if len(values) == count:
        return values[index]
    return values[0] if len(values) == 1 else None


def _subgroup_details(subject: str, detail_text: str, old_text: str) -> list[tuple] | None:
    """Ячейка «А/ Б» с деталями по подгруппам → по набору на подгруппу.

    Возвращает (дисциплина, преподаватель, время, аудитория, старое время, старая аудитория)
    или None, если подгрупп нет либо детали не раскладываются однозначно.
    """
    subjects = [clean(part) for part in subject.split("/") if clean(part)]
    times, rooms, teacher_text = _detail_lists(detail_text)
    teachers = [clean(part) for part in teacher_text.split("/") if clean(part)]
    if len(subjects) > 1:
        count = len(subjects)
    elif len(set(times)) > 1 or len(set(rooms)) > 1:
        count = max(len(times), len(rooms))
    else:
        return None
    if any(len(values) not in (0, 1, count) for values in (times, rooms, teachers)):
        return None
    old_times, old_rooms, _ = _detail_lists(old_text)
    result = []
    for index in range(count):
        title = subjects[index] if len(subjects) == count else subject
        teacher = _pick(teachers, index, count)
        result.append((_subject(title), _teacher(teacher) if teacher else None,
                       _pick(times, index, count), _pick(rooms, index, count),
                       _pick(old_times, index, count), _pick(old_rooms, index, count)))
    return result


def _old_detail_text(cell: Cell) -> str:
    if not isinstance(cell.value, CellRichText):
        return _detail_text(_parts(cell)[1])
    tokens: list[str] = []
    full, old = "", ""

    def append_token() -> None:
        if not clean(old):
            return
        # При зачёркивании только номера префикс аудитории остаётся общим.
        shared_prefix = re.match(r"^\s*АУД\.?", full, re.I) and not re.match(r"^\s*АУД\.?", old, re.I)
        tokens.append("АУД. " + old if shared_prefix else old)

    for fragment in cell.value:
        struck = cell.font.strike or (isinstance(fragment, TextBlock) and fragment.font.strike)
        for part in re.split(r"(,)", str(fragment)):
            if part == ",":
                append_token()
                full, old = "", ""
            else:
                full += part
                if struck:
                    old += part
    append_token()
    return ",".join(tokens)


def _date(value: object, years: tuple[int, int]) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    match = _DAY.fullmatch(clean(value))
    if not match or match[2].lower() not in _MONTHS:
        return None
    month = _MONTHS[match[2].lower()]
    try:
        return date(years[0] if month >= 9 else years[1], month, int(match[1]))
    except ValueError as error:
        raise ValueError("неверная дата") from error


def _parse_sheet(sheet: Worksheet, semester_start: date, result: ParsedExams) -> None:
    group_row = 0
    columns: dict[int, str] = {}
    for cells in sheet.iter_rows():
        columns = {cell.column: clean(_parts(cell)[0]) for cell in cells[1:]
                   if _is_group(clean(_parts(cell)[0]))}
        if columns:
            group_row = cells[0].row
            break
    years = None
    for cells in sheet.iter_rows(max_row=group_row - 1 if group_row else sheet.max_row):
        for cell in cells:
            if match := _YEAR.search(clean(cell.value)):
                years = (int(match[1]), int(match[2]))
                break
        if years:
            break
    if years is None:
        first = semester_start.year if semester_start.month >= 9 else semester_start.year - 1
        years = (first, first + 1)
        if columns:
            result.warnings.append(ExamWarning(sheet.title, group_row, "A", "",
                "Год в шапке не найден: использован активный семестр"))
    summary = ExamSheet(sheet.title, list(columns.values()), f"{years[0]}-{years[1]}")
    result.sheets.append(summary)
    if not columns:
        result.warnings.append(ExamWarning(sheet.title, 1, "A", "", "не разобрано: строка групп не найдена"))
        return
    events: dict[tuple, ExamRow] = {}
    for row_number in range(group_row + 1, sheet.max_row + 1):
        day_cell = sheet.cell(row_number, 1)
        current, old = _parts(day_cell)
        try:
            day, old_day = _date(current, years), _date(old, years)
        except ValueError as error:
            result.warnings.append(ExamWarning(sheet.title, row_number, "A", str(day_cell.value), f"не разобрано: {error}"))
            continue
        if day is None:
            if old_day:
                result.warnings.append(ExamWarning(sheet.title, row_number, "A", str(day_cell.value), "не разобрано: нет действующей даты"))
            continue
        for column, group in columns.items():
            cells = [sheet.cell(row_number + offset, column) for offset in (-1, 0, 1, 2)]
            parts = [_parts(cell) for cell in cells]
            if not any(clean(value) for pair in parts for value in pair):
                continue
            field_cell = cells[1]
            try:
                title_lines = []
                event_type = "other"
                for title_index, pair in enumerate(parts):
                    text = clean(pair[0])
                    match = re.search(r"\(([^()]*)\)\s*$", text)
                    if match and (code := _TYPES.get(clean(match[1]).lower())):
                        event_type = code
                        title_lines.append(text[:match.start()].strip())
                        break
                    title_lines.append(text)
                else:
                    result.warnings.append(ExamWarning(sheet.title, row_number, field_cell.column_letter,
                        str(field_cell.value or ""), "Вид события не найден: использован «Другое»"))
                    title_index = next((index for index, pair in enumerate(parts) if clean(pair[0])), 0)
                    title_lines = [clean(parts[title_index][0])]
                subject = _subject(clean(" ".join(title_lines)))
                if not subject or len(subject) > 300:
                    raise ValueError("нет дисциплины или название длиннее 300 символов")
                detail_cells = cells[title_index + 1:]
                field_cell = detail_cells[0] if detail_cells else cells[title_index]
                detail_text = ", ".join(text for cell in detail_cells if (text := _detail_text(_parts(cell)[0])))
                old_text = ", ".join(text for cell in detail_cells if (text := _old_detail_text(cell)))
                variants = _subgroup_details(clean(" ".join(title_lines)), detail_text, old_text)
                if variants is None:
                    start_time, room, teacher, ambiguous = _details(detail_text, subgroups="/" in subject)
                    old_time, old_room, _, old_ambiguous = _details(old_text, subgroups="/" in subject)
                    # Подгруппы не разложились по событиям однозначно — пусть методист проверит.
                    if ambiguous or old_ambiguous or "/" in subject:
                        result.warnings.append(ExamWarning(sheet.title, row_number, field_cell.column_letter,
                            detail_text, "две подгруппы в ячейке — проверьте время и аудиторию"))
                    variants = [(subject, teacher, start_time, room, old_time, old_room)]
                for subject, teacher, start_time, room, old_time, old_room in variants:
                    if any(len(text or "") > 200 for text in (room, old_room, teacher)):
                        raise ValueError("аудитория или преподаватель длиннее 200 символов")
                    original = original_values({"date": day, "start_time": start_time, "room": room},
                                               {"date": old_day, "start_time": old_time, "room": old_room})
                    key = (day, event_type, subject, teacher, start_time, room)
                    if key in events:
                        if group not in events[key].groups:
                            events[key].groups.append(group)
                        continue
                    events[key] = ExamRow(sheet.title, row_number, day, start_time, [group], subject, teacher, room,
                                          None, original=original, event_type=event_type,
                                          group_column=cells[1].column_letter)
            except ValueError as error:
                result.warnings.append(ExamWarning(sheet.title, row_number, field_cell.column_letter,
                                                   str(field_cell.value or ""), f"не разобрано: {error}"))
    summary.events_count = len(events)
    result.rows.extend(events.values())


def parse_workbook(payload: bytes, semester_start: date) -> ParsedExams:
    result = ParsedExams()
    check_workbook(payload)
    book = load_workbook(BytesIO(payload), rich_text=True, data_only=True)
    try:
        for sheet in book:
            _parse_sheet(sheet, semester_start, result)
    finally:
        book.close()
    return result
