"""brand kit for batch and suite exports

Revision ID: 0007_brand_kit
Revises: 0006_batch_canvas_enhance
Create Date: 2026-12-24 00:00:07
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0007_brand_kit"
down_revision = "0006_batch_canvas_enhance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "brand_kits",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("brand_name", sa.String(length=120), nullable=True),
        sa.Column("slogan", sa.String(length=160), nullable=True),
        sa.Column("primary_color", sa.String(length=7), nullable=False),
        sa.Column("text_color", sa.String(length=7), nullable=False),
        sa.Column("price_prefix", sa.String(length=8), nullable=False),
        sa.Column("font_family", sa.String(length=16), nullable=False),
        sa.Column("logo_relpath", sa.String(length=255), nullable=True),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("brand_kits")
