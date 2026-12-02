# ==============================================================================
# qr.py — gerador de QR Code mínimo para MicroPython (modo byte).
#
# Versões 1–5 com um único bloco de correção (nível M até a v3, L na v4/v5).
# Cabe com folga o que a telinha precisa:
#   "WIFI:S:EcoBreath-AP;T:nopass;;"   (30 bytes -> versão 3, 29x29)
#   "http://192.168.100.200/"          (23 bytes -> versão 2, 25x25)
#
#   size, modules = encode("http://192.168.0.42/")
#   modules[y * size + x] == 1  ->  módulo escuro
#
# Baseado no algoritmo de referência de Project Nayuki (QR Code generator,
# licença MIT), reduzido ao necessário e sem alocações grandes.
# ==============================================================================

# (versão, bits do nível no formato, palavras de dados, palavras de correção,
#  posição do padrão de alinhamento ou 0)
_VERSIONS = (
    (1, 0, 16, 10, 0),    # M
    (2, 0, 28, 16, 18),   # M
    (3, 0, 44, 26, 22),   # M
    (4, 1, 80, 20, 26),   # L
    (5, 1, 108, 26, 30),  # L
)

_EXP = bytearray(512)
_LOG = bytearray(256)


def _init_gf():
    x = 1
    for i in range(255):
        _EXP[i] = x
        _LOG[x] = i
        x <<= 1
        if x & 0x100:
            x ^= 0x11D
    for i in range(255, 512):
        _EXP[i] = _EXP[i - 255]


_init_gf()


def _mul(a, b):
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_divisor(degree):
    res = bytearray(degree)
    res[degree - 1] = 1
    root = 1
    for _ in range(degree):
        for j in range(degree):
            res[j] = _mul(res[j], root)
            if j + 1 < degree:
                res[j] ^= res[j + 1]
        root = _mul(root, 2)
    return res


def _rs_remainder(data, divisor):
    n = len(divisor)
    res = bytearray(n)
    for b in data:
        factor = b ^ res[0]
        for i in range(n - 1):
            res[i] = res[i + 1]
        res[n - 1] = 0
        for i in range(n):
            res[i] ^= _mul(divisor[i], factor)
    return res


def _pick_version(nbytes):
    for v in _VERSIONS:
        if nbytes <= v[2] - 2:          # 4 bits de modo + 8 de tamanho
            return v
    raise ValueError("texto grande demais para o QR ({} bytes)".format(nbytes))


def _codewords(data, data_cw):
    bits = []

    def put(val, n):
        for i in range(n - 1, -1, -1):
            bits.append((val >> i) & 1)

    put(0b0100, 4)                      # modo byte
    put(len(data), 8)
    for b in data:
        put(b, 8)
    cap = data_cw * 8
    put(0, min(4, cap - len(bits)))     # terminador
    while len(bits) % 8:
        bits.append(0)
    out = bytearray(data_cw)
    n = len(bits) // 8
    for i in range(n):
        v = 0
        for k in range(8):
            v = (v << 1) | bits[i * 8 + k]
        out[i] = v
    pad = 0xEC
    for i in range(n, data_cw):
        out[i] = pad
        pad = 0x11 if pad == 0xEC else 0xEC
    return out


def _mask_bit(m, x, y):
    if m == 0: return (x + y) % 2 == 0
    if m == 1: return y % 2 == 0
    if m == 2: return x % 3 == 0
    if m == 3: return (x + y) % 3 == 0
    if m == 4: return (x // 3 + y // 2) % 2 == 0
    if m == 5: return x * y % 2 + x * y % 3 == 0
    if m == 6: return (x * y % 2 + x * y % 3) % 2 == 0
    return ((x + y) % 2 + x * y % 3) % 2 == 0


class _Grid:
    def __init__(self, size):
        self.size = size
        self.mod = bytearray(size * size)
        self.fn = bytearray(size * size)

    def setf(self, x, y, dark):
        i = y * self.size + x
        self.mod[i] = 1 if dark else 0
        self.fn[i] = 1


def _draw_function(g, version, align):
    s = g.size
    for i in range(s):                  # padrões de temporização
        g.setf(6, i, i % 2 == 0)
        g.setf(i, 6, i % 2 == 0)
    for cx, cy in ((3, 3), (s - 4, 3), (3, s - 4)):   # localizadores + separadores
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                x, y = cx + dx, cy + dy
                if 0 <= x < s and 0 <= y < s:
                    d = max(abs(dx), abs(dy))
                    g.setf(x, y, d != 2 and d != 4)
    if align:                           # v2–v6: um único padrão de alinhamento
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                g.setf(align + dx, align + dy, max(abs(dx), abs(dy)) != 1)
    _draw_format(g, 0, 0)               # reserva a área do formato


def _draw_format(g, ecl_bits, mask):
    data = (ecl_bits << 3) | mask
    rem = data
    for _ in range(10):
        rem = (rem << 1) ^ ((rem >> 9) * 0x537)
    bits = ((data << 10) | rem) ^ 0x5412
    s = g.size

    def bit(i):
        return (bits >> i) & 1

    for i in range(6):
        g.setf(8, i, bit(i))
    g.setf(8, 7, bit(6))
    g.setf(8, 8, bit(7))
    g.setf(7, 8, bit(8))
    for i in range(9, 15):
        g.setf(14 - i, 8, bit(i))
    for i in range(8):
        g.setf(s - 1 - i, 8, bit(i))
    for i in range(8, 15):
        g.setf(8, s - 15 + i, bit(i))
    g.setf(8, s - 8, 1)                 # módulo escuro fixo


def _draw_codewords(g, cw):
    s = g.size
    total = len(cw) * 8
    i = 0
    right = s - 1
    while right >= 1:
        if right == 6:
            right = 5
        upward = ((right + 1) & 2) == 0
        for vert in range(s):
            y = s - 1 - vert if upward else vert
            for j in range(2):
                x = right - j
                k = y * s + x
                if not g.fn[k] and i < total:
                    g.mod[k] = (cw[i >> 3] >> (7 - (i & 7))) & 1
                    i += 1
        right -= 2


def _apply_mask(g, m):
    s = g.size
    for y in range(s):
        for x in range(s):
            k = y * s + x
            if not g.fn[k] and _mask_bit(m, x, y):
                g.mod[k] ^= 1


def _penalty(g):
    """Penalidades N1 (sequências), N2 (blocos 2x2) e N4 (equilíbrio)."""
    s, mod = g.size, g.mod
    p = 0
    for y in range(s):                  # N1 nas linhas
        run, last = 0, -1
        for x in range(s):
            v = mod[y * s + x]
            if v == last:
                run += 1
            else:
                if run >= 5: p += run - 2
                run, last = 1, v
        if run >= 5: p += run - 2
    for x in range(s):                  # N1 nas colunas
        run, last = 0, -1
        for y in range(s):
            v = mod[y * s + x]
            if v == last:
                run += 1
            else:
                if run >= 5: p += run - 2
                run, last = 1, v
        if run >= 5: p += run - 2
    for y in range(s - 1):              # N2
        for x in range(s - 1):
            k = y * s + x
            v = mod[k]
            if v == mod[k + 1] == mod[k + s] == mod[k + s + 1]:
                p += 3
    dark = sum(mod)                     # N4
    total = s * s
    k = (abs(dark * 20 - total * 10) + total - 1) // total - 1
    return p + max(0, k) * 10


def encode(text, tick=None):
    """Gera o QR de text (str). Retorna (size, modules). tick(), se dado, é
    chamado entre as máscaras (ponto de interrupção para o botão HOME)."""
    data = text.encode() if isinstance(text, str) else bytes(text)
    version, ecl_bits, data_cw, ec_cw, align = _pick_version(len(data))
    cw = _codewords(data, data_cw)
    ec = _rs_remainder(cw, _rs_divisor(ec_cw))
    g = _Grid(17 + 4 * version)
    _draw_function(g, version, align)
    _draw_codewords(g, cw + ec)
    best, best_p = 0, None
    for m in range(8):
        if tick:
            tick()
        _apply_mask(g, m)
        _draw_format(g, ecl_bits, m)
        p = _penalty(g)
        if best_p is None or p < best_p:
            best, best_p = m, p
        _apply_mask(g, m)               # desfaz
    _apply_mask(g, best)
    _draw_format(g, ecl_bits, best)
    return g.size, g.mod


def wifi_payload(ssid, password=None):
    """Texto padrão para o celular conectar no Wi-Fi ao ler o QR."""
    def esc(v):
        for c in "\\;,:\"":
            v = v.replace(c, "\\" + c)
        return v
    if password:
        return "WIFI:T:WPA;S:{};P:{};;".format(esc(ssid), esc(password))
    return "WIFI:T:nopass;S:{};;".format(esc(ssid))
