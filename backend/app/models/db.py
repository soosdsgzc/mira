from __future__ import annotations

import shutil
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import BACKEND_ROOT, Settings
from app.core.logging import get_logger

logger = get_logger("db")


class Base(DeclarativeBase):
    pass


class Database:
    def __init__(self, settings: Settings):
        self.settings = settings
        settings.ensure_dirs()
        self._engine = create_engine(
            f"sqlite:///{settings.db_path}",
            connect_args={"check_same_thread": False, "timeout": 30},
            future=True,
        )
        self._configure_pragmas()
        self._Session = sessionmaker(bind=self._engine, expire_on_commit=False, autoflush=False)

    def _configure_pragmas(self) -> None:
        @event.listens_for(self._engine, "connect")
        def _set_sqlite_pragma(dbapi_connection, connection_record):  # type: ignore[no-untyped-def]
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA busy_timeout=30000")
            cursor.close()

    def init_schema(self) -> None:
        self._backup_corrupt_db_if_needed()
        cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
        cfg.set_main_option("script_location", str(BACKEND_ROOT / "alembic"))
        cfg.set_main_option("sqlalchemy.url", f"sqlite:///{self.settings.db_path}")
        command.upgrade(cfg, "head")

    def _backup_corrupt_db_if_needed(self) -> None:
        """SQLite 损坏保护：保留损坏副本（含 WAL/SHM）后重建空库，不静默覆盖损坏文件。"""
        db_path = self.settings.db_path
        if not db_path.exists() or db_path.stat().st_size == 0:
            return
        corrupt = False
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
            try:
                rows = conn.execute("PRAGMA integrity_check").fetchall()
                if not rows or rows[0][0] != "ok":
                    corrupt = True
            finally:
                conn.close()
        except sqlite3.DatabaseError:
            corrupt = True
        if not corrupt:
            return
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        backup_base = db_path.with_name(f"{db_path.name}.corrupt-{stamp}.bak")
        for suffix, src in (
            ("", db_path),
            ("-wal", db_path.with_name(db_path.name + "-wal")),
            ("-shm", db_path.with_name(db_path.name + "-shm")),
        ):
            if src.exists():
                dest = backup_base if suffix == "" else backup_base.with_name(backup_base.name + suffix)
                try:
                    shutil.copy2(src, dest)
                except OSError:
                    logger.warning("无法备份损坏 SQLite 文件: %s", src.name)
                try:
                    src.unlink()
                except OSError:
                    pass
        logger.warning("检测到 SQLite 数据库损坏，已保留副本 %s 并重建空库", backup_base.name)

    @contextmanager
    def session(self, existing: Session | None = None) -> Iterator[Session]:
        """A caller supplying its transaction owns the commit and rollback."""
        if existing is not None:
            yield existing
            return
        session = self._Session()
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def dispose(self) -> None:
        self._engine.dispose()
