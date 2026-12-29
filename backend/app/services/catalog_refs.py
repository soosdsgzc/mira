"""Read-only, revision-bound references to approvals. No pixel or path comes from the client."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from functools import lru_cache
from pathlib import Path

from app.core.errors import AppError
from app.services.campaign_types import LOCALES
from app.services.catalog_types import CatalogReference, CatalogShot
from app.services.workdesk import Workdesk


def key(*parts: str) -> str:
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:32]


def product_id(selection_id: str, candidate: dict) -> str:
    sku = str(candidate.get("sku_id") or "").strip()
    if sku:
        return key("sku", sku)
    return key("product", selection_id, candidate.get("product_id") or candidate["id"])


def eligible(desk: Workdesk, data: dict, con) -> bool:
    if data["source_kind"] != "template_draft":
        return True
    current = con.execute(
        "SELECT rev FROM entries WHERE kind='template_draft' AND id=?", (data["draft_id"],)
    ).fetchone()
    return bool(current and current[0] == data["draft_revision"])


def frames_for(desk: Workdesk, data: dict, con) -> dict[str, dict]:
    if data.get("source_kind") != "campaign":
        return {}
    row = desk.get("campaign", data["source_id"], con)
    return {f["id"]: f for f in row["data"]["frames"]} if row else {}


def available(c: dict, data: dict, frame: dict) -> bool:
    return (
        c.get("available", True)
        and c.get("status") == "approved"
        and (data["source_kind"] != "campaign" or frame.get("sha256") == c["sha256"])
    )


def describe(row: dict, c: dict, frame: dict) -> CatalogShot:
    data = row["data"]
    return CatalogShot(
        ref=CatalogReference(
            selection_id=row["id"], revision=row["revision"], candidate_id=c["id"], sha256=c["sha256"]
        ),
        unit=product_id(row["id"], c),
        name=c.get("product_name") or "",
        sku=str(c.get("sku_id") or "").strip(),
        price=str(c.get("price") or "").strip(),
        source=data["source_kind"],
        source_id=data["source_id"],
        batch=data.get("name") or "选稿",
        updated=row["updated"],
        shot=c.get("shot") or "主图",
        width=c["width"],
        height=c["height"],
        note=c.get("note") or "",
        language=LOCALES.get(frame.get("locale"), ""),
        color=frame["tints"][-1]["target"]["name"] if frame.get("tints") else "",
        editable=bool(frame.get("board") if frame else c.get("editable") and c.get("media_key")),
    )


def changed() -> AppError:
    return AppError(409, "CATALOG_STALE", "通过稿或选稿结论已更新，请回商品中心刷新并重新勾选")


def resolve(
    desk: Workdesk, con, refs: Iterable[CatalogReference], *, soft: bool = False
) -> list[tuple[CatalogShot, dict, dict] | None]:
    from app.services import templates

    cache = {}
    found = []
    for ref in refs:
        sid = ref.selection_id
        if sid not in cache:
            row = templates._get_selection(desk, sid, con)
            if row and eligible(desk, row["data"], con):
                data = row["data"]
                cache[sid] = (row, {c["id"]: c for c in data["candidates"]}, frames_for(desk, data, con))
            else:
                cache[sid] = (None, {}, {})
        row, candidates, frames = cache[sid]
        c = candidates.get(ref.candidate_id)
        frame = frames.get(ref.candidate_id, {})
        if (
            not row
            or row["revision"] != ref.revision
            or not c
            or c["sha256"] != ref.sha256
            or not available(c, row["data"], frame)
        ):
            if not soft:
                raise changed()
            found.append(None)
            continue
        found.append((describe(row, c, frame), c, frame))
    return found


@lru_cache(maxsize=1024)
def _digest(path: Path, stamp: tuple[int, ...]) -> str:
    """Cache the digest of an unchanged local file for cart previews only."""
    from app.services.templates import _sha256_file

    return _sha256_file(path)[0]


def intact(desk: Workdesk, candidate: dict, *, force: bool = False) -> bool:
    from app.services.templates import _rel_path, _sha256_file

    path = _rel_path(desk, candidate["relpath"])
    try:
        if force:
            return _sha256_file(path)[0] == candidate["sha256"]
        stat = path.stat()
        stamp = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_ctime_ns, stat.st_mtime_ns)
        return _digest(path, stamp) == candidate["sha256"]
    except (OSError, AppError):
        return False


def resolve_set(desk: Workdesk, uid: str, con, action: str) -> dict | None:
    """Build a transient selection so mutations/legacy export cannot address the new record."""
    if con is None:
        with desk.session() as db:
            db.execute("BEGIN")
            return resolve_set(desk, uid, db, action)
    record = desk.get("catalog_set", uid, con)
    if not record or record["data"]["request"]["action"] != action:
        return None
    body = record["data"]
    if body.get("finals"):
        from app.services.final_delivery import resolved

        sources, positions = resolved(desk, con, body)
    else:
        refs = [CatalogReference.model_validate(r) for r in body["refs"]]
        sources, positions = resolve(desk, con, refs), []
    candidates = []
    for index, (shot, c, frame) in enumerate(sources, 1):
        # A candidate id is only unique within its source. Scope it to this pick list.
        candidates.append(
            {
                **c,
                "id": key(uid, shot.ref.selection_id, c["id"]),
                "index": index,
                "product_id": shot.unit,
                "_ref": shot.ref,
                **({"_final_position": positions[index - 1]} if positions else {}),
                "_frame": frame,
                "_language": shot.language,
                "_color": shot.color,
            }
        )
    if targets := body.get("targets"):
        from app.services.pricing_picks import verify_targets
        verify_targets(desk, con, targets, candidates)
    return {
        "id": uid,
        "revision": record["revision"],
        "updated": record["updated"],
        "data": {
            "source_kind": "catalog",
            "price_targets": targets,
            "final_positions": positions,
            "source_id": uid,
            "name": body["name"],
            "candidates": candidates,
            "created_at": record["updated"],
            "template_name": "商品中心",
        },
    }


def image_route(ref: CatalogReference) -> str:
    return (
        f"/api/v1/studio-batch/catalog/images/{ref.selection_id}/{ref.revision}"
        f"/{ref.candidate_id}/{ref.sha256}"
    )


def approved_image(desk: Workdesk, ref: CatalogReference, thumbnail: bool) -> bytes:
    """Validate the same bytes we serve. A stale tile must not display a replacement render."""
    from PIL import Image

    from app.services.template_render import encode_png, open_image
    from app.services.templates import _rel_path

    with desk.session() as con:
        con.execute("BEGIN")
        _, candidate, _ = resolve(desk, con, [ref])[0]
    path = _rel_path(desk, candidate["relpath"])
    try:
        raw = path.read_bytes()
    except OSError:
        raise changed() from None
    if hashlib.sha256(raw).hexdigest() != ref.sha256:
        raise changed()
    if not thumbnail:
        return raw
    image = open_image(raw, role="商品缩略图")
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGBA")
    image.thumbnail((480, 480), Image.Resampling.LANCZOS)
    return encode_png(image, compress_level=4)
