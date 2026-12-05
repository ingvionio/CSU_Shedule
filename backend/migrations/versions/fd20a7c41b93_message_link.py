"""Ссылка в сообщении: куда перейти из входящих (например, к ответу на обращение).

Revision ID: fd20a7c41b93
Revises: fd73a9c1e204
"""

from alembic import op
import sqlalchemy as sa

revision = "fd20a7c41b93"
down_revision = "fd73a9c1e204"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("messages", sa.Column("link", sa.String(200), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("messages") as batch:
        batch.drop_column("link")
