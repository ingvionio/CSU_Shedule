"""Структурированные данные новых уведомлений о расписании."""

import sqlalchemy as sa
from alembic import op

revision = "981be56af462"
down_revision = "fd72e3b8f041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("schedule_changes", sa.Column("detail", sa.JSON(), nullable=True))
    op.add_column("messages", sa.Column("schedule_update", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "schedule_update")
    op.drop_column("schedule_changes", "detail")
