"""model usage and cost tracking

Revision ID: 0004_usage_events
Revises: 0003_canvas_state
Create Date: 2026-12-23 00:00:03
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_usage_events"
down_revision = "0003_canvas_state"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "usage_events",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("project_id", sa.String(length=32), nullable=True),
        sa.Column("task_id", sa.String(length=32), nullable=True),
        sa.Column("tool_name", sa.String(length=64), nullable=False),
        sa.Column("provider", sa.String(length=64), nullable=False),
        sa.Column("model", sa.String(length=128), nullable=True),
        sa.Column("kind", sa.String(length=24), nullable=False),
        sa.Column("image_units", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("estimated_cost_cny", sa.Float(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.String(length=32), nullable=False),
    )
    op.create_index("ix_usage_events_created_at", "usage_events", ["created_at"])
    op.create_index("ix_usage_events_project_id", "usage_events", ["project_id"])


def downgrade() -> None:
    op.drop_table("usage_events")
