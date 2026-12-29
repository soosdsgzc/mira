"""Activity studio reuses versioned loft scenes without changing older drafts/packs."""

from __future__ import annotations

from . import SESSION_VALUE

import io
from zipfile import ZipFile

import pytest

from app.core.timeutil import new_id
from app.services.events import model, store
from app.services.launch.board import digest
from app.services.workdesk import Workdesk

ROOT = "/api/v1/studio-batch/"
BASE = ROOT + "events/"
LOFT = ROOT + "loft/"
URL = BASE + "projects/" + "9" * 32


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def ok(res):
    assert res.status_code == 200, res.text[:300]
    return res.json()


@pytest.fixture
def media(ui, png_bytes):
    def make(color=(197, 110, 22), size=(230, 270), jpg=False):
        blob = png_bytes(color, size, fmt="JPEG" if jpg else "PNG")
        return ok(
            ui.post(
                ROOT + "sources",
                files={
                    "file": (
                        "sample.jpg" if jpg else "sample.png",
                        blob,
                        "image/jpeg" if jpg else "image/png",
                    )
                },
            )
        )["key"]

    return make


def scene(background, overlay=None, light=-0.5):
    pose = dict(x=0.4, y=0, s=0.8)
    frame = dict(
        floor=0.81,
        head=0.18,
        left=0.08,
        right=0.92,
        poses=dict(tall=pose, jar=pose, box=pose),
    )
    return dict(
        background=background,
        overlay=overlay,
        overlayBox=dict(x=0.4, y=0.5, w=0.5, h=0.4),
        strokes=[],
        light=light,
        shade=0.5,
        soft=0.5,
        length=0.4,
        frames=dict(sq=frame, pt=frame),
    )


def write_kit(ui, name, scene_data, uid=None, revision=0):
    return ok(
        ui.put(
            LOFT + "sets/" + (uid or new_id()),
            json=dict(revision=revision, name=name, scene=scene_data),
        )
    )


@pytest.fixture
def draft(media):
    products = []
    for i in range(2):
        k = media((155, 120, 88 + i))
        products.append(
            dict(
                original=k,
                image=k,
                name=f"单品{i}",
                sku=f"SKU-{i}",
                role=["主推", "搭配"][i],
                price=12500,
            )
        )
    return dict(
        name="旧活动",
        brand=dict(name="品牌"),
        products=products,
        phases=[dict(title="预热"), dict(title="开售", show=True, price=29900)],
        formats=[0, 1, 2, 3],
        pages={
            "100": dict(
                title="手改主标题",
                layout=2,
                scene=1,
                front=1,
                moves=dict(
                    title=dict(x=0.02, y=-0.01, s=1, shadow=1),
                    p1=dict(x=0.015, y=0, s=1.07, shadow=0.85),
                    price=dict(x=-0.01, y=0.02, s=0.95, shadow=1),
                ),
                locked=["price"],
                detached=True,
            ),
            "102": dict(
                title="竖版标题",
                moves=dict(p2=dict(x=-0.02, y=0.01, s=0.93, shadow=1)),
            ),
        },
    )


def send(ui, d, n=0, url=URL):
    return ok(ui.put(url, json=dict(design=d, revision=n)))


def legacy_visible(d, k):
    phase, i, r = map(int, k)
    group = d.phases[phase]
    page = d.pages.get(k, model.Page())
    members = [d.products[i - 1]] if i else d.products
    price = (
        (members[0].price if group.singles and members[0].role != "赠品" else None)
        if i
        else group.price
        if group.show
        else None
    )
    title = page.title or (members[0].name if i else group.title)
    style = page.model_dump(exclude={"title", "locked", "detached", "loft"})
    brand = d.brand.model_dump()
    if not price:
        style["moves"].pop("price", None)
        brand.pop("badge")
    if i:
        brand.pop("badge", None)
    return dict(
        slot=k,
        brand=brand,
        products=[
            m.model_dump(exclude={"price", "stamp", "unit", "original"}) for m in members
        ],
        title=title,
        price=price,
        style=style,
        starts=group.starts,
        ends=d.ends if phase else "",
        caption=group.caption,
    )


def legacy_signatures(d):
    return {k: legacy_visible(d, k) for k in d.slots()}, {
        k: digest(legacy_visible(d, k)) for k in d.slots()
    }


def approve_all(ui, s, media):
    photos = {
        i: media((30 + i, 110, 40), model.SIZES[i], jpg=True) for i in range(4)
    }
    proofs = {k: photos[int(k[2])] for k in s["changed"]}
    return ok(
        ui.post(
            URL + "/review",
            json=dict(revision=s["revision"], confirmed=True, proofs=proofs),
        )
    )


def test_old_activity_keeps_signatures_approval_and_pack(ui, draft, media, app):
    # A legacy record written before loft support must read with the same signature.
    legacy_uid = "a" * 32
    raw = model.Design.model_validate(draft).model_dump()
    for page in raw["pages"].values():
        page.pop("loft", None)
    app.state.workdesk.put(
        "event_design",
        legacy_uid,
        dict(design=raw, approved={}, notes={}, last=None),
        0,
    )
    legacy_state = ok(ui.get(BASE + "projects/" + legacy_uid))
    _, expected = legacy_signatures(model.Design.model_validate(draft))
    assert legacy_state["signatures"] == expected
    assert all("loft" not in p or p["loft"] is None for p in legacy_state["design"]["pages"].values())

    s = send(ui, draft)
    assert s["signatures"] == expected
    s = approve_all(ui, s, media)
    assert len(s["approved"]) == 24
    order = dict(mode="full", revision=s["revision"], confirmed=True, request_id=new_id())
    packed = ok(ui.post(URL + "/packs", json=order))
    first_zip = ui.get(URL + "/packs/" + packed["last"]["id"]).content
    # Saving the same old activity with an explicit null adds no visible change.
    unchanged = dict(draft)
    unchanged["pages"] = {
        k: dict(v, loft=None) for k, v in draft["pages"].items()
    }
    s2 = send(ui, unchanged, packed["revision"])
    assert s2["signatures"] == expected
    assert s2["approved"] == packed["approved"]
    assert s2["changed"] == []
    assert s2["last"]["id"] == packed["last"]["id"]
    assert ui.get(URL + "/packs/" + packed["last"]["id"]).content == first_zip
    assert s2["design"]["phases"][1]["price"] == 29900


def test_apply_one_page_keeps_other_pages_price_and_moves(ui, draft, media, app, settings):
    bg = media((120, 140, 160))
    kit = write_kit(ui, "窗边石台", scene(bg))
    snapshot = dict(id=kit["id"], revision=kit["revision"], name=kit["name"], scene=kit["scene"])
    s = send(ui, draft)
    base_sig = s["signatures"]
    photo = media((32, 110, 40), model.SIZES[0], jpg=True)
    photo_pt = media((33, 110, 40), model.SIZES[2], jpg=True)
    s = ok(
        ui.post(
            URL + "/review",
            json=dict(
                revision=1, confirmed=True, proofs={"100": photo, "102": photo_pt}
            ),
        )
    )
    assert set(s["approved"]) == {"100", "102"}
    changed = dict(draft)
    changed["pages"] = dict(draft["pages"], **{"100": dict(draft["pages"]["100"], loft=snapshot)})
    s2 = send(ui, changed, s["revision"])
    assert s2["signatures"]["100"] != base_sig["100"]
    assert {k: v for k, v in s2["signatures"].items() if k != "100"} == {
        k: v for k, v in base_sig.items() if k != "100"
    }
    page = s2["design"]["pages"]["100"]
    assert page["loft"] == snapshot
    assert page["title"] == "手改主标题" and page["locked"] == ["price"]
    assert page["moves"] == draft["pages"]["100"]["moves"]
    assert page["layout"] == 2 and page["front"] == 1 and page["detached"] is True
    assert s2["design"]["phases"][1]["price"] == 29900
    assert s2["design"]["pages"]["102"].get("loft") is None
    # Only the changed page loses its approval; unchanged pages keep theirs.
    assert set(s2["approved"]) == {"102"}

    # Restart in a fresh process/workspace and over HTTP reads the same snapshot.
    again = Workdesk(app.state.workdesk.settings)
    assert store.state(store.read(again, s2["id"])).model_dump() == s2
    from fastapi.testclient import TestClient
    from app.main import create_app

    with TestClient(create_app(settings)) as restarted:
        restarted.headers.update({"Authorization": f"Bearer {SESSION_VALUE}"})
        assert ok(restarted.get(URL)) == s2


def test_draft_stays_on_old_version_and_only_changed_page_is_resent(ui, draft, media):
    bg1 = media((120, 140, 160))
    bg2 = media((160, 130, 110))
    kit = write_kit(ui, "窗边石台", scene(bg1, light=-0.5))
    snapshot1 = dict(id=kit["id"], revision=kit["revision"], name=kit["name"], scene=kit["scene"])
    updated = dict(draft)
    updated["pages"] = {
        **draft["pages"],
        "100": dict(draft["pages"]["100"], loft=snapshot1),
        "102": dict(draft["pages"]["102"], loft=snapshot1),
    }
    s = send(ui, updated)
    s = approve_all(ui, s, media)
    full = dict(mode="full", revision=s["revision"], confirmed=True, request_id=new_id())
    packed = ok(ui.post(URL + "/packs", json=full))
    old_zip = ui.get(URL + "/packs/" + packed["last"]["id"]).content
    old_sig = packed["signatures"]

    # A second loft version never changes drafts that still reference V1.
    kit2 = write_kit(ui, "窗边石台", scene(bg2, light=0.6), uid=kit["id"], revision=kit["revision"])
    assert kit2["revision"] == 2
    v1 = ok(ui.get(LOFT + "sets/" + kit["id"] + "/versions/1"))
    v2 = ok(ui.get(LOFT + "sets/" + kit["id"] + "/versions/2"))
    assert v1["scene"] == snapshot1["scene"] and v2["scene"]["background"] == bg2
    assert ok(ui.get(URL))["signatures"] == old_sig

    # Updating a single selected page to V2 requires re-review and resends one JPEG.
    snapshot2 = dict(id=v2["id"], revision=2, name=v2["name"], scene=v2["scene"])
    one = dict(updated)
    one["pages"] = dict(updated["pages"], **{"100": dict(updated["pages"]["100"], loft=snapshot2)})
    s2 = send(ui, one, packed["revision"])
    assert s2["changed"] == ["100"]
    assert {k: v for k, v in s2["signatures"].items() if k != "100"} == {
        k: v for k, v in old_sig.items() if k != "100"
    }
    assert s2["approved"].keys() == s2["signatures"].keys() - {"100"}
    delta = dict(mode="delta", revision=s2["revision"], confirmed=True, request_id=new_id())
    assert ui.post(URL + "/packs", json=delta).status_code == 409
    s3 = ok(
        ui.post(
            URL + "/review",
            json=dict(
                revision=s2["revision"],
                confirmed=True,
                proofs={"100": media((9, 90, 33), model.SIZES[0], jpg=True)},
            ),
        )
    )
    assert s3["changed"] == ["100"]
    sent = ok(
        ui.post(
            URL + "/packs",
            json=dict(
                mode="delta",
                revision=s3["revision"],
                confirmed=True,
                request_id=new_id(),
            ),
        )
    )
    delta_zip = ZipFile(io.BytesIO(ui.get(URL + "/packs/" + sent["last"]["id"]).content))
    names = delta_zip.namelist()
    assert len(names) == 3 and sum(n.endswith(".jpg") for n in names) == 1
    assert ui.get(URL + "/packs/" + packed["last"]["id"]).content == old_zip
    # The untouched page still shows the old V1 snapshot in the stored design.
    assert sent["design"]["pages"]["102"]["loft"]["revision"] == 1


def test_remove_loft_restores_original_page_signature(ui, draft, media):
    bg = media((140, 150, 130))
    kit = write_kit(ui, "窗边石台", scene(bg))
    snapshot = dict(id=kit["id"], revision=kit["revision"], name=kit["name"], scene=kit["scene"])
    base = send(ui, draft)
    with_loft = dict(draft)
    with_loft["pages"] = {
        **draft["pages"],
        "100": dict(draft["pages"]["100"], loft=snapshot),
        "101": dict(loft=snapshot),
    }
    s2 = send(ui, with_loft, base["revision"])
    assert s2["signatures"]["100"] != base["signatures"]["100"]
    assert s2["signatures"]["101"] != base["signatures"]["101"]
    assert s2["signatures"]["102"] == base["signatures"]["102"]
    removed = dict(with_loft)
    removed["pages"] = {k: v for k, v in with_loft["pages"].items() if k not in ("100", "101")}
    removed["pages"]["100"] = dict(draft["pages"]["100"])
    s3 = send(ui, removed, s2["revision"])
    assert s3["signatures"] == base["signatures"]
    assert s3["design"]["pages"]["100"].get("loft") is None


@pytest.mark.parametrize(
    "case",
    [
        "scene-changed",
        "wrong-name",
        "missing-set",
        "missing-version",
        "zero-version",
        "extra",
        "invalid-scene",
    ],
)
def test_reject_invalid_snapshot_source(ui, draft, media, case):
    bg = media((120, 140, 160))
    kit = write_kit(ui, "窗边石台", scene(bg))
    snapshot = dict(id=kit["id"], revision=kit["revision"], name=kit["name"], scene=kit["scene"])
    if case == "scene-changed":
        snapshot["scene"] = dict(snapshot["scene"], light=0.9)
    elif case == "wrong-name":
        snapshot["name"] = "伪造名字"
    elif case == "missing-set":
        snapshot["id"] = "f" * 32
    elif case == "missing-version":
        snapshot["revision"] = 9
    elif case == "zero-version":
        snapshot["revision"] = 0
    elif case == "extra":
        snapshot["price"] = 100
    elif case == "invalid-scene":
        snapshot["scene"] = dict(snapshot["scene"], light=3)
    bad = dict(draft)
    bad["pages"] = dict(draft["pages"], **{"100": dict(draft["pages"]["100"], loft=snapshot)})
    res = ui.put(URL, json=dict(design=bad, revision=0))
    assert res.status_code in (409, 422), res.text[:200]
    if case in ("scene-changed", "wrong-name", "missing-set", "missing-version"):
        assert res.status_code == 409
        assert res.json()["error"]["code"] == "EVENT_LOFT"
    # Nothing was saved by a rejected save.
    assert ui.get(URL).status_code == 404


def event_with_loft(draft, pages, snapshot):
    changed = dict(draft)
    changed["pages"] = dict(draft["pages"])
    for k in pages:
        changed["pages"][k] = dict(draft["pages"].get(k, {}), loft=snapshot)
    return changed


def kit_snapshot(kit):
    return dict(id=kit["id"], revision=kit["revision"], name=kit["name"], scene=kit["scene"])


def test_same_rendered_scene_rename_or_new_version_keeps_approval(ui, draft, media):
    bg = media((120, 140, 160))
    scene1 = scene(bg)
    kit = write_kit(ui, "窗边石台", scene1)
    snap1 = kit_snapshot(kit)
    s = send(ui, event_with_loft(draft, ["100"], snap1))
    base_sig = s["signatures"]
    s = approve_all(ui, s, media)
    packed = ok(
        ui.post(
            URL + "/packs",
            json=dict(mode="full", revision=s["revision"], confirmed=True, request_id=new_id()),
        )
    )
    old_approved = dict(packed["approved"])

    # Same pixels, renamed and bumped to V2 in the same library.
    renamed = write_kit(ui, "窗边石台·改名", dict(scene1), uid=kit["id"], revision=1)
    assert renamed["revision"] == 2 and renamed["name"] == "窗边石台·改名"
    snap2 = kit_snapshot(renamed)
    s2 = send(ui, event_with_loft(draft, ["100"], snap2), packed["revision"])
    assert s2["signatures"] == base_sig
    assert s2["approved"] == old_approved
    assert s2["changed"] == [] and s2["removed"] == []
    # The new version and name remain visible in the saved design.
    assert s2["design"]["pages"]["100"]["loft"]["revision"] == 2
    assert s2["design"]["pages"]["100"]["loft"]["name"] == "窗边石台·改名"
    # Other pages without the loft keep their exact old signature.
    assert {k: v for k, v in s2["signatures"].items() if k != "100"} == {
        k: v for k, v in base_sig.items() if k != "100"
    }

    # A different library with the exact same renderer inputs is also pixel-identical.
    other = write_kit(ui, "另一套同名画面", dict(scene1))
    s3 = send(ui, event_with_loft(draft, ["100"], kit_snapshot(other)), s2["revision"])
    assert s3["signatures"] == base_sig and s3["approved"] == old_approved
    assert s3["changed"] == []
    assert s3["design"]["pages"]["100"]["loft"]["id"] == other["id"]
    assert s3["design"]["pages"]["100"]["loft"]["name"] == "另一套同名画面"


def test_signature_uses_only_rendered_scene_fields_and_format_floor(ui, draft, media):
    bg = media((120, 140, 160))
    scene1 = scene(bg)
    kit = write_kit(ui, "窗边石台", scene1)
    s = send(ui, event_with_loft(draft, ["100", "101", "103"], kit_snapshot(kit)))
    base_sig = s["signatures"]
    s = approve_all(ui, s, media)
    packed = ok(
        ui.post(
            URL + "/packs",
            json=dict(mode="full", revision=s["revision"], confirmed=True, request_id=new_id()),
        )
    )
    approved = dict(packed["approved"])

    # Unused fields (poses, head, left/right of frames) do not alter activity pixels.
    unused = scene(bg)
    unused["frames"]["sq"] = dict(unused["frames"]["sq"], head=0.42, left=0.2, right=0.8)
    unused["frames"]["sq"]["poses"] = {
        "tall": dict(x=0.7, y=0.2, s=0.4),
        "jar": dict(x=0.2, y=-0.2, s=0.3),
        "box": dict(x=0.5, y=0, s=0.5),
    }
    unused["frames"]["pt"] = dict(unused["frames"]["pt"], head=0.3, left=0.15, right=0.85)
    revised = write_kit(ui, "窗边石台", unused, uid=kit["id"], revision=1)
    s2 = send(
        ui, event_with_loft(draft, ["100", "101", "103"], kit_snapshot(revised)), packed["revision"]
    )
    assert s2["signatures"] == base_sig
    assert s2["approved"] == approved and s2["changed"] == []

    # Changing only the portrait baseline changes only portrait slots (3:4/9:16).
    portrait = scene(bg)
    portrait["frames"]["pt"] = dict(portrait["frames"]["pt"], floor=0.68)
    kit3 = write_kit(ui, "窗边石台", portrait, uid=kit["id"], revision=2)
    s3 = send(
        ui, event_with_loft(draft, ["100", "101", "103"], kit_snapshot(kit3)), s2["revision"]
    )
    assert [k for k, v in s3["signatures"].items() if v != base_sig[k]] == ["101"]
    assert set(s3["approved"]) == set(base_sig) - {"101"}
    assert s3["changed"] == ["101"]

    # Changing only the square baseline changes square and wide slots, not portrait.
    square = scene(bg)
    square["frames"]["pt"] = dict(square["frames"]["pt"], floor=0.68)
    square["frames"]["sq"] = dict(square["frames"]["sq"], floor=0.72)
    kit4 = write_kit(ui, "窗边石台", square, uid=kit["id"], revision=3)
    s4 = send(
        ui, event_with_loft(draft, ["100", "101", "103"], kit_snapshot(kit4)), s3["revision"]
    )
    assert [k for k, v in s4["signatures"].items() if v != s3["signatures"][k]] == ["100", "103"]
    assert set(s4["approved"]) == set(s3["approved"]) - {"100", "103"}


def test_missing_scene_source_blocks_and_never_substitutes(ui, draft, media, app):
    bg = media((120, 140, 160))
    scene1 = scene(bg)
    kit = write_kit(ui, "窗边石台", scene1)
    s = send(ui, event_with_loft(draft, ["100"], kit_snapshot(kit)))
    base_sig = s["signatures"]
    s = approve_all(ui, s, media)
    approved = dict(s["approved"])
    ok(
        ui.post(
            URL + "/packs",
            json=dict(mode="full", revision=s["revision"], confirmed=True, request_id=new_id()),
        )
    )
    # A replacement version with identical pixels exists, but must never be auto-used.
    v2 = write_kit(ui, "窗边石台·新版", dict(scene1), uid=kit["id"], revision=1)
    assert v2["revision"] == 2
    with app.state.workdesk.session(write=True) as con:
        con.execute(
            "DELETE FROM entries WHERE kind='loft_set_history' AND id=?",
            (f"{kit['id']}:1",),
        )
    # Old draft still shows its own V1 snapshot; no silent switch to V2.
    old = ok(ui.get(URL))
    assert old["design"]["pages"]["100"]["loft"]["revision"] == 1
    assert old["design"]["pages"]["100"]["loft"]["name"] == "窗边石台"
    assert old["signatures"] == base_sig
    # Saving, reviewing or packing with a missing source is blocked.
    blocked = ui.put(URL, json=dict(design=old["design"], revision=old["revision"]))
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "EVENT_LOFT"
    photo = media((44, 110, 40), model.SIZES[0], jpg=True)
    review = ui.post(
        URL + "/review",
        json=dict(revision=old["revision"], confirmed=True, proofs={"100": photo}),
    )
    assert review.status_code == 409 and review.json()["error"]["code"] == "EVENT_LOFT"
    pack = ui.post(
        URL + "/packs",
        json=dict(
            mode="full", revision=old["revision"], confirmed=True, request_id=new_id()
        ),
    )
    assert pack.status_code == 409 and pack.json()["error"]["code"] == "EVENT_LOFT"
    assert ok(ui.get(URL))["design"]["pages"]["100"]["loft"]["revision"] == 1

    # Only an explicit selection of V2 saves; identical pixels keep approval.
    explicit = event_with_loft(draft, ["100"], kit_snapshot(v2))
    s2 = send(ui, explicit, old["revision"])
    assert s2["signatures"] == base_sig
    assert s2["approved"] == approved
    assert s2["changed"] == []
    assert s2["design"]["pages"]["100"]["loft"]["revision"] == 2
    assert s2["design"]["pages"]["100"]["loft"]["name"] == "窗边石台·新版"

    # A missing local source file is also refused instead of falling back.
    app.state.workdesk.source_path(bg).unlink()
    missing_media = ui.put(
        URL, json=dict(design=s2["design"], revision=s2["revision"])
    )
    assert missing_media.status_code in (404, 409)
    assert missing_media.json()["error"]["code"] in {"SOURCE_MISSING", "EVENT_LOFT"}


def test_model_signature_ignores_library_metadata_and_unused_frames(draft, media):
    provider = media((120, 140, 160))
    d = model.Design.model_validate(draft)
    base_scene = model.LoftSceneData.model_validate(scene(provider))
    loft = model.LoftScene(
        id="a" * 32, revision=1, name="版本一", scene=base_scene
    )
    d.pages["100"] = model.Page(**{**d.pages.get("100", model.Page()).model_dump(), "loft": loft})
    sig = d.signatures()
    renamed = loft.model_copy(
        update={
            "id": "b" * 32,
            "revision": 3,
            "name": "改名并升版",
            "scene": base_scene.model_copy(
                update={
                    "frames": {
                        "sq": base_scene.frames["sq"].model_copy(
                            update={"head": 0.4, "left": 0.2, "right": 0.8}
                        ),
                        "pt": base_scene.frames["pt"].model_copy(update={"head": 0.3}),
                    }
                }
            ),
        }
    )
    d.pages["100"] = model.Page(
        **{**d.pages["100"].model_dump(), "loft": renamed}
    )
    assert d.signatures() == sig
    # A baseline change for the square frame changes the square slot signature.
    floor = renamed.model_copy(
        update={
            "scene": renamed.scene.model_copy(
                update={
                    "frames": {
                        "sq": renamed.scene.frames["sq"].model_copy(update={"floor": 0.7}),
                        "pt": renamed.scene.frames["pt"],
                    }
                }
            )
        }
    )
    d.pages["100"] = model.Page(
        **{**d.pages["100"].model_dump(), "loft": floor}
    )
    assert d.signatures()["100"] != sig["100"]
    assert {k: v for k, v in d.signatures().items() if k != "100"} == {
        k: v for k, v in sig.items() if k != "100"
    }
