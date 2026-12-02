# Simulação de machine para rodar o firmware no MicroPython do PC (testes).
# O "display" é um framebuffer 240x240 RGB565 (big-endian, como o GC9A01 recebe).
FB = bytearray(240 * 240 * 2)
SPI_WRITES = [0]
SPI_FRAMES = [0]       # escritas de pixels (quadros ou faixas)
_PINS = {}
DC_PIN = 20            # config.PIN_DISP_DC


class Pin:
    IN = 0; OUT = 1; PULL_UP = 1
    IRQ_FALLING = 4; IRQ_RISING = 8

    def __init__(self, n, mode=None, pull=None, value=None):
        self.n = n; self._v = 1 if value is None else value; self._handler = None
        _PINS[n] = self

    def init(self, mode=None, value=None):
        if value is not None: self._v = value

    def value(self, v=None):
        if v is None: return self._v
        self._v = v

    def irq(self, trigger=0, handler=None, hard=False):
        self._handler = handler

    def sim_set(self, v):
        """Usado pelos testes: muda o nível do pino e dispara a IRQ."""
        if v != self._v:
            self._v = v
            if self._handler: self._handler(self)


class SPI:
    """Decodifica CASET/RASET/RAMWR do GC9A01 e escreve no FB."""

    def __init__(self, *a, **k):
        self.dc = None; self.win = (0, 0, 239, 239); self.pos = 0
        self._cmd = None; self._args = bytearray()

    def write(self, buf):
        SPI_WRITES[0] += 1
        if self.dc is None:
            self.dc = _PINS[DC_PIN]
        if self.dc.value() == 0:
            self._cmd = buf[0]; self._args = bytearray()
            if self._cmd == 0x2C: self.pos = 0
            return
        if self._cmd in (0x2A, 0x2B):
            self._args += buf
            if len(self._args) == 4:
                a = (self._args[0] << 8) | self._args[1]
                b = (self._args[2] << 8) | self._args[3]
                x0, y0, x1, y1 = self.win
                self.win = (a, y0, b, y1) if self._cmd == 0x2A else (x0, a, x1, b)
            return
        if self._cmd != 0x2C: return
        SPI_FRAMES[0] += 1
        x0, y0, x1, y1 = self.win
        w = x1 - x0 + 1
        n = len(buf) // 2
        if x0 == 0 and w == 240 and self.pos == 0:      # caminho rápido: linhas inteiras
            o = y0 * 480
            FB[o:o + len(buf)] = buf
            self.pos = n
            return
        mv = memoryview(buf)
        for i in range(n):
            p = self.pos; self.pos += 1
            x = x0 + p % w; y = y0 + p // w
            if 0 <= x < 240 and 0 <= y < 240:
                o = (y * 240 + x) * 2
                FB[o] = mv[2 * i]; FB[o + 1] = mv[2 * i + 1]


class ADC:
    def __init__(self, n): pass
    def read_u16(self): return int(3.85 / 2 / 3.3 * 65535)


class PWM:
    def __init__(self, p): pass
    def freq(self, f): pass
    def duty_u16(self, d): pass


class Timer:
    """Timer de um disparo, simulado: o callback roda dentro de time.sleep_ms
    quando o prazo vence (o firmware dorme em passos de 2 ms)."""
    ONE_SHOT = 0
    _pending = []

    def __init__(self, n=-1): pass

    def init(self, mode=0, period=0, callback=None):
        import time
        Timer._pending.append([time.ticks_add(time.ticks_ms(), period), callback, self])


def _run_timers():
    import time
    now = time.ticks_ms()
    for item in list(Timer._pending):
        if time.ticks_diff(now, item[0]) >= 0:
            Timer._pending.remove(item)
            item[1](item[2])


def disable_irq():
    return 0


def enable_irq(s):
    pass
