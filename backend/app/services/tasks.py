from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.config import Settings
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import Task, TaskStep
from app.schemas.models import (
    ComplianceTaskPayload,
    PipelinePayload,
    TaskCreate,
    TaskListOut,
    TaskOut,
    StepOut,
)
from app.services.audit import log_audit, log_event
from app.services.knowledge import get_channel
from app.services.projects import (
    get_asset_row,
    get_project_row,
    get_version_row,
)
from app.services.tools import parse_payload
from app.services.usage import check_budget

PRIORITY_MAP: dict[str, int] = {"P0": 0, "P1": 1, "P2": 2}
PRIORITY_LABEL: dict[int, str] = {0: "P0", 1: "P1", 2: "P2"}
TERMINAL_TASK_STATUSES = {"succeeded", "failed", "canceled"}


def _step_out(step: TaskStep) -> StepOut:
    return StepOut(
        id=step.id,
        step_index=step.step_index,
        step_name=step.step_name,
        tool_name=step.tool_name,
        status=step.status,
        input=step.input,
        output=step.output,
        error_code=step.error_code,
        error_message=step.error_message,
        started_at=step.started_at,
        finished_at=step.finished_at,
    )


def task_to_out(task: Task, steps: list[TaskStep]) -> TaskOut:
    ordered = sorted(steps, key=lambda x: x.step_index)
    return TaskOut(
        id=task.id,
        project_id=task.project_id,
        type=task.type,
        priority=PRIORITY_LABEL.get(task.priority, str(task.priority)),
        status=task.status,
        progress=round(float(task.progress or 0.0), 4),
        payload=task.payload or {},
        result=task.result,
        error_code=task.error_code,
        error_message=task.error_message,
        degradation_level=int(getattr(task, "degradation_level", 0) or 0),
        pause_requested=bool(task.pause_requested),
        cancel_requested=bool(task.cancel_requested),
        retry_count=int(task.retry_count or 0),
        created_at=task.created_at,
        started_at=task.started_at,
        finished_at=task.finished_at,
        updated_at=task.updated_at,
        steps=[_step_out(step) for step in ordered],
    )


def _task_steps(session: Session, task_id: str) -> list[TaskStep]:
    return list(
        session.scalars(
            select(TaskStep).where(TaskStep.task_id == task_id).order_by(TaskStep.step_index.asc())
        ).all()
    )


def _validate_refs(session: Session, project_id: str, task_type: str, parsed: Any) -> None:
    if task_type in {"pipeline", "analyze_product_image", "extract_product_mask", "generate_product_image"}:
        get_asset_row(session, project_id, parsed.asset_id)
        reference_id = getattr(parsed, "reference_asset_id", None)
        if reference_id:
            get_asset_row(session, project_id, reference_id)
    elif task_type in {"relight_image", "upscale_image"}:
        get_version_row(session, project_id, parsed.version_id)
    elif task_type == "check_compliance":
        if parsed.version_id:
            get_version_row(session, project_id, parsed.version_id)


def _build_step_specs(task_type: str, parsed: Any) -> list[tuple[str, str, dict[str, Any]]]:
    if task_type == "pipeline":
        assert isinstance(parsed, PipelinePayload)
        steps: list[tuple[str, str, dict[str, Any]]] = [
            (
                "analyze_product_image",
                "analyze_product_image",
                {"asset_id": parsed.asset_id, "scene_description": parsed.scene_description},
            ),
            ("extract_product_mask", "extract_product_mask", {"asset_id": parsed.asset_id}),
            (
                "generate_product_image",
                "generate_product_image",
                {
                    "asset_id": parsed.asset_id,
                    "reference_asset_id": parsed.reference_asset_id,
                    "prompt": parsed.prompt,
                    "mode": parsed.mode,
                    "seed": parsed.seed,
                },
            ),
            (
                "relight_image",
                "relight_image",
                {
                    "light_direction": parsed.relight_direction,
                    "intensity": parsed.relight_intensity,
                },
            ),
            ("upscale_image", "upscale_image", {"target": parsed.upscale_target}),
            (
                "check_compliance",
                "check_compliance",
                {"extra_texts": list(parsed.extra_texts)},
            ),
        ]
        if parsed.export is not None:
            for channel_key in parsed.export.channels:
                steps.append(
                    (
                        f"export_image[{channel_key}]",
                        "export_image",
                        {
                            "channel_key": channel_key,
                            "confirmed": True,
                            "confirm_overwrite": parsed.export.overwrite,
                            "texts": list(parsed.extra_texts),
                        },
                    )
                )
        return steps
    return [(task_type, task_type, parsed.model_dump(mode="json"))]


def create_task(
    db: Database, project_id: str, req: TaskCreate, settings: Settings | None = None,
    *, session: Session | None = None,
) -> TaskOut:
    parsed = parse_payload(req.type, req.payload)
    if req.type == "pipeline" and isinstance(parsed, PipelinePayload) and parsed.export is not None:
        if not parsed.export.channels:
            raise AppError(422, "VALIDATION_ERROR", "导出渠道不能为空")
        seen: set[str] = set()
        deduped: list[str] = []
        for channel_key in parsed.export.channels:
            spec = get_channel(channel_key)
            if spec.key not in seen:
                seen.add(spec.key)
                deduped.append(spec.key)
        parsed.export.channels = deduped
        if not parsed.export.confirmed:
            with db.session(session) as s:
                get_project_row(s, project_id)
            log_event(
                db,
                project_id=project_id,
                event_type="permission_decision",
                tool_name="export_image",
                action="pipeline_export",
                decision="ask",
                summary="流水线导出需要用户确认",
                meta={"channels": deduped},
            )
            raise AppError(409, "CONFIRMATION_REQUIRED", "导出前需要用户确认（export.confirmed=true）")
    task_payload = parsed.model_dump(mode="json")
    step_specs = _build_step_specs(req.type, parsed)
    if settings is not None:
        with db.session(session) as s:
            get_project_row(s, project_id)
        check_budget(db, settings, project_id=project_id, tool_name=req.type)
    task_id = new_id()
    now = now_iso()
    with db.session(session) as s:
        get_project_row(s, project_id)
        _validate_refs(s, project_id, req.type, parsed)
        task = Task(
            id=task_id,
            project_id=project_id,
            type=req.type,
            priority=PRIORITY_MAP[req.priority],
            status="queued",
            progress=0.0,
            payload=task_payload,
            result=None,
            error_code=None,
            error_message=None,
            degradation_level=0,
            pause_requested=False,
            cancel_requested=False,
            retry_count=0,
            created_at=now,
            started_at=None,
            finished_at=None,
            updated_at=now,
        )
        s.add(task)
        s.flush()
        step_rows: list[TaskStep] = []
        for index, (step_name, tool_name, step_input) in enumerate(step_specs):
            step = TaskStep(
                id=new_id(),
                task_id=task_id,
                step_index=index,
                step_name=step_name,
                tool_name=tool_name,
                status="pending",
                input=step_input,
                output=None,
                error_code=None,
                error_message=None,
                started_at=None,
                finished_at=None,
            )
            s.add(step)
            step_rows.append(step)
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            task_id=task_id,
            event_type="task_created",
            action="create_task",
            decision="allow",
            summary=f"提交任务：{req.type}（{req.priority}，{len(step_rows)} 步）",
            meta={
                "type": req.type,
                "priority": req.priority,
                "step_count": len(step_rows),
            },
        )
        return task_to_out(task, step_rows)


def get_task(db: Database, task_id: str) -> TaskOut:
    with db.session() as s:
        task = s.get(Task, task_id)
        if task is None:
            raise AppError(404, "TASK_NOT_FOUND", "任务不存在")
        steps = _task_steps(s, task_id)
        return task_to_out(task, steps)


def list_tasks(db: Database, project_id: str, status: str | None = None) -> TaskListOut:
    with db.session() as s:
        get_project_row(s, project_id)
        stmt = select(Task).where(Task.project_id == project_id)
        if status:
            stmt = stmt.where(Task.status == status)
        stmt = stmt.order_by(Task.created_at.desc(), Task.id.desc())
        tasks = s.scalars(stmt).all()
        items = [task_to_out(task, _task_steps(s, task.id)) for task in tasks]
    return TaskListOut(items=items)


def _get_task_and_steps(session: Session, task_id: str) -> tuple[Task, list[TaskStep]]:
    task = session.get(Task, task_id)
    if task is None:
        raise AppError(404, "TASK_NOT_FOUND", "任务不存在")
    return task, _task_steps(session, task_id)


def pause_task(db: Database, task_id: str) -> TaskOut:
    with db.session() as s:
        task, steps = _get_task_and_steps(s, task_id)
        now = now_iso()
        if task.status == "queued":
            task.status = "paused"
            task.pause_requested = False
            task.updated_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="pause",
                decision="allow",
                summary="任务已暂停",
            )
        elif task.status == "running":
            task.pause_requested = True
            task.updated_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="pause_requested",
                decision="allow",
                summary="已请求暂停（当前步骤结束后生效）",
            )
        elif task.status == "paused":
            pass
        else:
            raise AppError(409, "INVALID_STATE", f"任务状态为 {task.status}，不能暂停")
        s.flush()
        return task_to_out(task, steps)


def resume_task(db: Database, task_id: str) -> TaskOut:
    with db.session() as s:
        task, steps = _get_task_and_steps(s, task_id)
        now = now_iso()
        if task.status == "paused":
            task.status = "queued"
            task.pause_requested = False
            task.updated_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="resume",
                decision="allow",
                summary="任务已恢复排队，从下一个未完成步骤继续",
            )
        elif task.status in {"queued", "running"}:
            pass
        else:
            raise AppError(409, "INVALID_STATE", f"任务状态为 {task.status}，不能恢复")
        s.flush()
        return task_to_out(task, steps)


def cancel_task(db: Database, task_id: str) -> TaskOut:
    with db.session() as s:
        task, steps = _get_task_and_steps(s, task_id)
        now = now_iso()
        if task.status in {"queued", "paused"}:
            task.status = "canceled"
            task.cancel_requested = True
            task.finished_at = now
            task.updated_at = now
            for step in steps:
                if step.status in {"pending", "running"}:
                    step.status = "skipped"
                    step.finished_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="cancel",
                decision="allow",
                summary="任务已取消",
            )
        elif task.status == "running":
            task.status = "canceling"
            task.cancel_requested = True
            task.updated_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="cancel_requested",
                decision="allow",
                summary="已请求取消（当前步骤结束后释放）",
            )
        elif task.status in {"canceling", "canceled"}:
            pass
        else:
            raise AppError(409, "INVALID_STATE", f"任务状态为 {task.status}，不能取消")
        s.flush()
        return task_to_out(task, steps)


def retry_task(db: Database, task_id: str) -> TaskOut:
    with db.session() as s:
        task, steps = _get_task_and_steps(s, task_id)
        if task.status != "failed":
            raise AppError(409, "INVALID_STATE", f"只有失败任务可以重试（当前 {task.status}）")
        now = now_iso()
        for step in steps:
            if step.status in {"failed", "skipped"}:
                step.status = "pending"
                step.output = None
                step.error_code = None
                step.error_message = None
                step.started_at = None
                step.finished_at = None
        task.status = "queued"
        task.error_code = None
        task.error_message = None
        task.degradation_level = 0
        task.finished_at = None
        task.cancel_requested = False
        task.pause_requested = False
        task.retry_count = int(task.retry_count or 0) + 1
        task.progress = round(
            sum(1 for x in steps if x.status == "succeeded") / max(1, len(steps)), 4
        )
        task.updated_at = now
        log_audit(
            s,
            project_id=task.project_id,
            task_id=task.id,
            event_type="task_state",
            action="retry",
            decision="allow",
            summary="失败任务已重试排队",
            meta={"retry_count": task.retry_count},
        )
        s.flush()
        return task_to_out(task, steps)


def recover_incomplete_tasks(db: Database) -> int:
    """启动时恢复：running → queued（从下一个 pending 步骤续跑）；canceling → canceled。"""
    recovered = 0
    with db.session() as s:
        tasks = s.scalars(select(Task).where(Task.status.in_(["running", "canceling"]))).all()
        now = now_iso()
        for task in tasks:
            steps = _task_steps(s, task.id)
            if task.status == "canceling":
                task.status = "canceled"
                task.cancel_requested = True
                task.finished_at = now
                task.updated_at = now
                for step in steps:
                    if step.status in {"pending", "running"}:
                        step.status = "skipped"
                        step.finished_at = now
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="recover_cancel",
                    decision="allow",
                    summary="重启恢复：取消中的任务标记为已取消",
                )
            else:
                task.status = "queued"
                task.pause_requested = False
                task.cancel_requested = False
                task.updated_at = now
                for step in steps:
                    if step.status == "running":
                        step.status = "pending"
                        step.started_at = None
                        step.error_code = None
                        step.error_message = None
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="recover_requeue",
                    decision="allow",
                    summary="重启恢复：未完成任务重新排队，从下一个未完成步骤继续",
                )
            recovered += 1
        # 清理异常残留的 running 步骤
        orphan_running = s.scalars(
            select(TaskStep).where(TaskStep.status == "running")
        ).all()
        task_ids = {t.id for t in tasks}
        for step in orphan_running:
            if step.task_id not in task_ids:
                task = s.get(Task, step.task_id)
                if task is None or task.status not in {"running", "canceling"}:
                    step.status = "pending"
                    step.started_at = None
    return recovered
