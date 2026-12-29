"""canvas state autosave table

Revision ID: 0003_canvas_state
Revises: 0002_versioning_and_degradation
Create Date: 2026-12-23 00:00:02
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0003_canvas_state"
down_revision = "0002_versioning_and_degradation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "canvas_states",
        sa.Column("project_id", sa.String(length=32), sa.ForeignKey("projects.id"), primary_key=True),
        sa.Column("schema_version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("canvas_states")
