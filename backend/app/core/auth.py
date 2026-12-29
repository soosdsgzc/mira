from __future__ import annotations

import secrets

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.errors import AppError

_bearer = HTTPBearer(auto_error=False)


def require_auth(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> None:
    expected = request.app.state.settings.auth_token
    if not credentials or credentials.scheme.lower() != "bearer":
        raise AppError(401, "UNAUTHORIZED", "缺少本机访问令牌")
    if not secrets.compare_digest(credentials.credentials, expected):
        raise AppError(401, "UNAUTHORIZED", "本机访问令牌无效")
