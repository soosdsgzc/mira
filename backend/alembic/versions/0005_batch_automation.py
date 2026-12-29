"""batch automation recipes, jobs and items

Revision ID: 0005_batch_automation
Revises: 0004_usage_events
Create Date: 2026-12-23 00:00:05
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0005_batch_automation"
down_revision = "0004_usage_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "batch_recipes",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("config", sa.JSON(), nullable=False),
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
    )
    op.create_index("ix_batch_recipes_created_at", "batch_recipes", ["created_at"])
    op.create_table(
        "batch_jobs",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("recipe_id", sa.String(length=32), nullable=False),
        sa.Column("recipe_name", sa.String(length=120), nullable=False),
        sa.Column("config", sa.JSON(), nullable=False),
        sa.Column("channels", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("confirmed", sa.Boolean(), nullable=False),
        sa.Column("estimated_cost_cny", sa.Float(), nullable=False),
        sa.Column("total_items", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("started_at", sa.String(length=32), nullable=True),
        sa.Column("finished_at", sa.String(length=32), nullable=True),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
    )
    op.create_index("ix_batch_jobs_recipe_id", "batch_jobs", ["recipe_id"])
    op.create_index("ix_batch_jobs_status", "batch_jobs", ["status"])
    op.create_index("ix_batch_jobs_created_at", "batch_jobs", ["created_at"])
    op.create_table(
        "batch_items",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("job_id", sa.String(length=32), sa.ForeignKey("batch_jobs.id"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("sku_id", sa.String(length=64), nullable=False),
        sa.Column("product_name", sa.String(length=120), nullable=True),
        sa.Column("selling_point", sa.String(length=160), nullable=True),
        sa.Column("price", sa.String(length=40), nullable=True),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("project_id", sa.String(length=32), nullable=False),
        sa.Column("task_id", sa.String(length=32), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("error_code", sa.String(length=64), nullable=True),
        sa.Column("error_message", sa.String(length=300), nullable=True),
        sa.Column("version_id", sa.String(length=32), nullable=True),
        sa.Column("exports", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
    )
    op.create_index("ix_batch_items_job_id", "batch_items", ["job_id"])
    op.create_index("ix_batch_items_project_id", "batch_items", ["project_id"])
    op.create_index("ix_batch_items_task_id", "batch_items", ["task_id"])


def downgrade() -> None:
    op.drop_table("batch_items")
    op.drop_table("batch_jobs")
    op.drop_table("batch_recipes")
