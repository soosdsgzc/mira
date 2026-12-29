"""Activity branch: all tests work without user assets, keys or network."""

from copy import deepcopy
import io
import csv
from zipfile import ZipFile
import pytest
from pydantic import ValidationError
from app.core.timeutil import new_id
from app.services.events import instructions, model
from app.services.workdesk import Workdesk

ROOT = "/api/v1/studio-batch/"
BASE = ROOT + "events/"
URL = BASE + "projects/" + "9" * 32


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def ok(res):
    assert res.status_code == 200, res.text[:200]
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


@pytest.fixture
def draft(media):
    products = []
    for i in range(3):
        k = media((155, 120, 88 + i))
        products.append(
            dict(
                original=k,
                image=k,
                name=f"单品{i}",
                sku=f"SKU-{i}",
                role=["主推", "搭配", "赠品"][i],
                price=12500,
            )
        )
    return dict(
        name="活动",
        products=products,
        phases=[dict(title="预热"), dict(title="开售", show=True, price=29900)],
        brand=dict(name="品牌"),
        formats=[0, 1, 2, 3],
    )


def send(ui, d, n=0):
    return ok(ui.put(URL, json=dict(design=d, revision=n)))


def review(ui, s, **kw):
    return ok(
        ui.post(
            URL + "/review", json=dict(revision=s["revision"], confirmed=True, **kw)
        )
    )


def test_private(client):
    assert client.get(BASE + "projects").status_code in (401, 403)


def test_restart_brand_and_cut(ui, draft, app):
    key = draft["products"][0]["image"]
    assert (
        ok(ui.post(BASE + "cut", json=dict(source=key, mode="whole")))["method"]
        == "whole"
    )
    uri = BASE + "brands/" + new_id()
    kit = ok(ui.put(uri, json=dict(revision=0, brand=dict(name="松", logo=key))))
    draft.update(brandId=kit["id"], brandVersion=1, brand=kit["data"])
    s = send(ui, draft)
    ok(ui.put(uri, json=dict(revision=1, brand=dict(name="林"))))
    assert ok(ui.get(URL)) == s
    again = Workdesk(app.state.workdesk.settings)
    assert again.get("event_design", s["id"])["data"]["design"]["brand"]["logo"] == key
    assert (
        ui.put(uri, json=dict(revision=0, brand=dict(name="冲突"))).status_code == 409
    )


def test_options(ui, draft):
    p = draft["products"][1]
    card = dict(
        sku=p["sku"], name=p["name"], photos=[dict(name="商品.png", key=p["image"])]
    )
    saved = ok(
        ui.post(ROOT + "launch/cards", json=dict(card=card, revision=0, confirmed=True))
    )
    row = ok(ui.get(BASE + "options"))[0]
    assert row["unit"] == saved["id"] and row["photos"] == [p["image"]]
    assert (
        ui.post(
            BASE + "options/" + row["unit"],
            json=dict(stamp=row["stamp"], index=0, confirmed=True),
        ).status_code
        == 409
    )


@pytest.mark.parametrize(
    "case",
    [
        "price",
        "date",
        "role",
        "sku",
        "wrongKey",
        "repeat",
        "extra",
        "infinite",
        "unknown",
    ],
)
def test_invalid(ui, draft, case):
    if case == "price":
        draft["phases"][1]["price"] = -5
    if case == "date":
        draft["ends"] = "2026-02-31"
    if case == "role":
        draft["products"][1]["role"] = "主推"
    if case == "sku":
        draft["products"][1]["sku"] = "SKU-0"
    if case == "wrongKey":
        draft["products"][0]["image"] = "../photo.jpg"
    if case == "repeat":
        draft["formats"] = [0, 0]
    if case == "extra":
        draft["approved"] = {"100": "0" * 64}
    if case == "infinite":
        draft["pages"] = {
            "100": {"moves": {"title": dict(x=1.01, y=0, s=0.8, shadow=1)}}
        }
    if case == "unknown":
        draft["pages"] = {"999": {}}
    assert ui.put(URL, json=dict(design=draft, revision=0)).status_code == 422


def test_gift_and_scopes(draft):
    d = model.Design.model_validate(draft)
    s = d.signatures()
    d.phases[1].singles = True
    assert len([k for k, v in d.signatures().items() if s[k] != v]) == 8
    assert d.visible("130")["price"] is None
    s = d.signatures()
    d.products[2].price = 5500
    assert d.signatures() == s
    d.ends = "2038-01-02"
    assert len([k for k, v in d.signatures().items() if s[k] != v]) == 16
    d.pages["102"] = model.Page(detached=True, locked=["title"])
    s = d.signatures()
    d.pages["102"].title = "另一个标题"
    assert [k for k, v in d.signatures().items() if s[k] != v] == ["102"]


def test_delivery(ui, draft, media):
    s = send(ui, draft)
    path = URL + "/packs"

    def order(v, mode="full"):
        return dict(
            mode=mode, revision=v["revision"], confirmed=True, request_id=new_id()
        )

    assert ui.post(path, json=order(s)).status_code == 409
    photos = [media(size=size, jpg=True) for size in model.SIZES]
    s = review(ui, s, proofs={k: photos[int(k[2])] for k in s["changed"]})
    req = order(s)
    saved = ok(ui.post(path, json=req))
    assert ok(ui.post(path, json=req)) == saved
    assert not saved["changed"] and len(saved["approved"]) == 32
    old = path + "/" + saved["last"]["id"]
    data = ui.get(old).content
    assert len(ZipFile(io.BytesIO(data)).namelist()) == 34
    draft["phases"][1]["price"] = 27900
    s2 = send(ui, draft, saved["revision"])
    assert s2["changed"] == ["100", "101", "102", "103"] and len(s2["approved"]) == 28
    assert ui.post(path, json=order(s2, "delta")).status_code == 409
    assert (
        ui.post(
            URL + "/review",
            json=dict(
                revision=s2["revision"], confirmed=True, proofs={"100": photos[0]}
            ),
        ).status_code
        == 409
    )
    assert ui.put(URL, json=dict(revision=1, design=draft)).status_code == 409
    assert ok(ui.get(URL + "/versions/1"))["design"]["phases"][1]["price"] == 29900
    s3 = review(
        ui,
        s2,
        proofs={
            k: media((20, 114, 15), model.SIZES[int(k[2])], True) for k in s2["changed"]
        },
    )
    s4 = ok(ui.post(path, json=order(s3, "delta")))
    assert not s4["changed"]
    assert ui.post(path, json=order(s4, "delta")).status_code == 409
    new = ZipFile(io.BytesIO(ui.get(path + "/" + s4["last"]["id"]).content))
    rows = list(
        csv.DictReader(io.StringIO(new.read("交付清单.csv").decode("utf-8-sig")))
    )
    assert len(rows) == 32 and len(new.namelist()) == 6
    assert len([row for row in rows if row["标价"] == "279.00"]) == 4
    assert ui.get(old).content == data
    draft["formats"] = [0, 1, 2]
    cut = send(ui, draft, s4["revision"])
    assert len(cut["removed"]) == 8
    assert not ok(ui.post(path, json=order(cut, "delta")))["removed"]


def test_notes_expiry_and_revoke(ui, draft, media):
    s = send(ui, draft)
    proof = {"100": media(size=(1080, 1080), jpg=True)}
    assert (
        ui.post(
            URL + "/review", json=dict(revision=1, confirmed=False, proofs=proof)
        ).status_code
        == 409
    )
    assert (
        ui.post(
            URL + "/review",
            json=dict(revision=1, confirmed=True, proofs={"102": proof["100"]}),
        ).status_code
        == 409
    )
    note = dict(x=0.22, y=0.6, text="检查边缘")
    s = review(ui, s, notes={"100": note})
    assert (
        ui.post(
            URL + "/review", json=dict(revision=2, confirmed=True, proofs=proof)
        ).status_code
        == 409
    )
    s = review(ui, s, notes={"100": dict(**note, resolved=True)})
    s = review(ui, s, proofs=proof)
    assert s["approved"] == proof
    s = review(ui, s, revoke=["100"])
    assert not s["approved"]
    draft["ends"] = "2001-01-01"
    old = send(ui, draft, s["revision"])
    assert old["expired"]
    assert (
        ui.post(
            URL + "/review",
            json=dict(revision=old["revision"], confirmed=True, proofs=proof),
        ).status_code
        == 409
    )


def test_replacing_one_item(draft):
    d = model.Design.model_validate(draft)
    n = deepcopy(d)
    n.products[1].image = "f" * 64
    assert {k[1] for k, v in d.signatures().items() if n.signatures()[k] != v} == {
        "0",
        "2",
    }


def test_intent(ui):
    req = {"text": "做预热、开售两套，留白叙事冰川蓝"}
    q = ok(ui.post(BASE + "intent/quote", json=req))
    assert not q["available"] and q["local"] == dict(
        layout=2, scene=1, teaser=True, sale=True
    )
    with pytest.raises(ValidationError):
        instructions.Suggestion(**q["local"], price=25)
