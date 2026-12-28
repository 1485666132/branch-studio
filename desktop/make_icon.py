# -*- coding: utf-8 -*-
"""生成剧情分支编辑器的程序图标 app.ico（多尺寸）。
用法: python make_icon.py
"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
S = 256
SS = 4  # 超采样倍数

BG = (19, 26, 36, 255)       # #131a24
EDGE = (44, 56, 72, 255)     # #2c3848
LINE = (124, 156, 255, 255)  # #7c9cff
C_START = (61, 220, 151, 255)   # #3ddc97
C_CHOICE = (255, 194, 71, 255)  # #ffc247
C_END = (255, 107, 139, 255)    # #ff6b8b


def rounded(draw, box, r, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)


def build(size):
    n = S * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = int(n * 0.055)
    rounded(d, (pad, pad, n - pad, n - pad), int(n * 0.235), fill=BG, outline=EDGE, width=int(n * 0.012))

    # 三个节点：左边起点，右边两个分支
    lx, ly = int(n * 0.295), int(n * 0.5)
    rx1, ry1 = int(n * 0.745), int(n * 0.285)
    rx2, ry2 = int(n * 0.745), int(n * 0.715)
    lw = int(n * 0.052)
    dot = int(n * 0.070)

    for (tx, ty) in ((rx1, ry1), (rx2, ry2)):
        d.line([(lx + dot * 0.55, ly), (tx - dot * 0.95, ty)], fill=LINE, width=lw, joint="curve")
    d.line([(lx + dot * 0.55, ly), (lx + dot * 0.55 + int(n * 0.06), ly)], fill=LINE, width=lw)

    def circle(cx, cy, r, fill):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill)

    r1 = int(dot * 0.5)
    ring = int(n * 0.014)
    for (cx, cy, color) in ((lx, ly, C_CHOICE), (rx1, ry1, C_START), (rx2, ry2, C_END)):
        circle(cx, cy, r1 + ring, BG)  # 深色描边，把连线从圆点后面切开
        circle(cx, cy, r1, color)

    return img.resize((size, size), Image.LANCZOS)


def main():
    sizes = [256, 128, 64, 48, 32, 24, 16]
    imgs = [build(s) for s in sizes]
    ico = os.path.join(HERE, "app.ico")
    imgs[0].save(ico, format="ICO", sizes=[(s, s) for s in sizes], append_images=imgs[1:])
    png = os.path.join(HERE, "icon-preview.png")
    build(256).save(png)
    print("wrote", ico, os.path.getsize(ico), "bytes")
    print("wrote", png)


if __name__ == "__main__":
    main()
