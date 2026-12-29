"""标题/文字水平移动指令只使用更细步幅与安全留白，不改动其他布局参数。"""

import pytest
from app.services.series import retouch, schema
from tests.test_series_import import ui
from tests.test_series_projects import action, build, make, prepared

TEXT_BASE = {"left": 0.069, "right": 0.563, "center": 0.075}
TEXT_WIDTH = {"left": 0.368, "right": 0.368, "center": 0.85}
SAFE = 0.03
STEP = 0.03


def text_box(style):
    left = TEXT_BASE[style.align] + style.text_x
    return left, left + TEXT_WIDTH[style.align]


@pytest.mark.parametrize(
    "align,phrase,axis",
    [
        ("left", "标题往左移", -1),
        ("left", "文字往右移", 1),
        ("right", "标题往右移", 1),
        ("right", "文案向左移动", -1),
        ("center", "字往左一点", -1),
        ("center", "标题往右移动", 1),
    ],
)
def test_heading_horizontal_first_move_is_finer_and_keeps_safe_margin(align, phrase, axis):
    base = schema.Style(align=align)
    moved = retouch.direction(phrase, base)
    delta = moved.text_x - base.text_x
    assert delta == pytest.approx(axis * STEP)
    # 初次移动可见且不贴边，留白严格大于最低安全线；商品和其他文字轴不变。
    left, right = text_box(moved)
    assert left > SAFE
    assert right < 1 - SAFE
    assert abs(left - TEXT_BASE[align]) == pytest.approx(STEP)
    assert (moved.x, moved.y, moved.scale, moved.text_y) == (
        base.x,
        base.y,
        base.scale,
        base.text_y,
    )


def test_heading_horizontal_clamps_to_safe_margin_by_align_and_block_width():
    left = schema.Style(align="left")
    for _ in range(4):
        left = retouch.direction("标题往左移", left)
    assert left.text_x == pytest.approx(SAFE - TEXT_BASE["left"])
    box_left, box_right = text_box(left)
    assert box_left == pytest.approx(SAFE)
    assert box_right <= 1 - SAFE
    # 到达边界后继续向外不再变化（保持旧的无变化提示链路）。
    assert retouch.direction("标题往左移", left).text_x == left.text_x

    right = schema.Style(align="right")
    for _ in range(4):
        right = retouch.direction("标题往右移", right)
    assert right.text_x == pytest.approx(1 - SAFE - TEXT_WIDTH["right"] - TEXT_BASE["right"])
    box_left, box_right = text_box(right)
    assert box_right == pytest.approx(1 - SAFE)
    assert box_left >= SAFE
    assert retouch.direction("标题往右移", right).text_x == right.text_x

    center = schema.Style(align="center")
    for _ in range(4):
        center = retouch.direction("标题往右移", center)
    assert center.text_x == pytest.approx(1 - SAFE - TEXT_WIDTH["center"] - TEXT_BASE["center"])
    box_left, box_right = text_box(center)
    assert box_right == pytest.approx(1 - SAFE)
    for _ in range(4):
        center = retouch.direction("标题往左移", center)
    assert center.text_x == pytest.approx(SAFE - TEXT_BASE["center"])
    box_left, box_right = text_box(center)
    assert box_left == pytest.approx(SAFE)
    assert box_left <= box_right <= 1 - SAFE


def test_heading_horizontal_never_reverses_an_already_out_of_bounds_old_style():
    # 旧稿/手动滑轨可能已在安全线外：继续向外保持原值，向内只走一个细步幅。
    old_left = schema.Style(align="left", text_x=-0.2)
    assert retouch.direction("标题往左移", old_left).text_x == pytest.approx(-0.2)
    assert retouch.direction("标题往右移", old_left).text_x == pytest.approx(-0.2 + STEP)

    old_right = schema.Style(align="right", text_x=0.2)
    assert retouch.direction("标题往右移", old_right).text_x == pytest.approx(0.2)
    assert retouch.direction("标题往左移", old_right).text_x == pytest.approx(0.2 - STEP)

    old_center_right = schema.Style(align="center", text_x=0.2)
    assert retouch.direction("标题往右移", old_center_right).text_x == pytest.approx(0.2)
    assert retouch.direction("标题往左移", old_center_right).text_x == pytest.approx(0.2 - STEP)

    old_center_left = schema.Style(align="center", text_x=-0.2)
    assert retouch.direction("标题往左移", old_center_left).text_x == pytest.approx(-0.2)
    assert retouch.direction("标题往右移", old_center_left).text_x == pytest.approx(-0.2 + STEP)

    # 手滑轨可到 schema 极值；继续向外不反向、不越界。
    max_left = schema.Style(align="left", text_x=0.42)
    assert retouch.direction("标题往右移", max_left).text_x == pytest.approx(0.42)
    min_right = schema.Style(align="right", text_x=-0.42)
    assert retouch.direction("标题往左移", min_right).text_x == pytest.approx(-0.42)


def test_mixed_heading_and_product_instructions_keep_product_and_vertical_steps():
    base = schema.Style(x=0.66, y=0.56, text_x=0.0, text_y=0.0, align="center")
    mixed = retouch.direction("标题往左移，商品往右移", base)
    assert mixed.text_x == pytest.approx(-STEP)
    assert mixed.x == pytest.approx(base.x + 0.07)
    assert mixed.y == base.y and mixed.text_y == base.text_y

    product_left = retouch.direction("商品往左移", base)
    assert product_left.x == pytest.approx(base.x - 0.07)
    assert product_left.text_x == base.text_x
    product_down = retouch.direction("主体往下移", base)
    assert product_down.y == pytest.approx(base.y + 0.07)
    assert product_down.text_x == base.text_x

    title_down = retouch.direction("标题往下移", base)
    assert title_down.text_y == pytest.approx(base.text_y + 0.07)
    assert title_down.text_x == base.text_x
    title_right = retouch.direction("文字往右移", base)
    assert title_right.text_x == pytest.approx(STEP)
    assert title_right.x == base.x


def test_no_change_at_safe_boundary_still_reports_old_message(ui):
    run = make(
        ui,
        build(
            ui,
            prepared(ui),
            targets=["scene"],
            style={"align": "right", "text_x": 0.039},
        ),
    )
    line = run["lines"][0]
    resp = action(
        ui,
        run,
        "change",
        version=line["version"],
        unit=line["unit"],
        key="scene",
        instruction="标题往右移",
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["message"] == "这项修改没有改变成片，请检查选中图位和参数"
