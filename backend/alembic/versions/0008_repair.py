"""local original-image repair previews and confirmed records

Revision ID: 0008_repair
Revises: 0007_brand_kit
Create Date: 2026-12-26 22:30:00
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0008_repair"
down_revision = "0007_brand_kit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "repair_previews",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("project_id", sa.String(length=32), sa.ForeignKey("projects.id"), nullable=False),
        sa.Column("target_version_id", sa.String(length=32), nullable=True),
        sa.Column("target_asset_id", sa.String(length=32), nullable=True),
        sa.Column("reference_asset_id", sa.String(length=32), nullable=False),
        sa.Column("params", sa.JSON(), nullable=False),
        sa.Column("params_hash", sa.String(length=64), nullable=False),
        sa.Column("preview_relpath", sa.String(length=500), nullable=False),
        sa.Column("output_sha256", sa.String(length=64), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("target_sha256", sa.String(length=64), nullable=False),
        sa.Column("reference_sha256", sa.String(length=64), nullable=False),
        sa.Column("base_current_version_id", sa.String(length=32), nullable=True),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("expires_at", sa.String(length=32), nullable=False),
    )
    op.create_index("ix_repair_previews_project_id", "repair_previews", ["project_id"])
    op.create_table(
        "repair_records",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("project_id", sa.String(length=32), sa.ForeignKey("projects.id"), nullable=False),
        sa.Column("request_id", sa.String(length=32), nullable=False),
        sa.Column("preview_id", sa.String(length=32), nullable=False),
        sa.Column("params_hash", sa.String(length=64), nullable=False),
        sa.Column("version_id", sa.String(length=32), nullable=False),
        sa.Column("target_version_id", sa.String(length=32), nullable=True),
        sa.Column("target_asset_id", sa.String(length=32), nullable=True),
        sa.Column("reference_asset_id", sa.String(length=32), nullable=False),
        sa.Column("params", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.UniqueConstraint("project_id", "request_id", name="uq_repair_request"),
    )
    op.create_index("ix_repair_records_project_id", "repair_records", ["project_id"])


def downgrade() -> None:
    op.drop_index("ix_repair_records_project_id", table_name="repair_records")
    op.drop_table("repair_records")
    op.drop_index("ix_repair_previews_project_id", table_name="repair_previews")
    op.drop_table("repair_previews")
