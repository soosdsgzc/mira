"""versioning current pointer and degradation level

Revision ID: 0002_versioning_and_degradation
Revises: 0001_initial
Create Date: 2026-12-23 00:00:01
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0002_versioning_and_degradation"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.add_column(sa.Column("current_version_id", sa.String(length=32), nullable=True))
    with op.batch_alter_table("tasks") as batch:
        batch.add_column(
            sa.Column("degradation_level", sa.Integer(), nullable=False, server_default="0")
        )


def downgrade() -> None:
    with op.batch_alter_table("tasks") as batch:
        batch.drop_column("degradation_level")
    with op.batch_alter_table("projects") as batch:
        batch.drop_column("current_version_id")
