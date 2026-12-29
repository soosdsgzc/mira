"""Sheet formats, exact reference matching, safe updates and idempotence."""

import io
from zipfile import ZipFile

import pytest
from app.core.timeutil import new_id
from PIL import Image, ImageDraw

from tests.test_launch import daily, get, new_card, ok, query, save_plan

BASE = "/api/v1/studio-batch/"
SERIES = BASE + "series/"


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def upload(ui, name, color, folder=None):
    image = Image.new("RGBA", (300, 380))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((70, 30, 230, 358), radius=15, fill=color)
    draw.rectangle((94, 120, 206, 238), fill="white")
    draw.ellipse((138, 144, 162, 168), fill="#274b7c")
    data = io.BytesIO()
    image.save(data, "PNG")
    media = ok(ui.post(BASE + "sources", files={"file": (name, data.getvalue(), "image/png")}))
    return {"name": name, "key": media["key"], **({"folder": folder} if folder else {})}


def xlsx(first='<c r="A2" s="1"><v>1</v></c>', extra=None):
    data = io.BytesIO()
    with ZipFile(data, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr(
            "xl/workbook.xml", '<workbook xmlns:r="rel"><sheets><sheet r:id="id1"/></sheets></workbook>'
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships><Relationship Id="id1" Target="worksheets/sheet2.xml"/></Relationships>',
        )
        z.writestr("xl/sharedStrings.xml", "<sst><si><t>SKU</t></si><si><t>商品名</t></si></sst>")
        z.writestr(
            "xl/styles.xml",
            '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="000"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs></styleSheet>',
        )
        z.writestr(
            "xl/worksheets/sheet2.xml",
            f'<worksheet><sheetData><row><c t="s" r="A1"><v>0</v></c><c t="s" r="C1"><v>1</v></c></row><row>{first}<c t="inlineStr" r="C2"><is><t>微风</t></is></c></row></sheetData></worksheet>',
        )
        if extra:
            z.writestr(extra, "000")
    return data.getvalue()


def table(ui, name, data):
    return ui.post(SERIES + "sheet", files={"file": (name, data)})


def test_table_formats(ui):
    result = ok(table(ui, "商品.xlsx", xlsx()))
    assert result["mapping"] == {"sku": 0, "name": 2}
    assert result["rows"] == [["001", "", "微风"]]
    csv = ok(
        table(ui, "商品.csv", '\ufeff货号,商品名称,售价,卖点,主图\r\n001,"a,b",0,清香,L-1.png\n'.encode())
    )
    assert csv["rows"] == [["001", "a,b", "0", "清香", "L-1.png"]]
    assert csv["mapping"] == {"sku": 0, "name": 1, "price": 2, "selling": 3, "front": 4}


@pytest.mark.parametrize(
    "name,data",
    [
        ("a.csv", xlsx()),
        ("a.xls", b"aaa"),
        ("a.xlsx", b"PKnothing"),
        ("a.csv", b"bad"),
        ("a.csv", b"1,2\n" + b"a,b\n" * 31),
        ("a.xlsx", xlsx('<c r="A2"><f>1+1</f><v>2</v></c>')),
        ("a.xlsx", xlsx(extra="xl/vbaProject.bin")),
        ("../a.csv", b"sku,name\nA,B"),
        ("a.xlsx", xlsx(extra="../x")),
        ("a.csv", b"1,2\n\x00,3"),
    ],
)
def test_invalid_table(ui, name, data):
    res = table(ui, name, data)
    assert res.status_code in {415, 422}
    assert set(res.json()["error"]) == {"code", "message"}


def preview(ui, b):
    return ok(ui.post(SERIES + "import/preview", json=b))


def command(b, p, ids):
    return {"batch": b, "token": p["token"], "selected": ids, "confirmed": True, "request_id": new_id()}


def commit(ui, c):
    return ui.post(SERIES + "import/apply", json=c)


def test_match_and_preview_preserve(ui):
    plan = daily(ui)
    src = [
        upload(ui, "001_正面.png", "#325974"),
        upload(ui, "1.png", "red"),
        upload(ui, "side.png", "teal", "001"),
        upload(ui, "bad.png", "silver"),
    ]
    b = {
        "plan": plan["id"],
        "rows": [
            {"sku": "001", "name": "同名", "price": "0"},
            {"sku": "1", "name": "同名", "price": "12"},
            {"sku": "bad-match", "name": "无图"},
        ],
        "files": src,
    }
    p = preview(ui, b)
    assert [r["result"] for r in p["rows"]] == ["new", "new", "conflict"]
    assert p["unused"] == [3] and p["rows"][0]["matched"] == {"front": 0, "side": 2}
    assert query(ui, plan)["total"] == 0
    assert commit(ui, command(b, p, [0, 2])).status_code == 409
    c = command(b, p, [0, 1])
    assert commit(ui, {**c, "confirmed": False}).status_code == 409
    result = ok(commit(ui, c))
    assert result == ok(commit(ui, c)) and result["added"] == 2
    assert get(ui, plan, "001")["edition"]["price"] == "¥0"
    assert get(ui, save_plan(ui), "001")["edition"]["price"] == ""
    assert get(ui, plan, "1")["edition"]["price"] == "¥12"
    assert commit(ui, {**c, "request_id": new_id()}).status_code == 409
    assert preview(ui, b)["rows"][0]["result"] == "same"
    b["rows"][0].update(name="新名字", facts="20ml", price="22")
    p = preview(ui, b)
    assert len(p["rows"][0]["retain"]) == 2
    assert ok(commit(ui, command(b, p, [0])))["filled"] == 1
    kept = get(ui, plan, "001")
    assert kept["edition"]["price"] == "¥0" and kept["profile"]["card"]["facts"] == "20ml"
    assert kept["profile"]["card"]["name"] == "同名"


def test_manual_role_override_and_ambiguity(ui):
    plan = daily(ui)
    photos = [upload(ui, "X-1.png", "olive"), upload(ui, "X_正面.png", "purple")]
    rows = [{"sku": "X", "name": "试制"}, {"sku": "x", "name": "试制"}]
    b = {"plan": plan["id"], "rows": rows, "files": photos}
    assert all(r["result"] == "conflict" for r in preview(ui, b)["rows"])
    rows[0]["choices"] = {"front": 1}
    rows[1]["choices"] = {"front": 1}
    assert all(r["result"] == "conflict" for r in preview(ui, b)["rows"])
    rows[1]["choices"] = {"front": 0}
    p = preview(ui, b)
    assert all(r["result"] == "new" for r in p["rows"])
    assert ok(commit(ui, command(b, p, [1])))["added"] == 1
    assert get(ui, plan, "x")["profile"]["card"]["photos"][0]["key"] == photos[0]["key"]


def test_duplicate_price_stale_and_bad_skus(ui):
    plan = daily(ui)
    rows = [{"name": "试制", "sku": s} for s in ["1", "1 ", "=foo", "2", "3"]]
    rows[3]["price"] = "-10"
    b = {"plan": plan["id"], "rows": rows}
    p = preview(ui, b)
    assert [r["result"] for r in p["rows"]] == ["conflict"] * 4 + ["new"]
    new_card(ui, "3", "真实档案")
    assert commit(ui, command(b, p, [4])).status_code == 409
    assert query(ui, plan)["total"] == 1


def test_auth(client):
    assert table(client, "a.csv", b"a,b\nc,d").status_code == 401


def test_side_only_and_existing_angle_conflict(ui):
    plan = daily(ui)
    row = {"sku": "T01", "name": "山间"}
    batch = {"plan": plan["id"], "rows": [row], "files": [upload(ui, "T01_侧面.png", "red")]}
    p = preview(ui, batch)
    assert p["rows"][0]["result"] == "conflict" and "正面" in p["rows"][0]["reasons"][0]
    row["choices"] = {"front": None}
    p = preview(ui, batch)
    assert ok(commit(ui, command(batch, p, [0])))["added"] == 1
    first = get(ui, plan, "T01")["profile"]
    batch["files"] = [upload(ui, "T01_侧面.png", "blue")]
    p = preview(ui, batch)
    assert p["rows"][0]["result"] == "conflict"
    assert commit(ui, command(batch, p, [0])).status_code == 409
    row.update(choices={"side": None}, selling="静谧")
    p = preview(ui, batch)
    assert p["rows"][0]["result"] == "fill"
    assert ok(commit(ui, command(batch, p, [0])))["filled"] == 1
    assert get(ui, plan, "T01")["profile"]["card"]["photos"] == first["card"]["photos"]
