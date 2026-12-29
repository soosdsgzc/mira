from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select

from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import UsageEvent
from app.schemas.models import UsageCostConfigOut, UsageCountsOut, UsageOut
from app.services.audit import log_event


def current_month() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def estimate_cost_cny(
    settings: Settings,
    *,
    image_units: int = 0,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
) -> float:
    cost = (
        image_units * settings.cost_per_image_cny
        + (prompt_tokens / 1000.0) * settings.cost_per_1k_input_tokens_cny
        + (completion_tokens / 1000.0) * settings.cost_per_1k_output_tokens_cny
    )
    return round(max(0.0, cost), 6)


def record_usage(
    db: Database,
    settings: Settings,
    *,
    project_id: str | None,
    task_id: str | None,
    tool_name: str,
    provider: str,
    model: str | None,
    kind: str,
    image_units: int = 0,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
) -> float:
    cost = estimate_cost_cny(
        settings,
        image_units=image_units,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
    )
    with db.session() as s:
        s.add(
            UsageEvent(
                id=new_id(),
                project_id=project_id,
                task_id=task_id,
                tool_name=tool_name,
                provider=provider,
                model=model,
                kind=kind,
                image_units=max(0, int(image_units)),
                prompt_tokens=max(0, int(prompt_tokens)),
                completion_tokens=max(0, int(completion_tokens)),
                estimated_cost_cny=cost,
                created_at=now_iso(),
            )
        )
    return cost


def current_usage(db: Database, settings: Settings) -> UsageOut:
    month = current_month()
    with db.session() as s:
        rows = s.scalars(
            select(UsageEvent).where(UsageEvent.created_at.like(f"{month}%"))
        ).all()
    image_units = sum(int(r.image_units or 0) for r in rows)
    vlm_calls = sum(1 for r in rows if r.kind == "vlm")
    prompt_tokens = sum(int(r.prompt_tokens or 0) for r in rows)
    completion_tokens = sum(int(r.completion_tokens or 0) for r in rows)
    spent = round(sum(float(r.estimated_cost_cny or 0.0) for r in rows), 6)
    budget = round(float(settings.monthly_budget_cny), 2)
    exceeded = budget > 0 and spent >= budget
    remaining = max(0.0, round(budget - spent, 4)) if budget > 0 else 0.0
    note = (
        "费用为按配置单价估算的金额，实际以平台账单为准；"
        + ("已达月度估算上限，api 模式新模型调用将被拒绝（mock 模式不受限）" if exceeded else "未超月度估算上限")
    )
    return UsageOut(
        month=month,
        model_mode=settings.model_mode if settings.model_mode in {"mock", "local", "api"} else "mock",
        budget_cny=budget,
        spent_cny=round(spent, 4),
        remaining_cny=remaining,
        budget_exceeded=exceeded,
        counts=UsageCountsOut(
            image_units=image_units,
            vlm_calls=vlm_calls,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
        ),
        cost_config=UsageCostConfigOut(
            per_image_cny=settings.cost_per_image_cny,
            per_1k_input_tokens_cny=settings.cost_per_1k_input_tokens_cny,
            per_1k_output_tokens_cny=settings.cost_per_1k_output_tokens_cny,
        ),
        note=note,
    )


def check_budget(
    db: Database,
    settings: Settings,
    *,
    project_id: str | None = None,
    task_id: str | None = None,
    tool_name: str | None = None,
) -> None:
    if settings.model_mode != "api":
        return
    if settings.monthly_budget_cny <= 0:
        return
    usage = current_usage(db, settings)
    if usage.spent_cny >= usage.budget_cny:
        log_event(
            db,
            project_id=project_id,
            task_id=task_id,
            event_type="budget_blocked",
            tool_name=tool_name,
            action="budget_guard",
            decision="deny",
            summary="月度模型调用估算费用已达上限，拒绝新的模型调用",
            meta={
                "month": usage.month,
                "spent_cny": usage.spent_cny,
                "budget_cny": usage.budget_cny,
            },
        )
        raise AppError(
            402,
            "BUDGET_EXCEEDED",
            f"本月模型调用估算费用已达上限（上限 ¥{usage.budget_cny:.2f}，已用 ¥{usage.spent_cny:.2f}）；"
            "请调整 APP_MONTHLY_BUDGET_CNY 或切换 APP_MODEL_MODE=mock",
        )
