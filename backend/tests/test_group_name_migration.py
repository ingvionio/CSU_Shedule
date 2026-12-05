from datetime import date, time
from importlib import import_module

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, select, text

from app.models import Base


def test_rename_merge_all_links_and_downgrade(tmp_path, monkeypatch):
    migration = import_module("migrations.versions.fd72e3b8f041_group_names")
    engine = create_engine(f"sqlite:///{tmp_path / 'aliases.db'}")
    tables = Base.metadata.tables
    try:
        with engine.begin() as db:
            db.execute(text("PRAGMA foreign_keys=ON"))
            Base.metadata.create_all(db)

            def insert(table, **values):
                db.execute(tables[table].insert().values(**values))

            insert("groups", id=1, name="МПИ 101", course=1, direction="МПИ", moodle_code="legacy")
            insert("groups", id=2, name="ИТ1-ПИм-11", course=1, direction="ПИ")
            insert("groups", id=3, name="МИТ 101", course=1, direction="МИТ")
            insert("groups", id=4, name="ПИ 201", course=2, direction="ПИ")
            insert("groups", id=5, name="МПИ-11", course=1, direction="МПИ")
            insert("semesters", id=1, title="Семестр", start_date=date(2026, 9, 1), end_date=date(2027, 1, 1), total_weeks=18)
            insert("users", id=1, full_name="Студент", group_id=1)
            insert("subjects", id=1, name="Математика")
            insert("lesson_types", code="lecture", name="Лекция")
            insert("lessons", id=1, semester_id=1, group_id=1, weekday=1, start_time=time(8), end_time=time(9, 30),
                   subject_id=1, lesson_type="lecture", valid_from=date(2026, 9, 1))
            insert("lesson_overrides", id=1, semester_id=1, group_id=1, lesson_id=1, kind="cancel", date=date(2026, 10, 5), batch_id="test")
            insert("group_homework", id=1, group_id=1, lesson_id=1, title="Задачи", body="Текст", created_by=1, updated_by=1)
            insert("group_editors", id=1, group_id=1, user_id=1, active=True, is_primary=True)
            insert("group_editors", id=2, group_id=2, user_id=1, active=False, is_primary=False)
            insert("personal_notes", id=1, user_id=1, occurrence_key="lesson:1:2026-10-05", group_id=1,
                   lesson_date=date(2026, 10, 5), subject="Математика", body="Заметка")
            insert("feedback_messages", id=1, group_id=1, kind="methodist", text="Вопрос")
            insert("messages", id=1, title="Сообщение", body="Текст", target={"type": "group", "group_ids": [1, 2, 5]})
            insert("message_recipients", id=1, message_id=1, user_id=1, group_id=1)
            insert("schedule_changes", id=1, group_id=1, source="override", action="created", text="Изменение")
            insert("exam_events", id=1, semester_id=1, kind="session", source="manual", date=date(2026, 12, 1), subject="Зачёт")
            insert("exam_event_groups", event_id=1, group_id=1)
            insert("exam_event_groups", event_id=1, group_id=2)
            insert("exam_event_groups", event_id=1, group_id=5)
            monkeypatch.setattr(migration, "op", Operations(MigrationContext.configure(db)))
            migration.upgrade()
            groups = {row.id: row for row in db.execute(select(tables["groups"]))}
            assert set(groups) == {2, 3, 4}
            assert groups[2].name == "ИТ1-ПИм-11" and groups[2].direction == "МПИ"
            assert groups[2].moodle_code == "legacy"
            assert groups[3].name == "ИТ1-ИТм-11"
            assert groups[4].name == "ПИ 201"
            for table in ("users", "lessons", "lesson_overrides", "group_homework", "group_editors", "personal_notes",
                          "feedback_messages", "message_recipients", "schedule_changes", "exam_event_groups"):
                assert db.execute(select(tables[table].c.group_id)).scalars().all() == [2], table
            editor = db.execute(select(tables["group_editors"])).one()
            assert editor.active and editor.is_primary
            assert db.execute(select(tables["messages"].c.target)).scalar_one()["group_ids"] == [2]
            assert db.execute(text("PRAGMA foreign_key_check")).all() == []
            migration.upgrade()
            assert set(db.execute(select(tables["groups"].c.id)).scalars()) == {2, 3, 4}
            migration.downgrade()
            names = set(db.execute(select(tables["groups"].c.name)).scalars())
            assert names == {"МПИ 101", "МИТ 101", "ПИ 201"}
            assert db.execute(select(tables["users"].c.group_id)).scalar_one() == 2
    finally:
        engine.dispose()


@pytest.mark.parametrize("names,expected_id,expected_name", [
    (["ПИ 101", "ИТ1-ПИб-11", "ПИ-11"], 2, "ИТ1-ПИб-11"),
    (["ПрИ 202", "ПрИ-22"], 1, "ПрИ 202"),
    (["МПИ-11", "МПИ 101"], 1, "ИТ1-ПИм-11"),
    (["КБ 301", "КБ-301"], 1, "КБ 301"),
])
def test_merge_duplicates_of_any_level_keeps_survivor_name(tmp_path, monkeypatch, names, expected_id, expected_name):
    migration = import_module("migrations.versions.fd72e3b8f041_group_names")
    engine = create_engine(f"sqlite:///{tmp_path / 'duplicates.db'}")
    tables = Base.metadata.tables
    try:
        with engine.begin() as db:
            db.execute(text("PRAGMA foreign_keys=ON"))
            Base.metadata.create_all(db)
            for group_id, name in reversed(list(enumerate(names, 1))):
                db.execute(tables["groups"].insert().values(id=group_id, name=name, course=1, direction="ПИ"))
                db.execute(tables["users"].insert().values(id=group_id, full_name="Студент", group_id=group_id))
            db.execute(tables["groups"].insert().values(id=10, name="БИ 301", course=3, direction="БИ"))
            monkeypatch.setattr(migration, "op", Operations(MigrationContext.configure(db)))

            migration.upgrade()

            assert dict(db.execute(select(tables["groups"].c.id, tables["groups"].c.name)).all()) == {
                expected_id: expected_name, 10: "БИ 301",
            }
            assert db.execute(select(tables["users"].c.group_id)).scalars().all() == [expected_id] * len(names)
            assert db.execute(text("PRAGMA foreign_key_check")).all() == []
            migration.upgrade()
            migration.downgrade()
            if not names[0].startswith("М"):
                assert db.execute(select(tables["groups"].c.name).where(
                    tables["groups"].c.id == expected_id,
                )).scalar_one() == expected_name
    finally:
        engine.dispose()


@pytest.mark.parametrize("editor_values,expected_primary", [
    ([(1, 1, True, True), (2, 2, True, True), (3, 3, True, True)], 3),
    ([(1, 1, True, True), (2, 2, True, True), (3, 3, True, False)], 1),
    ([(1, 1, True, True), (3, 1, False, False), (2, 2, True, False)], 1),
    ([(1, 1, True, False), (3, 1, False, False), (2, 2, True, False)], None),
])
def test_merge_editors_prefers_survivor_primary(tmp_path, monkeypatch, editor_values, expected_primary):
    migration = import_module("migrations.versions.fd72e3b8f041_group_names")
    engine = create_engine(f"sqlite:///{tmp_path / 'editors.db'}")
    tables = Base.metadata.tables
    try:
        with engine.begin() as db:
            db.execute(text("PRAGMA foreign_keys=ON"))
            Base.metadata.create_all(db)
            for group_id, name in enumerate(["МПИ 101", "МПИ-11", "ИТ1-ПИм-11"], 1):
                db.execute(tables["groups"].insert().values(id=group_id, name=name, course=1, direction="МПИ"))
                db.execute(tables["users"].insert().values(id=group_id, full_name="Редактор", group_id=group_id))
            for group_id, user_id, active, is_primary in editor_values:
                db.execute(tables["group_editors"].insert().values(
                    group_id=group_id, user_id=user_id, active=active, is_primary=is_primary,
                ))
            monkeypatch.setattr(migration, "op", Operations(MigrationContext.configure(db)))

            migration.upgrade()

            editors = db.execute(select(tables["group_editors"])).mappings().all()
            assert {editor["group_id"] for editor in editors} == {3}
            assert {editor["user_id"] for editor in editors} == {values[1] for values in editor_values}
            assert all(editor["active"] for editor in editors)
            assert [editor["user_id"] for editor in editors if editor["is_primary"]] == (
                [] if expected_primary is None else [expected_primary]
            )
            migration.upgrade()
            assert db.execute(select(tables["group_editors"].c.user_id).where(
                tables["group_editors"].c.is_primary.is_(True),
            )).scalars().all() == ([] if expected_primary is None else [expected_primary])
            assert db.execute(text("PRAGMA foreign_key_check")).all() == []
    finally:
        engine.dispose()
