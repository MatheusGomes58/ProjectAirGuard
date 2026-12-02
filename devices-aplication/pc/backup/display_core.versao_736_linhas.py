# ==============================================================================
# display_core.py — Core 0: Display GC9A01 + ENS160 + AHT21 + Bateria + Botão
# EcoBreath Merged | Raspberry Pi Pico 2W
#
# Telas (HOME = proxima tela, ciclica):
#   0 — AQI (tela inicial: AQI grande + eCO2/TVOC compactos)
#   1 — Temperatura (AHT21)
#   2 — Umidade (AHT21)
#   3 — Info WiFi
#   4 — Bateria
#
# Regras de desenho:
#   - Ao ENTRAR numa tela: desenho completo + animacao (arco/barras crescendo).
#   - Enquanto estiver nela: so o que mudou e redesenhado (caractere a
#     caractere, delta do arco, segmento da barra), sem animacao nem limpar.
#   - HOME (IRQ de hardware) interrompe qualquer desenho na hora.
# ==============================================================================
import machine
import micropython
import time
import math
from gc9a01 import GC9A01, BLACK, WHITE, GREEN, CYAN, RED, YELLOW, MAGENTA
from lib import shared_state
from lib.ens160_aht21 import SensorHub
from config import (PIN_SPI_SCK, PIN_SPI_MOSI, PIN_DISP_CS, PIN_DISP_DC,
                    PIN_DISP_RST, PIN_HOME_BTN, PIN_BATTERY,
                    PIN_I2C_SDA, PIN_I2C_SCL, I2C_FREQ, PIN_BACKLIGHT)

micropython.alloc_emergency_exception_buf(100)

# Paleta da interface (RGB565). Tokens do frontend AirGuard.
BG       = 0x0861  # #0a0f0d
PANEL    = 0x10C2  # #141a17
PANEL2   = 0x1944  # #1e2823
TEXT     = 0xF7BE  # #f0f4f2
MUTED    = 0x8CD2  # #8a9a92
LIME     = 0x064A  # #00c853
ACCENT   = 0x7A95  # #69f0ae
RED_UI   = 0xFA8A  # #ff5252
YELLOW_UI = 0xFEA8 # #ffd740
ORANGE   = 0xFD24  # #ffa726
BLUE     = 0x453E  # #42a5f5
GOOD     = 0x65CD  # #66bb6a

# --- Globals ---
tft         = None
sensor_hub  = None
battery_adc = None
home_btn    = None

# --- Screen state ---
screen_index  = 0
TOTAL_SCREENS = 5          # 0=AQI 1=Temp 2=Umidade 3=WiFi 4=Bateria
energy_saver = False
display_enabled = True
display_theme = "dark"
display_language = "pt"
display_unlocked = False
energy_sleeping = False
energy_sleep_deadline = 0
ENERGY_SCREEN_TIMEOUT = 10000
backlight_pwm = None
SENSOR_INTERVAL   = 1000   # so le o cache; redesenha apenas se mudou
BATTERY_INTERVAL  = 2000

# Widgets da tela atual (recriados a cada entrada em tela).
_w = {}

# Largura do caractere do driver: 5 px de glifo + 1 px de espaco.
CHAR_W = 6

BATTERY_TABLE = [
    (4.029, 100), (3.960, 90), (3.918, 80), (3.866, 70),
    (3.805, 60), (3.755, 50), (3.700, 40), (3.640, 30),
    (3.539, 20), (3.482, 10), (2.9, 0),
]

# Mapeamento AQI UBA (1–5) → texto + cor
AQI_LABELS = {
    1: ("Excelente", LIME),
    2: ("Bom",       GOOD),
    3: ("Regular",   YELLOW_UI),
    4: ("Ruim",      ORANGE),
    5: ("Pessimo",   RED_UI),
}


# ==============================================================================
# Botao HOME — IRQ de hardware (hard=True) com debounce por estado
# ==============================================================================
# Por que hard=True: com IRQ "soft" o MicroPython agenda o handler para depois
# (e pode atrasar enquanto o SPI ou o Core 1 estao ocupados). Quando ele roda,
# um toque rapido ja terminou, pin.value() le 1 e o toque se perde — era isso
# que obrigava a apertar varias vezes. O handler hard roda em microssegundos.
#
# Debounce: a primeira borda depois de HOME_DEBOUNCE_MS de linha estavel e
# uma transicao real; o handler hard le o pino microssegundos depois, entao
# o nivel ja e o novo. Nivel 0 = apertou -> evento. Bordas seguintes dentro
# da janela (quique da pressao ou da soltura) sao ignoradas.
HOME_DEBOUNCE_MS = 50
EVT_NONE, EVT_NEXT = 0, 1
_btn_event     = EVT_NONE
_btn_last_edge = 0
_animate       = False    # True so durante a entrada em uma tela
_armed         = False    # True so no loop principal (splash nao aborta)


class HomeInterrupt(BaseException):  # nao e engolida por 'except Exception'
    """Levantada pelo desenho quando HOME e pressionado."""


def _home_isr(pin):
    # Contexto de interrupcao: nada de alocar memoria, so inteiros pequenos.
    global _btn_event, _btn_last_edge
    now = time.ticks_ms()
    quiet = time.ticks_diff(now, _btn_last_edge) >= HOME_DEBOUNCE_MS
    _btn_last_edge = now
    if quiet and pin.value() == 0:
        _btn_event = EVT_NEXT


def take_button_event():
    """Le e limpa o evento do botao de forma atomica."""
    global _btn_event
    st = machine.disable_irq()
    ev = _btn_event
    _btn_event = EVT_NONE
    machine.enable_irq(st)
    return ev


def _install_interrupt_hooks(t):
    """Todo desenho passa por fill_rect/fill. Se HOME foi pressionado, a
    excecao sobe ate o loop principal e o desenho em curso e abandonado."""
    orig_rect, orig_fill = t.fill_rect, t.fill
    def fill_rect(*a):
        if _armed and _btn_event:
            raise HomeInterrupt()
        orig_rect(*a)
    def fill(*a):
        if _armed and _btn_event:
            raise HomeInterrupt()
        orig_fill(*a)
    t.fill_rect = fill_rect
    t.fill = fill


def init_display():
    """Inicializa SPI, display, I2C e botão. Chamado antes do WiFi."""
    global tft, sensor_hub, battery_adc, home_btn, backlight_pwm
    global _btn_last_edge

    spi = machine.SPI(
        0,
        baudrate=40000000,
        sck=machine.Pin(PIN_SPI_SCK),
        mosi=machine.Pin(PIN_SPI_MOSI)
    )
    cs  = machine.Pin(PIN_DISP_CS,  machine.Pin.OUT)
    dc  = machine.Pin(PIN_DISP_DC,  machine.Pin.OUT)
    rst = machine.Pin(PIN_DISP_RST, machine.Pin.OUT)
    tft = GC9A01(spi, cs, dc, rst)
    _install_interrupt_hooks(tft)

    i2c        = machine.I2C(0, sda=machine.Pin(PIN_I2C_SDA),
                              scl=machine.Pin(PIN_I2C_SCL), freq=I2C_FREQ)
    sensor_hub = SensorHub(i2c)

    battery_adc = machine.ADC(PIN_BATTERY)
    home_btn    = machine.Pin(PIN_HOME_BTN, machine.Pin.IN, machine.Pin.PULL_UP)
    _btn_last_edge = time.ticks_add(time.ticks_ms(), -1000)
    home_btn.irq(handler=_home_isr,
                 trigger=machine.Pin.IRQ_FALLING | machine.Pin.IRQ_RISING,
                 hard=True)
    if PIN_BACKLIGHT is not None:
        backlight_pwm = machine.PWM(machine.Pin(PIN_BACKLIGHT))
        backlight_pwm.freq(1000)
        set_display_brightness(100)
def tft_text(text, x, y, color, scale=2):
    tft.text(text, x, y, mono_color(color), scale=scale)

def mono_color(color):
    """Converte a interface para preto/branco no modo economico."""
    if not energy_saver:
        return color
    if color in (BG, BLACK, PANEL, PANEL2):
        return BLACK
    if color in (MUTED, BLUE, CYAN):
        return 0x8410
    return WHITE

def set_display_brightness(level):
    """Backlight opcional; sem GPIO a economia visual continua funcionando."""
    if backlight_pwm is not None:
        level = max(0, min(100, level))
        backlight_pwm.duty_u16(int(65535 * level / 100))

def apply_display_theme():
    """Usa a mesma leitura de tema do painel, com contraste para o TFT."""
    global BG, PANEL, PANEL2, TEXT, MUTED
    if display_theme == "light":
        BG, PANEL, PANEL2 = 0xFFFF, 0xEF7D, 0xD6BA
        TEXT, MUTED = 0x18E3, 0x632C
    else:
        BG, PANEL, PANEL2 = 0x0861, 0x10C2, 0x1944
        TEXT, MUTED = 0xF7BE, 0x8CD2

def tft_center(text, y, color, scale=1):
    """Centraliza texto usando a fonte bitmap de 8 px do driver."""
    x = max(0, (240 - len(str(text)) * CHAR_W * scale) // 2)
    tft_text(str(text), x, y, color, scale)


def tr(key):
    labels = {
        "pt": {"temp":"TEMPERATURA", "hum":"UMIDADE", "air":"QUALIDADE DO AR", "wifi":"CONECTIVIDADE", "battery":"BATERIA", "waiting":"AGUARDANDO", "connected":"CONECTADO", "ap":"MODO AP", "co2":"eCO2"},
        "en": {"temp":"TEMPERATURE", "hum":"HUMIDITY", "air":"AIR QUALITY", "wifi":"CONNECTIVITY", "battery":"BATTERY", "waiting":"WAITING", "connected":"CONNECTED", "ap":"AP MODE", "co2":"eCO2"},
        "es": {"temp":"TEMPERATURA", "hum":"HUMEDAD", "air":"CALIDAD DEL AIRE", "wifi":"CONECTIVIDAD", "battery":"BATERIA", "waiting":"ESPERANDO", "connected":"CONECTADO", "ap":"MODO AP", "co2":"eCO2"}
    }
    return labels.get(display_language, labels["pt"]).get(key, key)

def load_display_preferences():
    """Aplica preferencias do servidor sem reinicializar o display."""
    global energy_saver, display_unlocked, display_enabled, display_theme, display_language
    global energy_sleeping, energy_sleep_deadline
    prefs = shared_state.get_preferences()
    enabled = prefs.get("energy_saver", False)
    new_display_enabled = prefs.get("display_enabled", True)
    new_theme = prefs.get("theme", "dark")
    new_language = prefs.get("language", "pt")
    changed = (enabled != energy_saver or new_display_enabled != display_enabled or
               new_theme != display_theme or new_language != display_language)
    if changed:
        energy_saver = enabled
        display_enabled = new_display_enabled
        display_theme = new_theme
        display_language = new_language
        display_unlocked = False
        energy_sleeping = False
        energy_sleep_deadline = time.ticks_add(time.ticks_ms(), ENERGY_SCREEN_TIMEOUT)
        apply_display_theme()
        set_display_brightness(0 if not display_enabled else (18 if enabled else 100))
    return changed


def read_battery_voltage():
    return battery_adc.read_u16() * 3.3 / 65535 * 2

def voltage_to_percent(voltage):
    for v, p in BATTERY_TABLE:
        if voltage >= v: return p
    return 0

def get_battery_color(pct):
    if pct <= 20: return RED_UI
    elif pct < 50: return ORANGE
    return LIME

def draw_filled_circle(cx, cy, r, color):
    c = mono_color(color)
    for dy in range(-r, r + 1):
        dx = int((r * r - dy * dy) ** 0.5)
        tft.fill_rect(cx - dx, cy + dy, 2 * dx + 1, 1, c)

def draw_circle_outline(cx, cy, r, color, thickness=1):
    """Anel desenhado por linhas horizontais (2 trechos por linha)."""
    c = mono_color(color)
    ri = r - thickness
    for dy in range(-r, r + 1):
        xo = int((r * r - dy * dy) ** 0.5)
        xi = int((ri * ri - dy * dy) ** 0.5) + 1 if abs(dy) <= ri else 0
        if xi == 0:
            tft.fill_rect(cx - xo, cy + dy, 2 * xo + 1, 1, c)
        else:
            tft.fill_rect(cx - xo, cy + dy, xo - xi + 1, 1, c)
            tft.fill_rect(cx + xi, cy + dy, xo - xi + 1, 1, c)

def draw_indicators(active):
    tft.fill_rect(42, 218, 156, 1, mono_color(PANEL2))
    cx = 120; y = 220; s = 12
    for i in range(TOTAL_SCREENS):
        x = cx - ((TOTAL_SCREENS - 1) * s) // 2 + i * s
        if i == active:
            draw_filled_circle(x, y, 4, LIME)
        else:
            draw_filled_circle(x, y, 2, MUTED)

def draw_header(title, subtitle, active):
    """Fundo + cabecalho. So roda ao entrar na tela."""
    tft.fill(mono_color(BG))
    draw_circle_outline(120, 120, 116, PANEL2, 1)
    tft.fill_rect(72, 8, 96, 3, mono_color(LIME))
    tft_center("ECOBREATH", 16, LIME, 1)
    title_scale = 2 if len(title) * CHAR_W * 2 <= 150 else 1
    tft_center(title, 30, TEXT, title_scale)
    if subtitle:
        tft_center(subtitle, 52, MUTED, 2)
    draw_indicators(active)


# ==============================================================================
# Widgets com atualizacao parcial
# ==============================================================================
class Text:
    """Texto centralizado em (cx, y) que so redesenha o que mudou.

    Mesmo tamanho e cor: troca apenas os caracteres diferentes.
    Caso contrario: apaga so a caixa do texto antigo e escreve o novo.
    """
    def __init__(self, cx, y, scale, bg=None):
        self.cx, self.y, self.scale, self.bg = cx, y, scale, bg
        self.s = None; self.c = None; self.x = 0
        self.max_chars = max(1, (min(cx, 240 - cx) * 2) // (CHAR_W * scale))

    def set(self, s, color):
        s = str(s)
        if len(s) > self.max_chars:
            s = s[:self.max_chars - 1] + "~"
        if s == self.s and color == self.c:
            return
        sc = self.scale; cw = CHAR_W * sc; h = 7 * sc
        bg = mono_color(BG if self.bg is None else self.bg)
        fg = mono_color(color)
        x = max(0, self.cx - (len(s) * cw) // 2)
        old = self.s
        if old is not None and len(old) == len(s) and color == self.c:
            for i in range(len(s)):
                if s[i] != old[i]:
                    xi = x + i * cw
                    tft.fill_rect(xi, self.y, cw, h, bg)
                    tft.text(s[i], xi, self.y, fg, sc)
        else:
            if old:
                tft.fill_rect(self.x, self.y, len(old) * cw, h, bg)
            tft.text(s, x, self.y, fg, sc)
        self.s, self.c, self.x = s, color, x


# Tabela de seno/cosseno (passo de 3 graus) calculada uma vez.
_COS = [math.cos(a * math.pi / 180) for a in range(0, 360, 3)]
_SIN = [math.sin(a * math.pi / 180) for a in range(0, 360, 3)]
_ARC_BASE = (360 - 230) // 3     # indice de -230 graus
_ARC_MAX = 280 // 3              # arco de 280 graus

class Arc:
    """Arco de progresso sobre um anel. Atualiza so a diferenca."""
    def __init__(self, cx, cy, r):
        self.cx, self.cy, self.r = cx, cy, r
        self.steps = 0; self.c = None

    def draw_track(self):
        draw_circle_outline(self.cx, self.cy, self.r, PANEL2, 4)

    def _pts(self, a, b, color):
        c = mono_color(color); n = len(_COS); rr = self.r - 1
        for k in range(a, b):
            i = (_ARC_BASE + k) % n
            x = int(self.cx + rr * _COS[i]); y = int(self.cy + rr * _SIN[i])
            tft.fill_rect(x - 1, y - 1, 3, 3, c)
            if _animate and k % 8 == 7:
                time.sleep_ms(4)       # arco "cresce" so ao entrar na tela

    def set(self, progress, color):
        progress = max(0.0, min(1.0, progress))
        steps = int(_ARC_MAX * progress) + 1
        if color != self.c:
            self._pts(0, steps, color)
            if self.steps > steps:
                self._pts(steps, self.steps, PANEL2)
        elif steps > self.steps:
            self._pts(self.steps, steps, color)
        elif steps < self.steps:
            self._pts(steps, self.steps, PANEL2)
            self._pts(steps - 1, steps, color)   # repara a ponta
        self.steps, self.c = steps, color


# ==============================================================================
# Tela 0 — AQI (inicial)
# ==============================================================================
SEG_W, SEG_GAP, SEG_Y = 26, 4, 154
SEG_X0 = 120 - (5 * SEG_W + 4 * SEG_GAP) // 2

def enter_aqi():
    tft.fill(mono_color(BG))
    draw_circle_outline(120, 120, 116, PANEL2, 1)
    tft.fill_rect(72, 8, 96, 3, mono_color(LIME))
    tft_center("AQI", 16, MUTED, 3)
    draw_indicators(0)
    _w["val"] = Text(120, 52, 9)
    _w["lbl"] = Text(120, 122, 3)
    _w["co2"] = Text(120, 172, 2)
    _w["voc"] = Text(120, 190, 2)
    _w["seg"] = [None] * 5
    update_aqi()

def update_aqi():
    _, _, aqi, tvoc, eco2 = shared_state.get_sensor_data()
    if aqi is not None:
        label, color = AQI_LABELS.get(aqi, ("--", TEXT))
        value = str(aqi)
    else:
        label, color, value = "AGUARDANDO", YELLOW_UI, "--"
    _w["val"].set(value, color)
    _w["lbl"].set(label.upper(), color)
    seg = _w["seg"]
    for i in range(5):
        c = color if (aqi is not None and i < aqi) else PANEL2
        if seg[i] != c:
            tft.fill_rect(SEG_X0 + i * (SEG_W + SEG_GAP), SEG_Y, SEG_W, 9, mono_color(c))
            seg[i] = c
            if _animate and c != PANEL2:
                time.sleep_ms(30)
    _w["co2"].set("eCO2 {}".format(eco2) if eco2 is not None else "eCO2 --", BLUE)
    _w["voc"].set("TVOC {}".format(tvoc) if tvoc is not None else "TVOC --", ORANGE)


# ==============================================================================
# Telas 1/2 — Temperatura e Umidade (gauge grande)
# ==============================================================================
GAUGE_CX, GAUGE_CY, GAUGE_R = 120, 136, 62

def _enter_gauge(title, label, active):
    draw_header(title, "AHT21", active)
    arc = Arc(GAUGE_CX, GAUGE_CY, GAUGE_R)
    arc.draw_track()
    _w["arc"] = arc
    tft_center(label, GAUGE_CY - 36, MUTED, 2)
    _w["val"] = Text(GAUGE_CX, GAUGE_CY - 6, 4)

def enter_temp():
    _enter_gauge(tr("temp"), "TEMP C", 1)
    update_temp()

def update_temp():
    temp = shared_state.get_sensor_data()[0]
    if temp is None:
        _w["arc"].set(0, ORANGE); _w["val"].set("--", MUTED)
    else:
        _w["arc"].set((temp - 10.0) / 30.0, ORANGE)
        _w["val"].set("{:.1f}".format(temp), ORANGE)

def enter_hum():
    _enter_gauge(tr("hum"), "UMID", 2)
    update_hum()

def update_hum():
    hum = shared_state.get_sensor_data()[1]
    if hum is None:
        _w["arc"].set(0, BLUE); _w["val"].set("--", MUTED)
    else:
        _w["arc"].set(hum / 100.0, BLUE)
        _w["val"].set("{:.0f}%".format(hum), BLUE)


# ==============================================================================
# Tela 3 — WiFi (painel so muda quando status/rede/IP mudam)
# ==============================================================================
def enter_wifi():
    draw_header(tr("wifi"), "WI-FI", 3)
    _w["sig"] = None
    update_wifi()

def update_wifi():
    status, ssid, ip = shared_state.get_wifi_state()
    if status != "CONNECTED":
        from lib import wifi_manager as wifi
        ip = wifi.get_ap_ip()
    sig = (status, ssid, ip)
    if sig == _w["sig"]:
        return
    _w["sig"] = sig
    tft.fill_rect(18, 82, 204, 116, mono_color(PANEL))
    def line(txt, y, color):
        Text(120, y, 2, PANEL).set(txt, color)
    if status == "CONNECTED":
        line("OK " + tr("connected"), 88, LIME)
        line("REDE", 112, MUTED); line(ssid, 130, TEXT)
        line("IP", 154, MUTED); line(ip, 172, BLUE)
    elif status == "CONNECTING":
        line("CONECTANDO", 126, YELLOW_UI)
    else:
        line(tr("ap"), 92, YELLOW_UI); line("EcoBreath-AP", 122, TEXT)
        line("IP", 148, MUTED); line(ip, 166, BLUE)


# ==============================================================================
# Tela 4 — Bateria
# ==============================================================================
BAT_X, BAT_Y, BAT_W, BAT_H = 58, 62, 124, 56

def _read_battery():
    vbat = read_battery_voltage()
    pct = voltage_to_percent(vbat)
    shared_state.set_battery_data(vbat, pct)
    return vbat, pct

def enter_battery():
    draw_header(tr("battery"), "", 4)
    tft.fill_rect(BAT_X, BAT_Y, BAT_W, BAT_H, mono_color(PANEL2))
    tft.fill_rect(BAT_X + BAT_W, BAT_Y + 17, 7, 22, mono_color(PANEL2))
    _w["fill"] = 0; _w["c"] = None
    _w["pct"] = Text(120, 140, 3)
    _w["volt"] = Text(120, 172, 2)
    update_battery()

def update_battery():
    vbat, pct = _read_battery()
    color = get_battery_color(pct)
    inner = BAT_W - 10
    new = int(inner * pct / 100)
    old = _w["fill"]
    x, y, h = BAT_X + 5, BAT_Y + 5, BAT_H - 10
    if color != _w["c"]:
        tft.fill_rect(x, y, inner, h, mono_color(PANEL2))
        if _animate:
            for f in range(0, new, 12):
                tft.fill_rect(x + f, y, min(12, new - f), h, mono_color(color))
                time.sleep_ms(15)
        elif new:
            tft.fill_rect(x, y, new, h, mono_color(color))
    elif new > old:
        tft.fill_rect(x + old, y, new - old, h, mono_color(color))
    elif new < old:
        tft.fill_rect(x + new, y, old - new, h, mono_color(PANEL2))
    _w["fill"], _w["c"] = new, color
    _w["pct"].set("{}%".format(pct), color)
    _w["volt"].set("{:.2f} V".format(vbat), TEXT)


# ==============================================================================
# Modo economia (AMOLED)
# ==============================================================================
def enter_energy():
    global energy_sleeping, energy_sleep_deadline
    energy_sleeping = False
    energy_sleep_deadline = time.ticks_add(time.ticks_ms(), ENERGY_SCREEN_TIMEOUT)
    set_display_brightness(18 if display_enabled else 0)
    tft.fill(BLACK)
    draw_circle_outline(120, 120, 116, WHITE, 1)
    tft.fill_rect(82, 8, 76, 2, WHITE)
    tft_center("ECONOMIA", 18, WHITE, 2)
    tft_center("MODO AMOLED", 47, 0x8410, 1)
    for key, cx, label in (("t", 70, "TEMP C"), ("h", 170, "UMID")):
        arc = Arc(cx, 124, 40); arc.draw_track()
        _w["a" + key] = arc
        Text(cx, 105, 1, BLACK).set(label, MUTED)
        _w["v" + key] = Text(cx, 125, 2, BLACK)
    _w["bat"] = Text(120, 178, 2, BLACK)
    tft_center("HOME: DESBLOQUEAR", 201, 0x8410, 1)
    update_energy()

def update_energy():
    temp, hum, _, _, _ = shared_state.get_sensor_data()
    _, pct = shared_state.get_battery_data()
    _w["at"].set(((temp - 10) / 30) if temp is not None else 0, WHITE)
    _w["vt"].set("{:.1f}".format(temp) if temp is not None else "--", WHITE)
    _w["ah"].set((hum / 100) if hum is not None else 0, WHITE)
    _w["vh"].set("{:.0f}%".format(hum) if hum is not None else "--", WHITE)
    _w["bat"].set("BATERIA {}".format("{}%".format(pct) if pct is not None else "--"), WHITE)


# ==============================================================================
# Dispatcher
# ==============================================================================
_ENTER  = (enter_aqi, enter_temp, enter_hum, enter_wifi, enter_battery)
_UPDATE = (update_aqi, update_temp, update_hum, update_wifi, update_battery)

def _in_energy():
    return energy_saver and not display_unlocked

def draw_screen(animate=False):
    """Desenho completo da tela atual. animate=True so ao trocar de tela."""
    global _animate
    _w.clear()
    _animate = animate
    try:
        if _in_energy():
            enter_energy()
        else:
            _ENTER[screen_index]()
    finally:
        _animate = False

def update_screen():
    """Atualizacao parcial: sem limpar a tela e sem animacao."""
    if not _w:
        return
    if _in_energy():
        update_energy()
    else:
        _UPDATE[screen_index]()

# ==============================================================================
# Logo
# ==============================================================================
def draw_logo(cx, cy, zoom=1):
    """Exibe o logo.bin RGB565 centrado, com ampliacao opcional."""
    LOGO_W = 80
    LOGO_H = 80
    x0 = cx - (LOGO_W * zoom) // 2
    y0 = cy - (LOGO_H * zoom) // 2
    try:
        with open('logo.bin', 'rb') as f:
            if zoom == 1:
                tft._set_window(x0, y0, x0 + LOGO_W - 1, y0 + LOGO_H - 1)
                tft.dc.value(1)
                tft.cs.value(0)
                while True:
                    chunk = f.read(512)
                    if not chunk: break
                    tft.spi.write(chunk)
                tft.cs.value(1)
                return

            # Amplia cada pixel sem precisar carregar o arquivo inteiro na RAM.
            tft._set_window(x0, y0, x0 + LOGO_W * zoom - 1, y0 + LOGO_H * zoom - 1)
            tft.dc.value(1)
            tft.cs.value(0)
            for _ in range(LOGO_H):
                src = f.read(LOGO_W * 2)
                row = bytearray()
                for i in range(0, len(src), 2):
                    for _ in range(zoom):
                        row.append(src[i]); row.append(src[i + 1])
                for _ in range(zoom):
                    tft.spi.write(row)
            tft.cs.value(1)
    except OSError:
        tft_text("ECO", cx - 18, cy - 7, LIME, 2)
    finally:
        tft.cs.value(1)


# ==============================================================================
# Splash + Start
# ==============================================================================
def draw_splash():
    tft.fill(mono_color(BG))
    draw_logo(120, 85)
    tft_center("EcoBreath", 145, LIME, 2)
    tft_center("AIR MONITOR", 170, BLUE, 1)
    tft.fill_rect(72, 196, 96, 3, mono_color(LIME))
    time.sleep(3)


def draw_screen_start():
    tft.fill(mono_color(BG))
    draw_logo(120, 75)
    tft_center("EcoBreath", 130, LIME, 2)
    tft_center("MONITORAMENTO DE AR", 163, TEXT, 1)
    tft_center("PRESSIONE HOME", 190, BLUE, 1)



def wait_for_home():
    take_button_event()          # descarta eventos antigos
    while take_button_event() == EVT_NONE:
        time.sleep_ms(5)


# ==============================================================================
# Main Loop (Core 0)
# ==============================================================================
def _handle_button():
    """Acao do HOME. Retorna True se havia evento."""
    global screen_index, display_enabled, energy_sleeping
    if not take_button_event():
        return False
    display_enabled = True
    if energy_saver:
        # HOME e o unico comando que acorda a tela no modo economico.
        energy_sleeping = False
        set_display_brightness(18)
    else:
        screen_index = (screen_index + 1) % TOTAL_SCREENS
    draw_screen(animate=True)
    return True


def run():
    global energy_sleeping, display_unlocked, _armed

    load_display_preferences()
    take_button_event()
    _armed = True
    try:
        draw_screen(animate=True)
    except HomeInterrupt:
        pass

    now = time.ticks_ms()
    last_pref = last_sensor = last_bat = now

    while True:
        try:
            # 1) HOME sempre primeiro. Se chegar outro toque durante o desenho,
            #    HomeInterrupt aborta e o laco volta aqui na hora.
            if _handle_button():
                continue

            now = time.ticks_ms()

            if time.ticks_diff(now, last_pref) >= 1000:
                last_pref = now
                if load_display_preferences():
                    draw_screen()            # tema/idioma: redesenho sem animacao
                    continue

            if energy_saver and not energy_sleeping and \
                    time.ticks_diff(now, energy_sleep_deadline) >= 0:
                energy_sleeping = True
                display_unlocked = False
                tft.fill(BLACK)
                set_display_brightness(0)
                _w.clear()

            if not display_enabled or energy_sleeping:
                time.sleep_ms(10)
                continue

            # 2) Atualizacao parcial: so redesenha o que mudou, sem animacao.
            if screen_index == 4 and not _in_energy():
                if time.ticks_diff(now, last_bat) >= BATTERY_INTERVAL:
                    last_bat = now
                    update_screen()
            elif time.ticks_diff(now, last_sensor) >= SENSOR_INTERVAL:
                last_sensor = now
                if _in_energy() and time.ticks_diff(now, last_bat) >= BATTERY_INTERVAL:
                    last_bat = now
                    _read_battery()
                update_screen()

            time.sleep_ms(5)
        except HomeInterrupt:
            continue
