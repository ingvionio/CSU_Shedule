"""Архив сообщений и обращений."""

import sqlalchemy as sa
from alembic import op

revision = "fd73a9c1e204"
down_revision = "fc61d2a7e930"
branch_labels = None
depends_on = None

FIELDS = (
    ("messages", "archived"),
    ("message_recipients", "archived"),
    ("feedback_messages", "student_archived"),
    ("feedback_messages", "admin_archived"),
)


def upgrade() -> None:
    for table, name in FIELDS:
        op.add_column(table, sa.Column(name, sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    for table, name in reversed(FIELDS):
        op.drop_column(table, name)
