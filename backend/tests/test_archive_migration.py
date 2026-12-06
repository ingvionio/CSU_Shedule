from importlib import import_module
from io import StringIO

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text


def test_archive_defaults_keep_existing_records_in_primary_lists(tmp_path, monkeypatch):
    migration = import_module("migrations.versions.fd73a9c1e204_archives")
    engine = create_engine(f"sqlite:///{tmp_path / 'archive.db'}")
    tables = {
        "messages": ("archived",),
        "message_recipients": ("archived",),
        "feedback_messages": ("student_archived", "admin_archived"),
    }
    try:
        with engine.begin() as connection:
            for table in tables:
                connection.execute(text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, body TEXT)"))
                connection.execute(text(f"INSERT INTO {table} VALUES (1, 'существующая запись')"))
            monkeypatch.setattr(migration, "op", Operations(MigrationContext.configure(connection)))
            migration.upgrade()
            for table, columns in tables.items():
                row = connection.execute(text(f"SELECT id, body, {', '.join(columns)} FROM {table}")).one()
                assert tuple(row) == (1, "существующая запись", *((0,) * len(columns)))
            migration.downgrade()
            for table in tables:
                assert {column["name"] for column in inspect(connection).get_columns(table)} == {"id", "body"}
                assert connection.execute(text(f"SELECT body FROM {table}")).scalar_one() == "существующая запись"
    finally:
        engine.dispose()


def test_archive_postgres_sql(monkeypatch):
    migration = import_module("migrations.versions.fd73a9c1e204_archives")
    output = StringIO()
    context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
    monkeypatch.setattr(migration, "op", Operations(context))
    migration.upgrade()
    migration.downgrade()
    sql = output.getvalue()
    assert migration.down_revision == "fc61d2a7e930"
    assert sql.count("BOOLEAN DEFAULT false NOT NULL") == 4
    assert sql.count("DROP COLUMN") == 4
