import pytest
from openpyxl import Workbook
from sqlalchemy import func, select

from app.models import Group, Semester
from app.schemas.schedule import GroupOut
from app.services.group_names import display_name, group_key, official_name, parse_group_name, short_name
from app.services.groups import direction_of, existing_group_ids, find_group
from tests.test_weekly_import import weekly_book, weekly_db  # noqa: F401


@pytest.mark.parametrize("official,short,old", [
    ("ИТ1-ПИб-11", "ПИ-11", "ПИ 101"),
    ("ИТ1-ПрИб-12", "ПрИ-12", "ПрИ 102"),
    ("ИТ1-ПИм-11", "МПИ-11", "МПИ 101"),
    ("ИТ1-БИм-11", "МБИ-11", "МБИ 101"),
    ("ИТ1-ПрИм-11", "МПрИ-11", "МПрИ 101"),
    ("ИТ1-ИТм-11", "МИТ-11", "МИТ 101"),
    ("ИТ4-ПрИб-42", "ПрИ-42", "ПрИ 402"),
])
def test_aliases(official, short, old):
    key = parse_group_name(official)
    assert key is not None
    assert group_key(official) == group_key(short) == group_key(old) == key
    assert official_name(key) == official
    assert short_name(key) == short
    assert direction_of(official) == short.rsplit("-", 1)[0]
    for name in (official, short, old):
        for separator in ("", " ", "-", "–", "—"):
            assert group_key(name.lower().replace("-", separator).replace(" ", separator)) == key


def test_unknown_names_and_levels_stay_distinct():
    assert group_key("КБ-301") == group_key("кб 301") == "кб301"
    assert parse_group_name("КБ-301") is None
    assert parse_group_name("мусор") is None
    assert group_key("мусор") != group_key("ПИ-11")
    assert group_key("ИТ1-ПИб-11") == group_key("ПИ-11")
    assert group_key("ИТ1-ПИб-11") != group_key("ИТ1-ПИм-11")
    assert parse_group_name("ИТ2-ПИм-11") is None


@pytest.mark.parametrize("name,expected", [
    ("ИТ1-ПИм-11", "ИТ1-ПИм-11 (МПИ-11)"),
    ("ИТ1-ПрИб-12", "ИТ1-ПрИб-12 (ПрИ-12)"),
    ("ПИ 201", "ПИ 201"), ("МПИ 101", "МПИ 101"), ("КБ-301", "КБ-301"),
])
def test_display_name(name, expected):
    assert display_name(name) == expected
    assert GroupOut(id=1, name=name, course=1).model_dump()["display_name"] == expected


async def test_lookup_and_rename_prefer_official(weekly_db):
    async with weekly_db() as db:
        group = Group(name="МПИ 101", course=1, direction="МПИ")
        db.add(group)
        await db.commit()
        assert await existing_group_ids(db, ["ИТ1-ПИм-11", "МПИ-11"]) == {
            "ИТ1-ПИм-11": group.id, "МПИ-11": group.id,
        }
        assert group.name == "МПИ 101"
        assert await find_group(db, "ИТ1-ПИм-11") is group
        assert group.name == "ИТ1-ПИм-11"
        assert await find_group(db, "МПИ-11") is group
        assert group.name == "ИТ1-ПИм-11"


async def test_semester_import_reuses_alias(weekly_db, tmp_path):
    from app.services.importer import import_workbook

    async with weekly_db() as db:
        group = Group(name="ПИ-11", course=1, direction="ПИ")
        db.add(group)
        await db.commit()
        semester = await db.scalar(select(Semester))

        def book(name):
            workbook = Workbook()
            sheet = workbook.active
            sheet.merge_cells("C3:D3")
            sheet["C3"] = name
            sheet.merge_cells("A4:A5")
            sheet["A4"] = "ПОНЕДЕЛЬНИК"
            sheet.merge_cells("B4:B5")
            sheet["B4"] = 1
            sheet.merge_cells("C4:D4")
            sheet["C4"] = "МАТЕМАТИКА (ЛЕК.)"
            sheet.merge_cells("C5:D5")
            sheet["C5"] = "ИВАНОВ И.И., АУД. 101"
            path = tmp_path / "semester.xlsx"
            workbook.save(path)
            workbook.close()
            return str(path)

        report = await import_workbook(db, book("ИТ1-ПИб-11"), semester, file_name="test.xlsx")
        assert report.lessons_created == 1
        await db.refresh(group)
        assert group.name == "ИТ1-ПИб-11"
        report = await import_workbook(db, book("ПИ 101"), semester, file_name="test.xlsx")
        assert report.lessons_created == 1
        await db.refresh(group)
        assert group.name == "ИТ1-ПИб-11"
        assert await db.scalar(select(func.count()).select_from(Group)) == 1


async def test_weekly_import_reuses_official(weekly_db, weekly_book):
    from app.services.weekly_importer import import_weekly

    async with weekly_db() as db:
        group = Group(name="ИТ1-ПИм-11", course=1, direction="МПИ")
        db.add(group)
        await db.commit()
        semester = await db.scalar(select(Semester))
        report = await import_weekly(db, [str(weekly_book(group="МПИ 101"))], semester)
        await db.commit()
        await db.refresh(group)
        assert report.groups_created == 0
        assert group.name == "ИТ1-ПИм-11"
        assert await db.scalar(select(func.count()).select_from(Group)) == 1


@pytest.mark.parametrize("source", ["header", "filename"])
async def test_weekly_official_source_promotes_legacy_group(weekly_db, weekly_book, source):
    from app.services.weekly_importer import import_weekly
    from app.services.weekly_parser import parse_weekly_workbook

    path = weekly_book(name="ИТ1-ПИм-11.xlsx", group="ИТ1-ПИм-11" if source == "header" else None)
    parsed = parse_weekly_workbook(path)
    assert not parsed.errors
    assert parsed.group_name == "ИТ1-ПИм-11" and parsed.course == 1
    async with weekly_db() as db:
        group = Group(name="МПИ 101", course=1, direction="МПИ")
        db.add(group)
        await db.commit()
        semester = await db.scalar(select(Semester))
        report = await import_weekly(db, [str(path)], semester)
        await db.commit()
        await db.refresh(group)
        assert report.groups_created == 0 and report.lessons_created == 1
        assert group.name == "ИТ1-ПИм-11"
        assert await db.scalar(select(func.count()).select_from(Group)) == 1


@pytest.mark.parametrize("name,official", [("ПрИ 302", "ИТ3-ПрИб-32"), ("МПИ-11", "ИТ1-ПИм-11")])
def test_exam_matching(name, official):
    from app.services.exam_importer import _match_group, normalize_group

    group = Group(id=1, name=official, course=1)
    assert _match_group(name, {normalize_group(official): group}) is group


async def test_group_api_searches_all_spellings(weekly_db):
    from app.main import app
    from tests import asgi_client

    async with weekly_db() as db:
        group = Group(name="ИТ1-ПИм-11", course=1, direction="МПИ")
        db.add(group)
        db.add(Group(name="ИТ1-ПИб-11", course=1, direction="ПИ"))
        await db.commit()
        group_id = group.id
    async with asgi_client(app) as client:
        for query in ("ИТ1-ПИм-11", "МПИ-11", "мпи 101", "МПИ"):
            response = await client.get("/api/v1/groups", params={"q": query})
            assert response.status_code == 200
            assert [item["id"] for item in response.json()] == [group_id]
            assert response.json()[0]["display_name"] == "ИТ1-ПИм-11 (МПИ-11)"


@pytest.mark.parametrize("explicit,tag,stored", [
    ("ИТ1-ПИм-11", "ПИ-1", "МПИ 101"),
    ("ИТ1-ПИм-11", "ПИ-1", None),
    ("МПИ-11", "ПИ-1", None),
    (None, "ИТ1-ПИм-11", None),
    (None, "ИТ1-ПИм-11", "МПИ 101"),
])
async def test_login_resolves_and_creates_official_master(weekly_db, monkeypatch, explicit, tag, stored):
    from unittest.mock import AsyncMock
    from app.core.config import get_settings
    from app.services.moodle import authenticate_and_detect_student, MoodleClient

    monkeypatch.setattr(get_settings(), "moodle_mock", False)
    profile = f"<dt>Учебная группа</dt><dd>{explicit}</dd>" if explicit else ""
    monkeypatch.setattr(MoodleClient, "execute_login", AsyncMock(return_value=('', 'key')))
    monkeypatch.setattr(MoodleClient, "get_profile_info", AsyncMock(return_value=('Студент', '123', 'key', profile)))
    monkeypatch.setattr(MoodleClient, "get_enrolled_courses", AsyncMock(return_value=[{"fullname": f"Предмет ({tag})"}]))
    monkeypatch.setattr(MoodleClient, "touch_session", AsyncMock(return_value=7200))
    async with weekly_db() as db:
        db.add(Group(name="ИТ1-ПИб-11", course=1, direction="ПИ"))
        if stored:
            db.add(Group(name=stored, course=1, direction="МПИ"))
        await db.commit()
        result = await authenticate_and_detect_student(db, "user", "secret")
        assert result.group.name == "ИТ1-ПИм-11"
        assert result.group.direction == "МПИ"
        assert await db.scalar(select(func.count()).select_from(Group)) == 2


async def test_message_target_and_exam_names_are_formatted():
    from app.schemas.exam import ExamGroupOut
    from app.services.messages import target_title

    assert await target_title(None, {"type": "group", "group_ids": [1]}, {1: "ИТ1-ПИм-11"}) == "Группа ИТ1-ПИм-11 (МПИ-11)"
    group = Group(id=1, name="ИТ1-ПИм-11", course=1)
    assert ExamGroupOut.model_validate(group).model_dump()["name"] == group.display_name


def test_feedback_and_certificate_emails_include_both_names():
    from unittest.mock import Mock
    from app.models import FeedbackMessage, FeedbackRecipient
    from app.services.feedback import _enqueue_to_recipient, certificate_letter

    group = Group(name="ИТ1-ПИм-11", course=1)
    message = FeedbackMessage(id=1, group=group, kind="methodist", text="Вопрос", author_name="Студент",
                              recipient=FeedbackRecipient(title="Методист", emails=["staff@example.test"], is_active=True))
    outbox = _enqueue_to_recipient(Mock(), message)
    assert group.display_name in outbox[0].subject
    assert group.display_name in outbox[0].body
    subject, body = certificate_letter(message)
    assert group.display_name in subject and group.display_name in body


@pytest.mark.parametrize("apply", [False, True])
async def test_exam_import_promotes_official_name_only_when_applied(weekly_db, monkeypatch, apply):
    from datetime import date
    from app.services import exam_importer
    from app.services.exam_parser import ExamRow, ParsedExams

    parsed = ParsedExams(rows=[ExamRow(sheet="Сессия", row=1, date=date(2026, 12, 1), start_time=None,
                                     groups=["ИТ1-ПИм-11"], subject="Зачёт", teacher=None, room=None, note=None)])
    monkeypatch.setattr(exam_importer, "parse_workbook", lambda *args: parsed)
    async with weekly_db() as db:
        group = Group(name="МПИ 101", course=1, direction="МПИ")
        db.add(group)
        await db.commit()
        semester = await db.scalar(select(Semester))
        report = await exam_importer.import_workbook(db, b"book", semester, "retake", "file.xlsx", "admin", apply=apply)
        await db.refresh(group)
        assert report.applied is apply
        assert group.name == ("ИТ1-ПИм-11" if apply else "МПИ 101")
        assert report.mappings[0].group_name == "ИТ1-ПИм-11 (МПИ-11)"


@pytest.mark.parametrize("name", ["ИТ-ПрИб-12", "ИТ-ПРИб-12", "ит прИб 12", "ИТ1-ПРИБ-12", "ИТ1-ПрИб-12", "ПрИ-12", "ПРИ 102"])
def test_first_course_bachelor_any_spelling(name):
    assert parse_group_name(name) == ("ПрИ", "bachelor", 1, 2)
    assert parse_group_name("ИТ-ПИм-11") == ("ПИ", "master", 1, 1)
    assert parse_group_name("ИТ2-ПИб-11") is None


@pytest.mark.parametrize("current,incoming,expected", [
    ("ИТ1-ПрИб-11", "ИТ-ПРИб-11", "ИТ1-ПрИб-11"),
    ("ИТ1-ПрИб-11", "ПрИ-11", "ИТ1-ПрИб-11"),
    ("ИТ1-Пиб-11", "ИТ1-ПИб-11", "ИТ1-ПИб-11"),
    ("ИТ-ПИб-11", "ИТ1-ПИб-11", "ИТ1-ПИб-11"),
    ("ИТ1-ПИб-11", "ИТ1-ПИб-11", "ИТ1-ПИб-11"),
    ("ПИ 101", "ИТ-ПИб-11", "ИТ-ПИб-11"),
    ("ПИ 201", "ПИ-201", "ПИ-201"),
])
def test_preferred_name_keeps_canonical_official(current, incoming, expected):
    from app.services.group_names import preferred_name
    assert preferred_name(current, incoming) == expected


async def test_exam_import_matches_first_course_without_renaming(weekly_db, monkeypatch):
    from datetime import date
    from app.services import exam_importer
    from app.services.exam_parser import ExamRow, ParsedExams

    parsed = ParsedExams(rows=[ExamRow(sheet="1 курс ПрИ", row=1, date=date(2027, 1, 15), start_time=None,
                                     groups=["ИТ-ПРИб-12"], subject="Экзамен", teacher=None, room=None, note=None)])
    monkeypatch.setattr(exam_importer, "parse_workbook", lambda *args: parsed)
    async with weekly_db() as db:
        group = Group(name="ИТ1-ПрИб-12", course=1, direction="ПрИ")
        db.add(group)
        await db.commit()
        semester = await db.scalar(select(Semester))
        report = await exam_importer.import_workbook(db, b"book", semester, "retake", "file.xlsx", "admin", apply=True)
        await db.refresh(group)
        assert report.warnings == [] and report.events_count == 1
        assert group.name == "ИТ1-ПрИб-12"
        assert report.mappings[0].group_id == group.id
