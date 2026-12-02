# ==============================================================================
# gc9a01.py — Driver GC9A01 (240x240 redondo, SPI) | EcoBreath | Pico 2W
#
# Toda a tela é montada num framebuffer na RAM (framebuf, em C) e enviada ao
# display numa única escrita SPI (~3 ms a 40 MHz). Por isso:
#   * nada pisca (o quadro só aparece pronto);
#   * transições são deslizes do quadro inteiro, sem "rasgar";
#   * desenhar é rápido: retângulos, elipses e texto são feitos pelo framebuf.
# Texto usa fontes bitmap anti-aliased (fonts/*.bin, ver ../pc/gen_fonts.py).
# ==============================================================================
import time
import struct
import framebuf
from micropython import const

_CASET = const(0x2A)
_RASET = const(0x2B)
_RAMWR = const(0x2C)
_MADCTL = const(0x36)
_COLMOD = const(0x3A)
_ROTATIONS = (0x48, 0x28, 0x88, 0xE8)

W = const(240)
H = const(240)


def rgb(r, g, b):
    """Cor RGB565 já com os bytes trocados: o framebuf guarda little-endian e o
    GC9A01 lê big-endian, então a troca é feita aqui, uma vez por cor."""
    c = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    return ((c & 0xFF) << 8) | (c >> 8)


def _unswap(c):
    return ((c & 0xFF) << 8) | (c >> 8)


def blend(fg, bg, a):
    """Mistura duas cores (formato de rgb()); a de 0 (bg) a 3 (fg)."""
    if a >= 3: return fg
    if a <= 0: return bg
    f, b = _unswap(fg), _unswap(bg)
    r = (((f >> 11) * a) + ((b >> 11) * (3 - a))) // 3
    g = ((((f >> 5) & 0x3F) * a) + (((b >> 5) & 0x3F) * (3 - a))) // 3
    bl = (((f & 0x1F) * a) + ((b & 0x1F) * (3 - a))) // 3
    c = (r << 11) | (g << 5) | bl
    return ((c & 0xFF) << 8) | (c >> 8)


class Font:
    """Fonte 2 bits/pixel. Cada glifo vira um FrameBuffer GS2_HMSB pronto
    para blit com paleta (carregado sob demanda e mantido em cache)."""

    def __init__(self, path):
        self._f = open(path, "rb")
        head = self._f.read(6)
        if head[:2] != b"F2":
            raise ValueError("fonte invalida: " + path)
        self.height = head[2]
        self.base = head[3]
        n = head[4] | (head[5] << 8)
        idx = self._f.read(n * 8)
        self._data = 6 + n * 8
        self._index = {}
        widest = 1
        for i in range(n):
            cp, adv, _, off = struct.unpack_from("<HBBI", idx, i * 8)
            self._index[cp] = (adv, off)
            widest = max(widest, adv)
        # buffer de trabalho do maior glifo + 1 FrameBuffer por largura usada
        self._gbuf = bytearray(((widest + 3) // 4) * self.height)
        self._gmv = memoryview(self._gbuf)
        self._gfb = {}

    def _entry(self, ch):
        e = self._index.get(ord(ch))
        return e if e else self._index.get(ord("-"))

    def width(self, text):
        w = 0
        for ch in text:
            e = self._entry(ch)
            if e: w += e[0]
        return w

    def glyph(self, ch):
        """(FrameBuffer, avanço) do caractere. Usa um único FrameBuffer de
        trabalho por fonte (pré-alocado): sem objetos novos por letra."""
        e = self._entry(ch)
        if e is None:
            return None, 0
        adv, off = e
        rb = (adv + 3) // 4
        n = rb * self.height
        self._f.seek(self._data + off)
        self._f.readinto(self._gmv[:n])
        g = self._gbuf
        for i in range(n):
            b = g[i]
            # gen_fonts grava o 1º pixel nos bits altos; GS2_HMSB lê os baixos
            g[i] = ((b & 3) << 6) | ((b & 12) << 2) | ((b & 48) >> 2) | (b >> 6)
        fb = self._gfb.get(rb)
        if fb is None:
            fb = framebuf.FrameBuffer(self._gbuf, rb * 4, self.height, framebuf.GS2_HMSB)
            self._gfb[rb] = fb
        return fb, adv


_RESERVED = None


def reserve():
    """Aloca o framebuffer (115 KB contínuos) o mais cedo possível, antes do
    Wi-Fi/TLS fragmentarem a memória. Chamado no topo do main.py."""
    global _RESERVED
    if _RESERVED is None:
        _RESERVED = bytearray(W * H * 2)
    return _RESERVED


class GC9A01:
    def __init__(self, spi, cs, dc, rst, rotation=0):
        self.spi = spi
        self.cs = cs
        self.dc = dc
        self.rst = rst
        self.width = W
        self.height = H
        self.rotation = rotation % 4
        self.cs.init(self.cs.OUT, value=1)
        self.dc.init(self.dc.OUT, value=0)
        self.rst.init(self.rst.OUT, value=1)
        self.buf = reserve()
        self.fb = framebuf.FrameBuffer(self.buf, W, H, framebuf.RGB565)
        self._pal_buf = bytearray(8)
        self._pal = framebuf.FrameBuffer(self._pal_buf, 4, 1, framebuf.RGB565)
        self._fonts = {}
        self._init_display()

    # ------------------------------------------------------------------ SPI
    def _cmd(self, cmd):
        self.dc.value(0); self.cs.value(0)
        self.spi.write(bytes((cmd,)))
        self.cs.value(1)

    def _data(self, data):
        self.dc.value(1); self.cs.value(0)
        self.spi.write(data)
        self.cs.value(1)

    def _init_display(self):
        self.rst.value(0); time.sleep_ms(100)
        self.rst.value(1); time.sleep_ms(100)
        seq = (
            (0xEF, b""), (0xEB, b"\x14"), (0xFE, b""), (0xEF, b""), (0xEB, b"\x14"),
            (0x84, b"\x40"), (0x85, b"\xFF"), (0x86, b"\xFF"), (0x87, b"\xFF"),
            (0x88, b"\x0A"), (0x89, b"\x21"), (0x8A, b"\x00"), (0x8B, b"\x80"),
            (0x8C, b"\x01"), (0x8D, b"\x01"), (0x8E, b"\xFF"), (0x8F, b"\xFF"),
            (0xB6, b"\x00\x00"),
            (_MADCTL, bytes((_ROTATIONS[self.rotation] | 0x08,))),
            (_COLMOD, b"\x05"),
            (0x90, b"\x08\x08\x08\x08"), (0xBD, b"\x06"), (0xBC, b"\x00"),
            (0xFF, b"\x60\x01\x04"), (0xC3, b"\x13"), (0xC4, b"\x13"), (0xC9, b"\x22"),
            (0xBE, b"\x11"), (0xE1, b"\x10\x0E"), (0xDF, b"\x21\x0c\x02"),
            (0xF0, b"\x45\x09\x08\x08\x26\x2A"), (0xF1, b"\x43\x70\x72\x36\x37\x6F"),
            (0xF2, b"\x45\x09\x08\x08\x26\x2A"), (0xF3, b"\x43\x70\x72\x36\x37\x6F"),
            (0xED, b"\x1B\x0B"), (0xAE, b"\x77"), (0xCD, b"\x63"),
            (0x70, b"\x07\x07\x04\x0E\x0F\x09\x07\x08\x03"), (0xE8, b"\x34"),
            (0x62, b"\x18\x0D\x71\xED\x70\x70\x18\x0F\x71\xEF\x70\x70"),
            (0x63, b"\x18\x11\x71\xF1\x70\x70\x18\x13\x71\xF3\x70\x70"),
            (0x64, b"\x28\x29\xF1\x01\xF1\x00\x07"),
            (0x66, b"\x3C\x00\xCD\x67\x45\x45\x10\x00\x00\x00"),
            (0x67, b"\x00\x3C\x00\x00\x00\x01\x54\x10\x32\x98"),
            (0x74, b"\x10\x85\x80\x00\x00\x4E\x00"), (0x98, b"\x3E\x07"),
            (0x35, b""), (0x21, b""),
        )
        for cmd, data in seq:
            self._cmd(cmd)
            if data: self._data(data)
        self._cmd(0x11); time.sleep_ms(120)
        self._cmd(0x29); time.sleep_ms(20)

    def _set_window(self, x0, y0, x1, y1):
        self._cmd(_CASET); self._data(struct.pack(">HH", x0, x1))
        self._cmd(_RASET); self._data(struct.pack(">HH", y0, y1))
        self._cmd(_RAMWR)

    def show(self, buf=None):
        """Envia um quadro inteiro (o framebuffer, por padrão) ao display."""
        self._set_window(0, 0, W - 1, H - 1)
        self.dc.value(1); self.cs.value(0)
        self.spi.write(buf if buf is not None else self.buf)
        self.cs.value(1)

    def show_band(self, y0, y1):
        """Envia as linhas [y0, y1) do framebuffer numa única escrita SPI."""
        y0 = max(0, y0); y1 = min(H, y1)
        if y1 <= y0: return
        self._set_window(0, y0, W - 1, y1 - 1)
        self.dc.value(1); self.cs.value(0)
        self.spi.write(memoryview(self.buf)[y0 * W * 2:y1 * W * 2])
        self.cs.value(1)

    def show_rows(self, y0, y1):
        """Envia só as linhas [y0, y1) do framebuffer (atualização parcial)."""
        y0 = max(0, y0); y1 = min(H, y1)
        if y1 <= y0: return
        self._set_window(0, y0, W - 1, y1 - 1)
        self.dc.value(1); self.cs.value(0)
        self.spi.write(memoryview(self.buf)[y0 * W * 2:y1 * W * 2])
        self.cs.value(1)

    # ------------------------------------------------------------- texto
    def font(self, name):
        f = self._fonts.get(name)
        if f is None:
            f = Font("fonts/{}.bin".format(name))
            self._fonts[name] = f
        return f

    def text_width(self, text, font="m"):
        return self.font(font).width(text)

    def draw_text(self, text, x, y, fg, bg, font="m"):
        """Escreve no framebuffer. y = topo da célula. Retorna a largura."""
        f = self.font(font)
        p = self._pal
        for i in range(4):
            p.pixel(i, 0, blend(fg, bg, i))
        fb = self.fb
        pen = x
        for ch in text:
            g, adv = f.glyph(ch)
            if g is None: continue
            fb.blit(g, pen, y, 0, p)      # índice 0 = transparente
            pen += adv
        return pen - x
