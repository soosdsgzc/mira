from __future__ import annotations

from fastapi import Request

from app.core.config import Settings
from app.models.db import Database
from app.services.models import ModelRegistry
from app.services.scheduler import TaskScheduler


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Database:
    return request.app.state.db


def get_scheduler(request: Request) -> TaskScheduler:
    return request.app.state.scheduler


def get_model_registry(request: Request) -> ModelRegistry:
    return request.app.state.model_registry
