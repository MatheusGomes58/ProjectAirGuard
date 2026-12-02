# Converte tools/sim/out/*.raw (RGB565 big-endian 240x240) em PNG com a máscara
# redonda do display e um contorno do círculo seguro, e monta uma folha com todas.
# Uso: python3 pc/sim/to_png.py
import glob
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")


def load(path):
    raw = open(path, "rb").read()
    img = Image.new("RGB", (240, 240))
    px = img.load()
    for i in range(240 * 240):
        v = (raw[2 * i] << 8) | raw[2 * i + 1]
        r = (v >> 11) << 3; g = ((v >> 5) & 0x3F) << 2; b = (v & 0x1F) << 3
        px[i % 240, i // 240] = (r, g, b)
    return img


def clipped(img):
    """Pixels acesos fora do círculo físico (r=120) — seriam cortados."""
    px = img.load(); bad = 0
    for y in range(240):
        for x in range(240):
            if (x - 119.5) ** 2 + (y - 119.5) ** 2 > 120 ** 2 and sum(px[x, y]) > 60:
                bad += 1
    return bad


tiles = []
for path in sorted(glob.glob(os.path.join(OUT, "*.raw"))):
    name = os.path.basename(path)[:-4]
    img = load(path)
    bad = clipped(img)
    mask = Image.new("L", (240, 240), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, 239, 239), fill=255)
    round_img = Image.new("RGB", (240, 240), (40, 40, 40))
    round_img.paste(img, (0, 0), mask)
    round_img.save(os.path.join(OUT, name + ".png"))
    tiles.append((name, round_img, bad))
    print("{:16s} pixels fora do círculo: {}".format(name, bad))

cols = 4
rows = (len(tiles) + cols - 1) // cols
sheet = Image.new("RGB", (cols * 260, rows * 280), (24, 24, 24))
d = ImageDraw.Draw(sheet)
for i, (name, img, bad) in enumerate(tiles):
    x, y = (i % cols) * 260 + 10, (i // cols) * 280 + 10
    sheet.paste(img, (x, y))
    d.text((x, y + 245), "{}  fora={}".format(name, bad), fill=(220, 220, 220))
sheet.save(os.path.join(OUT, "_todas.png"))
print("folha:", os.path.join(OUT, "_todas.png"))
