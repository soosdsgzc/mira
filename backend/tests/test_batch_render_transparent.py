from __future__ import annotations

from PIL import Image

from app.services.batch_render import layout_board, render_batch_export


PAPER = (232, 228, 220)
RED = (205, 38, 40)


def transparent_source() -> Image.Image:
    image = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    # 商品一直贴到右边缘，5% 镜像会把它复制到右侧留白里
    image.paste((*RED, 255), (70, 20, 100, 80))
    return image


def test_transparent_png_composites_paper_and_does_not_mirror_product():
    board = layout_board(transparent_source(), 300, 100, {"fill": "extend", "paper": "#e8e4dc"})
    # 透明底应合成到所选底色，而不是转 RGB 后的黑色
    assert board.getpixel((50, 50)) == PAPER
    assert board.getpixel((110, 50)) == PAPER
    # 贴边商品只保留在原图位置（x=100..199），右侧留白不能被镜像出第二件商品
    assert board.getpixel((180, 50)) == RED
    assert board.getpixel((250, 50)) == PAPER
    assert board.getpixel((299, 50)) == PAPER

    solid = layout_board(
        transparent_source(), 100, 100, {"fill": "solid", "paper": "#112233"}
    )
    assert solid.getpixel((5, 5)) == (17, 34, 51)

    cover = layout_board(
        transparent_source(), 200, 100, {"fill": "cover", "paper": "#ff00ff"}
    )
    colors = {color for _, color in cover.getcolors(200 * 100)}
    assert (255, 0, 255) in colors
    assert (0, 0, 0) not in colors


def test_opaque_rgb_photo_keeps_existing_mirror_extension():
    source = Image.new("RGB", (100, 100), "white")
    source.paste(RED, (20, 20, 80, 80))
    board = layout_board(source, 300, 100, {"fill": "extend", "paper": "#112233"})
    assert board.getpixel((150, 50)) == RED
    # 普通不透明照片仍保持浅色边缘镜像（白边），不被纸张底色改写
    assert board.getpixel((50, 50)) == (255, 255, 255)
    assert board.getpixel((250, 50)) == (255, 255, 255)


def test_render_batch_export_with_transparent_source_uses_paper_and_no_mirror(tmp_path):
    source = tmp_path / "box-transparent.png"
    dest = tmp_path / "out.png"
    transparent_source().save(source)
    render_batch_export(
        source,
        dest,
        300,
        100,
        board={"fill": "extend", "paper": "#e8e4dc"},
        overlay={"enabled": False},
    )
    with Image.open(dest) as out:
        assert out.mode == "RGB"
        assert out.getpixel((50, 50)) == PAPER
        assert out.getpixel((250, 50)) == PAPER
        assert out.getpixel((180, 50))[:2] == RED[:2]


def test_mock_extension_stretches_only_outermost_background_pixel():
    source = Image.new("RGB", (100, 100), "white")
    # 模拟图左上角角标压在 5% 镜像带内；只允许保留在原处，不能被镜像/拉伸到边缘
    source.paste((20, 20, 20), (2, 2, 12, 8))
    board = layout_board(source, 300, 100, {"fill": "extend"}, mock=True)
    strip = board.crop((0, 0, 100, 100))
    assert (20, 20, 20) not in {color for _, color in strip.getcolors(100 * 100)}
    assert board.getpixel((103, 4)) == (20, 20, 20)

    vertical = layout_board(source, 100, 300, {"fill": "extend"}, mock=True)
    top = vertical.crop((0, 0, 100, 100))
    assert (20, 20, 20) not in {color for _, color in top.getcolors(100 * 100)}
    assert vertical.getpixel((4, 103)) == (20, 20, 20)


def test_render_batch_export_mock_source_does_not_copy_stamp_into_margin(tmp_path):
    source = tmp_path / "mock.png"
    dest = tmp_path / "out.png"
    image = Image.new("RGB", (100, 100), "white")
    image.paste((20, 20, 20), (2, 2, 12, 8))
    image.save(source)
    render_batch_export(
        source,
        dest,
        300,
        100,
        board={"fill": "extend"},
        overlay={"enabled": False},
        mock=True,
    )
    with Image.open(dest) as out:
        left_margin = out.crop((0, 0, 100, 100))
        assert not any(
            color[0] < 100 for _, color in left_margin.getcolors(100 * 100)
        )
        # 原角标仍保留在原图左上角，不裁去也不遮住
        assert out.getpixel((103, 4))[0] < 100
