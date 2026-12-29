"""Local-only originals, revisioned batch drafts, product cards and output manifests.

The workspace owns a small additional SQLite index. It can be opened without
modifying the schema understood by earlier Studio versions. Media, keyed by its
content digest, is never opened by a client-supplied filename.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Annotated, Any, Iterator, Literal

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.config import Settings
from app.core.errors import AppError
from app.core.paths import ProjectSandbox
from app.core.timeutil import now_iso
from app.services.images import atomic_write_bytes, inspect_image_bytes

SourceKey = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
RecordKey = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
MediaType = Literal["image/png", "image/jpeg", "image/webp"]
Label = Annotated[str, Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$")]


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class Media(Strict):
    key: SourceKey
    width: int
    height: int
    size: int
    mime: MediaType


class Source(Strict):
    key: SourceKey
    name: Label


Role = Literal["back", "side", "detail", "pack", "context"]
Angle = Literal["front", "back", "side", "detail", "pack", "context"]
Ratio = Literal["1:1", "3:4", "9:16", "16:9"]
Phrase = Annotated[str, Field(min_length=1, max_length=100, pattern=r"\S")]


class Listing(Strict):
    title: Phrase
    points: list[Phrase] = Field(min_length=1, max_length=3)
    description: str = Field(min_length=1, max_length=500, pattern=r"\S")
    keywords: list[Annotated[str, Field(min_length=1, max_length=32, pattern=r"\S")]] = Field(min_length=1, max_length=8)


class Shot(Strict):
    key: str = Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,31}$")
    kind: Literal["hero", "white", "scene", "detail", "selling", "spec", "custom"]
    name: str = Field(min_length=1, max_length=24, pattern=r"\S")
    role: Angle
    method: Literal["local", "ai"]
    background: Literal["original", "white", "stone", "ice", "pearl", "rouge"]
    caption: Literal["none", "name", "selling", "facts", "price"]
    scene: str = Field(default="", max_length=300)
    channels: list[Ratio] = Field(min_length=1, max_length=4)

    @field_validator("channels")
    @classmethod
    def distinct_sizes(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("同一镜头不能选择重复尺寸")
        return value


class ProductSource(Source):
    sku_id: str = Field(max_length=256)
    product_name: str = Field(max_length=300)
    selling_point: str = Field(max_length=1000)
    price: str = Field(max_length=128)
    facts: str | None = Field(default=None, max_length=300)
    listing: Listing | None = None


class View(ProductSource):
    role: Role


class DraftRow(ProductSource):
    views: list[View] | None = Field(default=None, max_length=5)

    @field_validator("views")
    @classmethod
    def distinct_views(cls, value: list[View] | None) -> list[View] | None:
        if value and len({v.role for v in value}) != len(value):
            raise ValueError("同一商品的照片角度不能重复")
        return value


class Draft(Strict):
    name: str = Field(max_length=150)
    rows: list[DraftRow] = Field(max_length=30)
    csv: str = Field(default="", max_length=255)
    recipe: dict[str, Any]
    styles: list[str] = Field(max_length=3)
    suite: str = Field(max_length=80)
    inherit_ink: bool
    ratio: str = Field(default="", max_length=10)
    brief: str = Field(default="", max_length=500)

    story_active: bool | None = None
    story: list[Shot] | None = Field(default=None, min_length=1, max_length=8)

    @model_validator(mode="after")
    def check_capacity(self) -> "Draft":
        if sum(1 + len(row.views or []) for row in self.rows) > 30:
            raise ValueError("每批最多使用 30 张原图")
        if self.story and len({shot.key for shot in self.story}) != len(self.story):
            raise ValueError("镜头编号重复")
        return self

    @field_validator("recipe")
    @classmethod
    def recipe_limits(cls, v: dict) -> dict:
        try:
            size = len(json.dumps(v, ensure_ascii=False, allow_nan=False).encode())
        except (ValueError, RecursionError, UnicodeError):
            size = 2_000_001
        if size > 2_000_000:
            raise ValueError("配方过大，减少画板内容后再保存")
        return v


class EditDraft(Strict):
    revision: int = Field(ge=0)
    draft: Draft


class Revision(Strict):
    revision: int = Field(ge=0)


class Workdesk:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.sandbox = ProjectSandbox(settings.data_dir)
        self.root = self.sandbox.ensure_dir("desk-v1")
        self.sandbox.ensure_dir("desk-v1/originals")
        self.index = self.sandbox.resolve_rel("desk-v1/desk.sqlite")
        self.jobs = threading.RLock()
        self.render_lock = threading.Lock()
        self.delivery_preview_lock = threading.Lock()
        self.catalog_lock = threading.Lock()
        self.catalog_cache: tuple | None = None
        self.catalog_profile_cache: tuple | None = None
        with closing(sqlite3.connect(self.index)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("""CREATE TABLE IF NOT EXISTS entries (
                kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL,
                updated TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id))""")
            conn.execute("CREATE INDEX IF NOT EXISTS timeline ON entries(kind, updated DESC)")
            conn.commit()
        # A killed model call may have been billed. It must never be replayed on startup.
        with self.session(write=True) as con:
            for kind, uid, rev, body in con.execute(
                """SELECT kind,id,rev,body FROM entries WHERE kind IN ('analysis','listing','tools','detail_export','selection_export','campaign_job','translation','delivery','launch_pack','launch_intent','series_intent','event_intent','loft_intent','series_project')
                   AND json_extract(body,'$.status') IN ('queued','running','checking','packing')"""
            ).fetchall():
                data = json.loads(body)
                if kind=="series_project":
                    data.update(ticket=None, queue=[])
                data.update(status="interrupted", error=(
                    "系列制作已中断，已完成的试稿仍在。可继续未完成的商品。" if kind=="series_project" else
                    "指令解析已中断，可能已计费，不会自动重试。" if kind in {"launch_intent","series_intent","event_intent","loft_intent"} else
                    "上架交付已中断。原稿和之前的包不变，请重新检查。"
                    if kind in {"delivery","launch_pack"} else "识别已中断。上一次请求可能已计费，请核对后再决定是否重试。"
                    if kind == "analysis" else "文案生成已中断，可能已计费，不会自动重发。"
                    if kind == "listing" else "详情页导出已中断，草稿已保留，请重新核对后导出。"
                    if kind == "detail_export" else "选稿导出已中断，已保留选稿结论与批准成片，未完整的包不会当作成功，请重新导出。"
                    if kind == "selection_export" else "翻译已中断，可能已计费，不会自动重发。"
                    if kind == "translation" else "改图已中断，上个版本与原图仍然保留。请重新核对后再应用。"
                    if kind == "campaign_job" else "上次处理被中断，已完成的文件仍可下载。"
                ))
                self.put(kind, uid, data, rev, con)
        # Remove abandoned temporary archives from a killed export; complete packages stay untouched.
        delivery_dir = self.root / "delivery-zips"
        if delivery_dir.is_dir() and not delivery_dir.is_symlink():
            for part in delivery_dir.glob(".*.part"):
                tag = re.fullmatch(r"\.[0-9a-f]{32}-[0-9]{1,4}(?:-([0-9a-f]{32}))?\.part", part.name)
                if not tag or part.is_symlink():
                    continue
                try:
                    # A hard link proves this specific ZIP belongs to the unfinished transaction.
                    # Never remove unrelated archives or any package already referenced by the DB.
                    if file_id := tag[1]:
                        final = delivery_dir / f"{file_id}.zip"
                        if final.is_file() and not final.is_symlink() and final.samefile(part):
                            with self.session() as con:
                                saved = con.execute(
                                    "SELECT 1 FROM entries WHERE kind='delivery_file' AND id=?", (file_id,)
                                ).fetchone()
                            if not saved:
                                final.unlink()
                    part.unlink()
                except OSError:
                    pass
        exports_dir = self.root / "selection-exports"
        if exports_dir.is_dir():
            for leftover in exports_dir.glob(".*.tmp"):
                try:
                    leftover.unlink()
                except OSError:
                    pass

    @contextmanager
    def session(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        try:
            with closing(sqlite3.connect(self.index, timeout=10)) as con:
                with con:
                    if write:
                        con.execute("BEGIN IMMEDIATE")
                    yield con
        except sqlite3.Error:
            raise AppError(503, "WORKSPACE_BUSY", "本机资料库暂时不可写，请检查可用空间后重试") from None

    def get(self, kind: str, uid: str, con: sqlite3.Connection | None = None) -> dict | None:
        if con is None:
            with self.session() as conn:
                return self.get(kind, uid, conn)
        row = con.execute("SELECT rev,updated,body FROM entries WHERE kind=? AND id=?",
                          (kind, uid)).fetchone()
        if row:
            return {"id": uid, "revision": row[0], "updated": row[1], "data": json.loads(row[2])}
        return None

    def recent(self, kind: str, limit: int = 100) -> list[dict]:
        with self.session() as con:
            result = con.execute(
                "SELECT id,rev,updated,body FROM entries WHERE kind=? ORDER BY updated DESC,rowid DESC LIMIT ?",
                (kind, limit))
            return [{"id": row[0], "revision": row[1], "updated": row[2], "data": json.loads(row[3])}
                    for row in result]

    def put(self, kind: str, uid: str, data: dict, previous: int,
            con: sqlite3.Connection | None = None) -> dict:
        if con is None:
            with self.session(write=True) as conn:
                return self.put(kind, uid, data, previous, conn)
        current = self.get(kind, uid, con)
        if (current["revision"] if current else 0) != previous:
            if current and current["data"] == data:
                return current
            raise AppError(409, "REVISION_CONFLICT", "另一窗口已更新这份资料，请重新读取或另存副本")
        updated = now_iso()
        con.execute("""INSERT INTO entries VALUES(?,?,?,?,?)
            ON CONFLICT(kind,id) DO UPDATE SET
            rev=excluded.rev,updated=excluded.updated,body=excluded.body""",
            (kind, uid, previous + 1, updated, json.dumps(data, ensure_ascii=False, allow_nan=False)))
        return {"id": uid, "revision": previous + 1, "updated": updated, "data": data}

    def source_path(self, key: str) -> Path:
        if not re.fullmatch(r"[a-f0-9]{64}", key):
            raise AppError(422, "BAD_MEDIA_ID", "图片标识无效")
        return self.sandbox.resolve_rel(f"desk-v1/originals/{key}")

    def media(self, key: str) -> Media:
        row = self.get("media", key)
        if not row or not self.source_path(key).is_file():
            raise AppError(404, "SOURCE_MISSING", "本机找不到这张素材，请重新选择原图")
        return Media.model_validate(row["data"])

    def stage(self, data: bytes, name: str, mime: str) -> Media:
        if len(data) > self.settings.max_upload_bytes:
            raise AppError(413, "FILE_TOO_LARGE", "每张图片最多 20 MB")
        info = inspect_image_bytes(data)
        suffix = name.rsplit(".", 1)[-1].lower()
        if (info.media_type != mime or not re.fullmatch(r"[^/\\\x00-\x1f\x7f]{1,255}", name)
                or "." not in name or ("jpg" if suffix == "jpeg" else suffix) != info.ext):
            raise AppError(415, "IMAGE_MISMATCH", "图片名称、格式或实际内容不一致，请重新导出静态图")
        key = hashlib.sha256(data).hexdigest()
        target = self.source_path(key)
        try:
            with self.session(write=True) as con:
                if not target.is_file():
                    atomic_write_bytes(target, data, read_only=True)
                with Image.open(target, formats=["JPEG", "PNG", "WEBP"]) as image:
                    w, h = image.size
                    if image.getexif().get(274) in {5, 6, 7, 8}:
                        w, h = h, w
                result = Media(key=key, width=w, height=h, size=len(data), mime=info.media_type)
                if self.get("media", key, con) is None:
                    self.put("media", key, result.model_dump(), 0, con)
                return result
        except OSError:
            raise AppError(507, "STORAGE", "无法保存素材，请检查本机空间与文件权限") from None

    def save_draft(self, uid: str, body: EditDraft) -> dict:
        for row in body.draft.rows:
            self.media(row.key)
            for view in row.views or []:
                self.media(view.key)
        with self.session(write=True) as con:
            if self.get("submitted", uid, con) or self.get("removed", uid, con):
                raise AppError(409, "REVISION_CONFLICT", "草稿已被提交或移除，请核对任务记录")
            return self.put("draft", uid, body.draft.model_dump(exclude_none=True), body.revision, con)

    def retire(self, uid: str, revision: int) -> None:
        # Only the draft manifest is discarded. Originals and published jobs are untouched.
        with self.session(write=True) as con:
            row = self.get("draft", uid, con)
            if not row:
                return
            if row["revision"] != revision:
                raise AppError(409, "REVISION_CONFLICT", "这份草稿已更新，请重新获取草稿列表")
            con.execute("DELETE FROM entries WHERE kind='draft' AND id=?", (uid,))
            self.put("removed", uid, {}, 0, con)
