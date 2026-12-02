# ==============================================================================
# gen_fonts.py — roda no PC (não vai para o Pico). Gera as fontes bitmap do display.
#
#   python3 pc/gen_fonts.py
#
# Saída: fonts/s.bin, fonts/m.bin, fonts/l.bin, fonts/xl.bin (2 bits por pixel,
# anti-aliased). Formato (little-endian):
#   0   2B  magic "F2"
#   2   1B  altura da célula (px)
#   3   1B  linha de base dentro da célula
#   4   2B  quantidade de glifos N
#   6   N * 8B  entradas: u16 codepoint | u8 avanço | u8 reservado | u32 offset
#   ... dados: por glifo, altura * ceil(avanço/4) bytes, 4 pixels por byte (MSB 1º)
# Fonte usada: DejaVu Sans Bold (licença livre).
# ==============================================================================
import os
import struct
from PIL import Image, ImageDraw, ImageFont

FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "firmware", "fonts")

TEXT_CHARS = (
    " !%()+,-./0123456789:?@"
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "abcdefghijklmnopqrstuvwxyz"
    "°·–~"
    "ÁÀÂÃÉÊÍÓÔÕÚÇáàâãéêíóôõúç"
)
DIGITS = "0123456789-."

FONTS = [
    # nome, tamanho (px), caracteres
    ("s", 16, TEXT_CHARS),
    ("m", 24, TEXT_CHARS),
    ("l", 38, TEXT_CHARS),
    ("xl", 104, DIGITS),
]


def render(font, ch, ascent):
    adv = max(1, int(round(font.getlength(ch))))
    img = Image.new("L", (adv + 8, ascent + 40), 0)
    ImageDraw.Draw(img).text((4, ascent), ch, font=font, fill=255, anchor="ls")
    return adv, img


def build(name, size, chars):
    font = ImageFont.truetype(FONT_PATH, size)
    ascent, _ = font.getmetrics()
    glyphs = []
    top, bottom = 10 ** 6, -10 ** 6
    for ch in chars:
        adv, img = render(font, ch, ascent)
        bbox = img.getbbox()
        if bbox:
            top = min(top, bbox[1])
            bottom = max(bottom, bbox[3])
        glyphs.append((ch, adv, img))
    height = bottom - top
    base = ascent - top  # linha de base relativa ao topo da célula recortada
    entries, blob = [], bytearray()
    for ch, adv, img in glyphs:
        row_bytes = (adv + 3) // 4
        offset = len(blob)
        for y in range(top, bottom):
            for bx in range(row_bytes):
                b = 0
                for k in range(4):
                    x = bx * 4 + k
                    v = 0
                    if x < adv:
                        v = int(round(img.getpixel((x + 4, y)) / 85.0))
                    b = (b << 2) | v
                blob.append(b)
        entries.append((ord(ch), adv, offset))
    head = b"F2" + struct.pack("<BBH", height, base, len(entries))
    index = b"".join(struct.pack("<HBBI", cp, adv, 0, off) for cp, adv, off in entries)
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, name + ".bin")
    with open(path, "wb") as f:
        f.write(head + index + bytes(blob))
    print("{:3s} size={:3d} cell_h={:3d} glyphs={:3d} bytes={}".format(
        name, size, height, len(entries), len(head) + len(index) + len(blob)))


if __name__ == "__main__":
    for spec in FONTS:
        build(*spec)
