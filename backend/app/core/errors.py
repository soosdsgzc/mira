from __future__ import annotations


class AppError(Exception):
    """统一业务错误：API 层只返回 code/message，不暴露堆栈。"""

    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
