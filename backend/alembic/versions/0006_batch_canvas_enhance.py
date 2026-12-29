"""batch canvas enhancement: multi-style items and layout fields

Revision ID: 0006_batch_canvas_enhance
Revises: 0005_batch_automation
Create Date: 2026-12-24 00:00:06
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0006_batch_canvas_enhance"
down_revision = "0005_batch_automation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("batch_items", sa.Column("style_key", sa.String(length=32), nullable=True))
    op.add_column("batch_items", sa.Column("style_name", sa.String(length=120), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("batch_items") as batch:
        batch.drop_column("style_name")
        batch.drop_column("style_key")
