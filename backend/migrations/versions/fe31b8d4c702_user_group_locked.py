"""Группа студента, закреплённая вручную: вход через Moodle её не перезаписывает.

Revision ID: fe31b8d4c702
Revises: fd20a7c41b93
"""

from alembic import op
import sqlalchemy as sa

revision = "fe31b8d4c702"
down_revision = "fd20a7c41b93"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("group_locked", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.drop_column("group_locked")
