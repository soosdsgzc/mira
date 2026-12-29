from __future__ import annotations

import threading
from typing import Any

from sqlalchemy import select

from app.core.config import Settings
from app.core.errors import AppError
from app.core.logging import get_logger
from app.core.timeutil import now_iso
from app.models.db import Database
from app.models.entities import Task, TaskStep
from app.services.audit import log_audit
from app.services.model_adapter import ModelAdapter, MockModelAdapter
from app.services.tools import ToolContext, execute_tool

logger = get_logger("scheduler")


class TaskScheduler:
    """单 Worker 优先级任务调度器：每个 run_once 在步骤边界处理一个步骤/状态迁移。"""

    def __init__(self, settings: Settings, db: Database, adapter: ModelAdapter | None = None):
        self.settings = settings
        self.db = db
        self.adapter = adapter or MockModelAdapter(settings)
        self.tool_ctx = ToolContext(settings=settings, db=db, adapter=self.adapter)
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._run_lock = threading.Lock()

    # ---------- 生命周期 ----------
    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="task-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=5.0)

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                did = self.run_once()
            except Exception as exc:  # pragma: no cover - 防守：不让线程死掉
                logger.error("scheduler loop error: %s", type(exc).__name__)
                did = False
            if not did:
                self._stop_event.wait(max(0.005, self.settings.scheduler_poll_ms / 1000.0))

    def drain(self, max_cycles: int = 20000) -> int:
        """同步驱动调度器直到没有可处理步骤（测试/恢复脚本用）。"""
        cycles = 0
        while cycles < max_cycles:
            if not self.run_once():
                break
            cycles += 1
        return cycles

    # ---------- 单步调度 ----------
    def run_once(self) -> bool:
        with self._run_lock:
            work = self._claim_next()
            if work is None:
                self._advance_batches()
                return False
            if work == "transition_only":
                self._advance_batches()
                return True
            task_id, project_id, step_id, tool_name, task_type, input_snapshot, payload_snapshot = work
            try:
                output = execute_tool(
                    self.tool_ctx,
                    task_id=task_id,
                    step_id=step_id,
                    project_id=project_id,
                    tool_name=tool_name,
                    input_data=input_snapshot,
                    task_payload=payload_snapshot,
                )
            except AppError as exc:
                self._finish_failure(task_id, step_id, exc.code, exc.message)
                self._advance_batches()
                return True
            except Exception as exc:
                logger.error("tool %s failed: %s", tool_name, type(exc).__name__)
                self._finish_failure(task_id, step_id, "INTERNAL_ERROR", "任务步骤执行失败，请稍后重试")
                self._advance_batches()
                return True
            self._finish_success(task_id, step_id, tool_name, task_type, output)
            self._advance_batches()
            return True

    def _advance_batches(self) -> None:
        """批量任务联动：任务成功后执行合规与批量导出、刷新批量状态（无批量时开销很小）。"""
        try:
            from app.services.batch import advance_batch_jobs

            advance_batch_jobs(self.db, self.settings)
        except Exception as exc:  # pragma: no cover - 防守：不让调度线程停止
            logger.error("batch advance error: %s", type(exc).__name__)

    def _claim_next(self) -> Any:
        with self.db.session() as s:
            now = now_iso()
            # 1) 处理取消中的任务（步骤边界取消）
            canceling = s.scalars(
                select(Task)
                .where(Task.status == "canceling")
                .order_by(Task.updated_at.asc(), Task.id.asc())
            ).first()
            if canceling is not None:
                canceling.status = "canceled"
                canceling.cancel_requested = True
                canceling.finished_at = now
                canceling.updated_at = now
                for step in s.scalars(
                    select(TaskStep).where(TaskStep.task_id == canceling.id)
                ).all():
                    if step.status in {"pending", "running"}:
                        step.status = "skipped"
                        step.finished_at = now
                log_audit(
                    s,
                    project_id=canceling.project_id,
                    task_id=canceling.id,
                    event_type="task_state",
                    action="cancel",
                    decision="allow",
                    summary="任务已取消（步骤边界）",
                )
                return "transition_only"

            # 2) 选队列中优先级最高者；若已有运行中的低优先级任务则降回 queued（单张边界抢占）
            candidates = s.scalars(
                select(Task)
                .where(Task.status.in_(["queued", "running"]))
                .order_by(Task.priority.asc(), Task.created_at.asc(), Task.id.asc())
            ).all()
            if not candidates:
                return None
            selected = candidates[0]
            for other in candidates:
                if other.status == "running" and other.id != selected.id:
                    other.status = "queued"
                    other.updated_at = now
                    log_audit(
                        s,
                        project_id=other.project_id,
                        task_id=other.id,
                        event_type="task_state",
                        action="preempt",
                        decision="allow",
                        summary="被更高优先级任务抢占，回到队列（单张边界）",
                    )

            if selected.pause_requested:
                selected.status = "paused"
                selected.pause_requested = False
                selected.updated_at = now
                log_audit(
                    s,
                    project_id=selected.project_id,
                    task_id=selected.id,
                    event_type="task_state",
                    action="pause",
                    decision="allow",
                    summary="任务已暂停（步骤边界）",
                )
                return "transition_only"

            if selected.status == "queued":
                selected.status = "running"
                selected.started_at = selected.started_at or now
                selected.pause_requested = False
                selected.updated_at = now
                log_audit(
                    s,
                    project_id=selected.project_id,
                    task_id=selected.id,
                    event_type="task_state",
                    action="start",
                    decision="allow",
                    summary="任务开始执行",
                )

            steps = list(
                s.scalars(
                    select(TaskStep)
                    .where(TaskStep.task_id == selected.id)
                    .order_by(TaskStep.step_index.asc())
                ).all()
            )
            pending = [step for step in steps if step.status == "pending"]
            if not pending:
                selected.status = "succeeded"
                selected.progress = 1.0
                selected.finished_at = now
                selected.updated_at = now
                selected.result = selected.result or {"completed": True}
                log_audit(
                    s,
                    project_id=selected.project_id,
                    task_id=selected.id,
                    event_type="task_state",
                    action="succeed",
                    decision="allow",
                    summary="任务完成",
                )
                return "transition_only"
            step = pending[0]
            step.status = "running"
            step.started_at = now
            succeeded = sum(1 for item in steps if item.status == "succeeded")
            selected.progress = round(succeeded / max(1, len(steps)), 4)
            selected.updated_at = now
            return (
                selected.id,
                selected.project_id,
                step.id,
                step.tool_name,
                selected.type,
                dict(step.input or {}),
                dict(selected.payload or {}),
            )

    def _finish_success(
        self,
        task_id: str,
        step_id: str,
        tool_name: str,
        task_type: str,
        output: dict[str, Any],
    ) -> None:
        with self.db.session() as s:
            task = s.get(Task, task_id)
            step = s.get(TaskStep, step_id)
            if task is None or step is None:
                return
            now = now_iso()
            steps = list(
                s.scalars(
                    select(TaskStep)
                    .where(TaskStep.task_id == task_id)
                    .order_by(TaskStep.step_index.asc())
                ).all()
            )
            # 运行中收到取消请求：当前步骤结果保留，任务在步骤边界取消
            if task.status == "canceling":
                step.status = "succeeded"
                step.output = output
                step.finished_at = now
                task.status = "canceled"
                task.cancel_requested = True
                task.finished_at = now
                task.updated_at = now
                for item in steps:
                    if item.status == "pending":
                        item.status = "skipped"
                        item.finished_at = now
                succeeded = sum(1 for item in steps if item.status == "succeeded")
                task.progress = round(succeeded / max(1, len(steps)), 4)
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="cancel",
                    decision="allow",
                    summary="任务已取消（当前步骤完成并保留产物）",
                )
                return

            step.status = "succeeded"
            step.output = output
            step.error_code = None
            step.error_message = None
            step.finished_at = now
            succeeded = sum(1 for item in steps if item.status == "succeeded")
            task.progress = round(succeeded / max(1, len(steps)), 4)
            task.updated_at = now
            step_level = 0
            if isinstance(output, dict):
                try:
                    step_level = int(
                        output.get("degradation_level")
                        or (output.get("meta") or {}).get("degradation_level")
                        or 0
                    )
                except (TypeError, ValueError):
                    step_level = 0
            if step_level > int(task.degradation_level or 0):
                task.degradation_level = min(3, max(0, step_level))

            # 运行中收到暂停请求：当前步骤结果保留，任务在步骤边界暂停
            if task.pause_requested:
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
                    summary="任务已暂停（步骤边界）",
                )
                return

            # 流水线合规门禁：命中违禁词时强制拦截导出
            if (
                task_type == "pipeline"
                and tool_name == "check_compliance"
                and isinstance(output, dict)
                and output.get("passed") is False
            ):
                task.status = "failed"
                task.error_code = "COMPLIANCE_BLOCKED"
                task.error_message = "文案命中违禁词/广告法词库，已强制拦截，不允许导出"
                task.finished_at = now
                task.updated_at = now
                task.result = {"compliance": output}
                for item in steps:
                    if item.status == "pending":
                        item.status = "skipped"
                        item.finished_at = now
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="fail",
                    decision="blocked",
                    summary="合规检查未通过，任务终止并拦截导出",
                    meta={
                        "error_code": "COMPLIANCE_BLOCKED",
                        "hit_count": len(output.get("hits", [])),
                        "wordlist_version": output.get("wordlist_version"),
                    },
                )
                return

            remaining = [item for item in steps if item.status == "pending"]
            if not remaining:
                task.status = "succeeded"
                task.progress = 1.0
                task.finished_at = now
                task.updated_at = now
                task.result = task.result or {"steps": len(steps), "completed": True}
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="succeed",
                    decision="allow",
                    summary="任务完成",
                )

    def _finish_failure(self, task_id: str, step_id: str, code: str, message: str) -> None:
        with self.db.session() as s:
            task = s.get(Task, task_id)
            step = s.get(TaskStep, step_id)
            if task is None:
                return
            now = now_iso()
            steps = list(
                s.scalars(
                    select(TaskStep)
                    .where(TaskStep.task_id == task_id)
                    .order_by(TaskStep.step_index.asc())
                ).all()
            )
            if task.status == "canceling":
                if step is not None:
                    step.status = "skipped"
                    step.finished_at = now
                task.status = "canceled"
                task.cancel_requested = True
                task.finished_at = now
                task.updated_at = now
                for item in steps:
                    if item.status == "pending":
                        item.status = "skipped"
                        item.finished_at = now
                log_audit(
                    s,
                    project_id=task.project_id,
                    task_id=task.id,
                    event_type="task_state",
                    action="cancel",
                    decision="allow",
                    summary="任务已取消",
                )
                return
            if step is not None:
                step.status = "failed"
                step.error_code = code
                step.error_message = message
                step.finished_at = now
            task.status = "failed"
            task.error_code = code
            task.error_message = message
            if code == "MODEL_OOM":
                task.degradation_level = max(int(task.degradation_level or 0), 3)
            task.finished_at = now
            task.updated_at = now
            for item in steps:
                if item.status == "pending":
                    item.status = "skipped"
                    item.finished_at = now
            log_audit(
                s,
                project_id=task.project_id,
                task_id=task.id,
                event_type="task_state",
                action="fail",
                decision="deny",
                summary=f"任务失败：{code}",
                meta={"error_code": code, "tool_name": step.tool_name if step else None},
            )
