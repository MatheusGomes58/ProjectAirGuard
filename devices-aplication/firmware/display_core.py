# ==============================================================================
# display_core.py — Core 0: Display GC9A01 redondo 240x240 + Botão HOME (IRQ)
# EcoBreath | Raspberry Pi Pico 2W
#
# Tema claro/escuro igual ao app (preferência "theme").
# Economia de energia ("energy_saver"): fundo preto, sem cores, brilho 30 %,
#   atualiza a cada 5 s, sem animação e apaga a tela após 15 s sem toque
#   (o HOME acorda). "display_enabled" = false apaga a tela (HOME acende).
#
# Botão HOME = prioridade máxima (interrupção de hardware no GP1):
#   * a IRQ dispara no APERTO (borda de descida), não no soltar;
#   * qualquer trabalho em andamento no Core 0 (montar tela, transição, leitura
#     da bateria, espera) é abortado na hora com a exceção Home;
#   * a função do HOME roda (troca para a próxima tela, com transição) e o loop
#     segue com o resto;
#   * o Core 1 (Wi-Fi, sensor, envio para a API) roda no outro núcleo em
#     paralelo (MicroPython rp2 sem GIL) e não bloqueia o botão.
#   Toque = próxima tela. Segurar 0,8 s = volta direto ao AQI.
#
# Telas:
#   Todas usam o mesmo mostrador: anel de 5 segmentos + valor grande + status.
#   0 — AQI (tela inicial, ENS160, escala UBA 1–5)
#   1 — eCO2 (ppm)          2 — TVOC (ppb)
#   3 — Temperatura (°C)    4 — Umidade (%)     (anel cheio = faixa de conforto)
#   5 — Sinal Wi-Fi (dBm) + IP de conexão
#   6 — QR code: no modo AP conecta o celular no Wi-Fi da placa; no modo
#       Wi-Fi abre http://<ip>/ no navegador
#   7 — Bateria (% e V)
#
# Como desenha:
#   * cada tela é montada inteira num framebuffer na RAM (framebuf, em C);
#   * o quadro pronto vai ao display numa única escrita SPI (~3 ms), sem piscar;
#   * ao apertar HOME a tela nova abre do centro para as bordas (~100 ms);
#   * enquanto a tela está parada, só é reenviada quando algum valor muda;
#   * todo texto é centralizado e encolhido para caber na largura real do
#     círculo naquela altura (corda), com 10 px de margem da borda.
# ==============================================================================
import machine
import micropython
import time
import math
from array import array
from micropython import const
from gc9a01 import GC9A01, rgb, W, H
from lib import shared_state
from config import AP_SSID, CONFIG_DIR
_QR_SIZE = 29
_QR_AP = bytes((254,145,227,252,17,180,80,110,184,244,187,116,164,197,219,1,
64,244,46,193,120,145,7,250,170,175,224,12,114,0,163,38,17,44,163,114,249,41,214,95,138,195,88,44,18,121,91,224,204,84,103,147,136,187,83,51,55,119,202,210,6,75,51,9,112,234,60,156,93,250,91,136,108,60,48,93,248,128,64,84,91,251,219,171,48,65,115,25,186,94,191,197,209,83,143,174,169,202,55,4,226,71,143,235,162,196,128))
_QR_APP = bytes((254,225,187,252,20,219,80,110,149,192,187,117,65,213,219,16,
2,193,46,193,37,61,7,250,170,175,224,26,201,0,183,62,242,88,101,76,252,84,242,201,108,123,174,125,17,164,140,134,64,90,41,29,8,168,238,242,166,163,98,35,56,45,209,130,96,107,171,194,24,8,19,195,178,71,242,93,254,0,123,188,127,250,240,235,80,89,17,26,186,19,207,173,215,254,230,174,176,38,75,4,254,25,175,235,11,213,0))
APP_URL = "https://projectairguard.web.app"   # app web (modo Wi-Fi)
from config import (PIN_SPI_SCK, PIN_SPI_MOSI, PIN_DISP_CS, PIN_DISP_DC,
                    PIN_DISP_RST, PIN_HOME_BTN, PIN_BATTERY, PIN_BACKLIGHT)

try:
    micropython.alloc_emergency_exception_buf(100)
except AttributeError:
    pass

# --- Paletas (iguais às do front-end). Trocadas em tempo real por set_palette().
#     Ordem: BG, RING_BG, TEXT, MUTED, LIME, GOOD, YELLOW, ORANGE, RED, BLUE
_DARK = (rgb(8, 14, 12), rgb(32, 44, 38), rgb(240, 244, 242), rgb(138, 154, 146),
         rgb(0, 200, 83), rgb(102, 187, 106), rgb(255, 215, 64), rgb(255, 167, 38),
         rgb(255, 82, 82), rgb(66, 165, 245))
# Claro: fundo quase branco e cores de estado mais escuras para dar contraste
_LIGHT = (rgb(240, 247, 244), rgb(206, 220, 212), rgb(15, 31, 23), rgb(86, 104, 95),
          rgb(0, 121, 51), rgb(46, 116, 49), rgb(135, 95, 0), rgb(174, 85, 0),
          rgb(200, 40, 40), rgb(21, 101, 192))   # contraste >= 4,6:1 no fundo claro
# Economia: fundo preto (pixel apagado gasta menos), tudo em cinza/branco,
# sem cores de estado.
_ECO = (rgb(0, 0, 0), rgb(28, 28, 28), rgb(200, 200, 200), rgb(110, 110, 110),
        rgb(200, 200, 200), rgb(200, 200, 200), rgb(200, 200, 200), rgb(200, 200, 200),
        rgb(200, 200, 200), rgb(200, 200, 200))
BG, RING_BG, TEXT, MUTED, LIME, GOOD, YELLOW, ORANGE, RED, BLUE = _DARK

# Cor de destaque de cada tela (título, pontos de navegação e anel apagado):
#   AQI, eCO2, TVOC, temperatura, umidade, Wi-Fi, bateria
_ACCENT_DARK = (rgb(0, 200, 83), rgb(190, 190, 190), rgb(160, 160, 160), rgb(255, 202, 40),
                rgb(66, 165, 245), rgb(129, 140, 248), rgb(129, 140, 248), rgb(255, 213, 79))
_ACCENT_LIGHT = (rgb(0, 121, 51), rgb(90, 90, 90), rgb(72, 72, 72), rgb(143, 100, 0),
                 rgb(21, 101, 192), rgb(63, 81, 181), rgb(63, 81, 181), rgb(130, 90, 0))
_ACCENT_ECO = (rgb(200, 200, 200),) * 8
ACCENT = _ACCENT_DARK

# 10 tons do anel, do melhor (verde) ao pior (vermelho): o segmento i usa o
# tom 2*i, então o anel fica em degradê em vez de uma cor só.
_GRAD_DARK = (rgb(0, 200, 83), rgb(76, 205, 73), rgb(139, 207, 64), rgb(190, 211, 60),
              rgb(240, 214, 62), rgb(255, 193, 55), rgb(255, 160, 45), rgb(255, 128, 60),
              rgb(255, 98, 72), rgb(244, 67, 54))
_GRAD_LIGHT = (rgb(0, 121, 51), rgb(46, 125, 50), rgb(85, 120, 0), rgb(120, 110, 0),
               rgb(135, 95, 0), rgb(160, 90, 0), rgb(174, 85, 0), rgb(190, 70, 20),
               rgb(200, 50, 40), rgb(183, 28, 28))
_GRAD_ECO = (rgb(200, 200, 200),) * 10
GRAD = _GRAD_DARK

# Gases (eCO2/TVOC): cinzas, do claro (ar limpo) ao escuro/carregado (ar ruim).
# No escuro "ruim" é cinza-chumbo com borda clara; no claro, cinza quase preto.
_GAS_DARK = (rgb(236, 236, 236), rgb(206, 206, 206), rgb(176, 176, 176),
             rgb(148, 148, 148), rgb(124, 124, 124))       # cinzas neutros, contraste >= 6,7:1
_GAS_LIGHT = (rgb(110, 110, 110), rgb(96, 96, 96), rgb(84, 84, 84),
              rgb(66, 66, 66), rgb(40, 40, 40))             # >= 4,6:1 no fundo claro
# Umidade: só azuis, do azul-gelo (seco) ao azul-marinho (muito úmido)
_HUM_DARK = (rgb(179, 229, 252), rgb(129, 212, 250), rgb(66, 165, 245),
             rgb(30, 136, 229), rgb(92, 107, 192))
_HUM_LIGHT = (rgb(1, 111, 184), rgb(3, 100, 180), rgb(21, 90, 180),
              rgb(13, 71, 161), rgb(26, 35, 126))           # >= 4,6:1 no fundo claro
# Temperatura: azul (frio) -> verde (conforto) -> amarelo (quente)
_TEMP_DARK = (rgb(66, 165, 245), rgb(129, 212, 250), rgb(0, 200, 83),
              rgb(255, 235, 59), rgb(255, 193, 7))          # azul, azul-claro, verde, amarelos
_TEMP_LIGHT = (rgb(21, 101, 192), rgb(1, 111, 184), rgb(0, 121, 51),
               rgb(143, 105, 0), rgb(130, 95, 0))
GAS, HUM, TEMP = _GAS_DARK, _HUM_DARK, _TEMP_DARK


def dim(c, k):
    """Escurece (k < 1) ou clareia em direção ao fundo uma cor no formato de rgb()."""
    v = ((c & 0xFF) << 8) | (c >> 8)
    b0 = ((BG & 0xFF) << 8) | (BG >> 8)
    r = int((v >> 11) * k + (b0 >> 11) * (1 - k))
    g = int(((v >> 5) & 0x3F) * k + ((b0 >> 5) & 0x3F) * (1 - k))
    bl = int((v & 0x1F) * k + (b0 & 0x1F) * (1 - k))
    c2 = (r << 11) | (g << 5) | bl
    return ((c2 & 0xFF) << 8) | (c2 >> 8)

AP_IP = "192.168.4.1"      # IP padrão do Access Point do MicroPython
CX = const(120)
CY = const(120)
EDGE_R = const(118)        # raio usado para o anel externo
SAFE_R = const(110)        # texto fica dentro deste raio (10 px da borda física)
SCREENS = const(8)
# Economia com interface simples: AQI (0), temperatura (3) e umidade (4)
SIMPLE_SCREENS = (0, 3, 4)
HOME_SCREEN = const(0)
IDLE_RETURN_MS = const(60000)
LONG_PRESS_MS = const(800)
BATTERY_MS = const(120000)     # leitura da bateria a cada 2 min
RESET_TAP_COUNT = const(20)    # vinte apertos curtos abrem a confirmação
RESET_CONFIRM_MS = const(10000) # confirmação expira em 10 s
RESET_SEQUENCE_MS = const(10000) # pausa maior reinicia a sequência de apertos
DEBOUNCE_MS = const(40)
REFRESH_MS = const(500)
ECO_REFRESH_MS = const(5000)   # economia: atualiza a tela a cada 5 s
ECO_SLEEP_MS = const(15000)    # economia: apaga a tela após 15 s sem toque
SLIDE_STEPS = const(6)     # passos da transição (~120 ms no total)

# Mesmas classes do mapa (IQAr, CONAMA 506/2024): N1 Boa, N2 Moderada, N3 Ruim,
# N4 Muito ruim, N5 Péssima. O sensor entrega o UBA 1–5, que corresponde a N1–N5.
AQI_NAMES = {
    1: {"pt": "BOA (N1)",         "en": "GOOD (N1)",        "es": "BUENA (N1)"},
    2: {"pt": "MODERADA (N2)",    "en": "MODERATE (N2)",    "es": "MODERADA (N2)"},
    3: {"pt": "RUIM (N3)",        "en": "POOR (N3)",        "es": "MALA (N3)"},
    4: {"pt": "MUITO RUIM (N4)",  "en": "VERY POOR (N4)",   "es": "MUY MALA (N4)"},
    5: {"pt": "PÉSSIMA (N5)",     "en": "SEVERE (N5)",      "es": "PÉSIMA (N5)"},
}

LABELS = {
    "pt": {"qr_join": "APONTE A CÂMERA P/ CONECTAR", "qr_open": "ABRIR PAINEL NO CELULAR", "nonet": "SEM INTERNET · AP LIGADO", "hyb": "INTERNET OK · SÓ WI-FI", "eco2": "CO2 EQUIVALENTE", "tvoc": "COMPOSTOS ORGÂNICOS", "signal": "SINAL WI-FI", "lv": ("ÓTIMO", "BOM", "MODERADO", "RUIM", "PÉSSIMO"), "tl": ("FRIO", "FRESCO", "CONFORTÁVEL", "QUENTE", "MUITO QUENTE"), "hl": ("MUITO SECO", "SECO", "IDEAL", "ÚMIDO", "MUITO ÚMIDO"), "sl": ("FRACO", "RUIM", "BOM", "FORTE", "EXCELENTE"), "bl": ("CRÍTICA", "BAIXA", "MÉDIA", "BOA", "CHEIA"), "noap": "SEM WI-FI", "aqi": "QUALIDADE DO AR", "gas": "GASES", "climate": "CLIMA", "net": "CONEXÃO",
           "bat": "BATERIA", "temp": "TEMPERATURA", "hum": "UMIDADE", "wait": "AQUECENDO",
           "cloud": "NUVEM", "on": "CONECTADO", "off": "SEM REDE", "ap": "MODO AP",
           "ok": "ENVIADO", "err": "FALHA", "idle": "DESLIGADA", "press": "PRESSIONE HOME",
           "ago": "há {} s", "alert_title": "ALERTA", "alert_hint": "PRESSIONE HOME"},
    "en": {"qr_join": "SCAN TO JOIN THE WI-FI", "qr_open": "SCAN TO OPEN THE PANEL", "nonet": "NO INTERNET · AP ON", "hyb": "INTERNET OK · WI-FI ONLY", "eco2": "CO2 EQUIVALENT", "tvoc": "ORGANIC COMPOUNDS", "signal": "WI-FI SIGNAL", "lv": ("GREAT", "GOOD", "MODERATE", "POOR", "UNHEALTHY"), "tl": ("COLD", "COOL", "COMFORTABLE", "WARM", "HOT"), "hl": ("VERY DRY", "DRY", "IDEAL", "HUMID", "VERY HUMID"), "sl": ("WEAK", "POOR", "GOOD", "STRONG", "EXCELLENT"), "bl": ("CRITICAL", "LOW", "HALF", "GOOD", "FULL"), "noap": "NO WI-FI", "aqi": "AIR QUALITY", "gas": "GASES", "climate": "CLIMATE", "net": "NETWORK",
           "bat": "BATTERY", "temp": "TEMPERATURE", "hum": "HUMIDITY", "wait": "WARMING UP",
           "cloud": "CLOUD", "on": "CONNECTED", "off": "OFFLINE", "ap": "AP MODE",
           "ok": "SENT", "err": "FAILED", "idle": "DISABLED", "press": "PRESS HOME",
           "ago": "{} s ago", "alert_title": "ALERT", "alert_hint": "PRESS HOME"},
    "es": {"qr_join": "ESCANEE PARA CONECTAR", "qr_open": "ESCANEE PARA ABRIR", "nonet": "SIN INTERNET · AP ACTIVO", "hyb": "INTERNET OK · SOLO WI-FI", "eco2": "CO2 EQUIVALENTE", "tvoc": "COMPUESTOS ORGÁNICOS", "signal": "SEÑAL WI-FI", "lv": ("ÓPTIMO", "BUENO", "MODERADO", "MALO", "PÉSIMO"), "tl": ("FRÍO", "FRESCO", "CONFORTABLE", "CÁLIDO", "MUY CALIENTE"), "hl": ("MUY SECO", "SECO", "IDEAL", "HÚMEDO", "MUY HÚMEDO"), "sl": ("DÉBIL", "MALA", "BUENA", "FUERTE", "EXCELENTE"), "bl": ("CRÍTICA", "BAJA", "MEDIA", "BUENA", "LLENA"), "noap": "SIN WI-FI", "aqi": "CALIDAD DEL AIRE", "gas": "GASES", "climate": "CLIMA", "net": "CONEXIÓN",
           "bat": "BATERÍA", "temp": "TEMPERATURA", "hum": "HUMEDAD", "wait": "CALENTANDO",
           "cloud": "NUBE", "on": "CONECTADO", "off": "SIN RED", "ap": "MODO AP",
           "ok": "ENVIADO", "err": "FALLA", "idle": "APAGADA", "press": "PULSE HOME",
           "ago": "hace {} s", "alert_title": "ALERTA", "alert_hint": "PULSE HOME"},
}

BATTERY_TABLE = (
    (4.029, 100), (3.960, 90), (3.918, 80), (3.866, 70), (3.805, 60), (3.755, 50),
    (3.700, 40), (3.640, 30), (3.539, 20), (3.482, 10), (2.9, 0),
)

# --- Estado ---
tft = None
fb = None
battery_adc = None
home_btn = None
backlight_pwm = None
language = "pt"
theme = "dark"           # "dark" | "light" (vem do app/dashboard)
eco = False              # modo economia de energia
eco_brightness = 30     # brilho em economia (%): vem de shared_state
eco_refresh_ms = 5000   # atualização em economia (ms)
eco_sleep_ms = 15000    # apaga a tela após N ms sem toque em economia
awake = True             # False = tela apagada
display_on = True        # False = tela desligada pelo app
screen = HOME_SCREEN
_shown = None            # assinatura dos dados do quadro que está na tela

# Botão: estado compartilhado com a IRQ. Só inteiros num array pré-alocado
# (handler hard não pode alocar memória).
B_PRESS = const(0)   # toques pendentes (contados no aperto)
B_LAST = const(1)    # tick da última borda aceita (debounce)
B_DOWN = const(2)    # 1 = botão apertado agora
B_T0 = const(3)      # tick do último aperto
B_LONG = const(4)    # 1 = toque longo pendente (vira "volta ao AQI")
_btn = array("i", [0, 0, 0, 0, 0])
_armed = True           # False só ao remontar a tela antiga após um abort
_reset_taps = 0
_reset_taps_at = 0
_reset_confirm = False
_reset_confirm_at = 0


class Home(BaseException):
    """Levantada no meio de qualquer trabalho do Core 0 quando HOME é apertado.
    BaseException para não ser engolida por um 'except Exception'."""


# ==============================================================================
# Inicialização
# ==============================================================================
def init_display():
    global tft, fb, battery_adc, home_btn, backlight_pwm
    spi = machine.SPI(0, baudrate=40_000_000,
                      sck=machine.Pin(PIN_SPI_SCK), mosi=machine.Pin(PIN_SPI_MOSI))
    tft = GC9A01(spi,
                 machine.Pin(PIN_DISP_CS, machine.Pin.OUT),
                 machine.Pin(PIN_DISP_DC, machine.Pin.OUT),
                 machine.Pin(PIN_DISP_RST, machine.Pin.OUT))
    fb = tft.fb
    import gc
    gc.collect()
    battery_adc = machine.ADC(PIN_BATTERY)
    home_btn = machine.Pin(PIN_HOME_BTN, machine.Pin.IN, machine.Pin.PULL_UP)
    _btn[B_LAST] = time.ticks_add(time.ticks_ms(), -1000)
    trig = machine.Pin.IRQ_FALLING | machine.Pin.IRQ_RISING
    try:
        home_btn.irq(trigger=trig, handler=_on_button, hard=True)   # roda em µs, mesmo no meio do SPI
    except TypeError:
        home_btn.irq(trigger=trig, handler=_on_button)
    if PIN_BACKLIGHT is not None:
        backlight_pwm = machine.PWM(machine.Pin(PIN_BACKLIGHT))
        backlight_pwm.freq(1000)
    set_brightness(100)


# ==============================================================================
# Botão HOME por interrupção de hardware
# ==============================================================================
def _on_button(pin):
    # Contexto de IRQ hard: microssegundos, sem alocar memória.
    # Debounce por estado: um APERTO só conta se o botão estava solto e a
    # última borda aceita foi há mais de DEBOUNCE_MS. O SOLTAR é sempre aceito
    # (só zera o estado), então o estado nunca fica "preso" em apertado.
    now = time.ticks_ms()
    b = _btn
    if pin.value() == 0:             # pull-up: 0 = apertou
        if not b[B_DOWN]:
            b[B_DOWN] = 1
            if time.ticks_diff(now, b[B_LAST]) >= DEBOUNCE_MS:
                b[B_T0] = now
                b[B_PRESS] += 1      # evento JÁ, na borda do aperto
            # senão é quique do mesmo toque: só reflete o nível, não conta
        b[B_LAST] = now
    elif b[B_DOWN]:
        b[B_DOWN] = 0
        b[B_LAST] = now


def home_pending():
    return _btn[B_PRESS] or _btn[B_LONG]


def check_home():
    """Ponto de preempção: chamado dentro de todo trabalho longo do Core 0."""
    if _armed and (_btn[B_PRESS] or _btn[B_LONG]):
        raise Home()


def _take_home():
    """Lê e zera os eventos de forma atômica. Retorna (toques, longo)."""
    st = machine.disable_irq()
    n, lg = _btn[B_PRESS], _btn[B_LONG]
    _btn[B_PRESS] = 0
    _btn[B_LONG] = 0
    machine.enable_irq(st)
    return n, lg


def sleep_ms(ms):
    """Espera que acorda na hora se HOME for apertado."""
    end = time.ticks_add(time.ticks_ms(), ms)
    while time.ticks_diff(end, time.ticks_ms()) > 0:
        check_home()
        time.sleep_ms(2)


def _factory_reset():
    """Apaga toda a configuração salva e reinicia.

    Só é chamado depois da tela de confirmação e de um novo aperto do HOME.
    Firmware e secrets.py não são tocados.
    """
    import os
    try:
        fb.fill(rgb(0, 0, 0))
        text("RESET", CY, rgb(255, 255, 255))
        tft.show()
    except Exception:
        pass
    for name in ("wifi.json", "state.json", "location.json", "cloud.json", "qr.json", "diag.json"):
        try:
            os.remove(CONFIG_DIR + "/" + name)
        except OSError:
            pass
    machine.reset()


def _draw_reset_confirmation():
    """Mostra a confirmação de reset e aguarda o próximo HOME."""
    fb.fill(BG)
    text("RESETAR", 65, RED, ("l", "m"))
    text("DISPOSITIVO?", 105, TEXT, ("m", "s"))
    text("PRESSIONE HOME", 150, YELLOW, ("m", "s"))
    text("NOVAMENTE", 178, YELLOW, ("m", "s"))
    text("EXPIRA EM 10 S", 210, MUTED, ("s",))
    tft.show()


def _watch_long_press():
    """Depois de 0,8 s, marca toque longo para voltar ao AQI.
    Reset só acontece pela sequência de vinte toques e confirmação."""
    b = _btn
    if b[B_DOWN] and b[B_T0] != -1 and time.ticks_diff(time.ticks_ms(), b[B_T0]) >= LONG_PRESS_MS:
        st = machine.disable_irq()
        b[B_LONG] = 1
        b[B_PRESS] = 0
        b[B_T0] = -1                  # já tratado até soltar e apertar de novo
        machine.enable_irq(st)

# ==============================================================================
# Geometria do círculo e texto
# ==============================================================================
def set_brightness(level):
    if backlight_pwm is not None:
        backlight_pwm.duty_u16(int(65535 * max(0, min(100, level)) / 100))


def t(key):
    return LABELS.get(language, LABELS["pt"]).get(key, key)


def chord(y0, y1, r=SAFE_R):
    """Largura útil do círculo seguro na faixa vertical [y0, y1]."""
    d = max(abs(y0 - CY), abs(y1 - CY))
    if d >= r: return 0
    return 2 * int(math.sqrt(r * r - d * d))


def text(s, cy, fg, fonts=("m", "s")):
    """Texto centralizado em torno da linha cy (centro vertical), na maior
    fonte que cabe na corda do círculo. Se nem a menor couber, encurta."""
    s = str(s)
    for f in fonts:
        h = tft.font(f).height
        y = cy - h // 2
        if tft.text_width(s, f) <= chord(y, y + h):
            break
    w = chord(y, y + h)
    while tft.text_width(s, f) > w and len(s) > 1:
        s = s[:-2] + "…" if len(s) > 2 else s[:-1]
    tw = tft.text_width(s, f)
    tft.draw_text(s, CX - tw // 2, y, fg, BG, f)


def _ring_polys():
    """Pontos dos 5 segmentos do anel, calculados uma vez (sem alocar no desenho)."""
    seg, gap, start = 50, 6, 145
    r_out, r_in = EDGE_R, EDGE_R - 9
    polys = []
    for i in range(5):
        a0 = start + i * seg + gap // 2
        a1 = a0 + seg - gap
        pts = []
        a = a0
        while a <= a1:
            r = math.radians(a)
            pts.append(int(CX + r_out * math.cos(r))); pts.append(int(CY + r_out * math.sin(r)))
            a += 3
        a = a1
        while a >= a0:
            r = math.radians(a)
            pts.append(int(CX + r_in * math.cos(r))); pts.append(int(CY + r_in * math.sin(r)))
            a -= 3
        polys.append(array("h", pts))
    return polys


_RING = _ring_polys()
# deslocamento (px) de cada passo da transição, com desaceleração no fim
_REVEAL_H = [int(CY * (1 - (1 - k / SLIDE_STEPS) ** 2)) for k in range(SLIDE_STEPS + 1)]  # desacelera no fim


def ring(level, color, grad=True, reverse=False, ramp=None):
    """Anel externo de 5 segmentos, abertura embaixo.
    grad=True: cada segmento aceso tem o seu tom no degradê verde → vermelho
    (reverse=True inverte, para escalas em que "mais" é melhor, como bateria).
    ramp=(5 cores): segmento i aceso usa ramp[i] (rampa própria da métrica).
    Os segmentos apagados ficam num tom escuro da cor de destaque da tela."""
    off = dim(ACCENT[screen], 0.22) if not eco else RING_BG
    for i in range(5):
        check_home()
        if i >= level:
            c = off
        elif ramp:
            c = ramp[i]
        elif grad:
            c = GRAD[2 * (4 - i if reverse else i) + (1 if i else 0)]
        else:
            c = color
        fb.poly(0, 0, _RING[i], c, True)


_DOT_X0 = CX - (SCREENS - 1) * 6


def dots():
    """Indicador de tela atual, no rodapé (retângulos: framebuf não aloca)."""
    for i in range(SCREENS):
        x = _DOT_X0 + i * 12
        if i == screen:
            fb.fill_rect(x - 3, 211, 7, 7, ACCENT[i])
        else:
            fb.fill_rect(x - 2, 212, 5, 5, dim(ACCENT[i], 0.45))


def fmt(v, pattern="{}", none="--"):
    return pattern.format(v) if v is not None else none


# ==============================================================================
# Telas — cada uma desenha o quadro inteiro no framebuffer e devolve a
# "assinatura" dos dados mostrados (para saber quando precisa redesenhar).
# ==============================================================================
# Cores dos 5 níveis (1 = melhor ... 5 = pior), iguais às do AQI
# Classe 5 (Péssima) em roxo, igual ao mapa (#7B1FA2); as demais seguem a paleta atual.
# Cores das classes N1–N5 iguais às do mapa (#00C853, #FFEB3B, #FF9800, #F44336, #7B1FA2).
AQI_COLORS = (rgb(0, 200, 83), rgb(255, 235, 59), rgb(255, 152, 0), rgb(244, 67, 54), rgb(123, 31, 162))

def level_color(n):
    """Cor da classe N1 (melhor) a N5 (pior), igual ao mapa."""
    return AQI_COLORS[max(1, min(5, n)) - 1]


def level(v, limits):
    """Nível 1–5 de um valor pelos limites (4 cortes crescentes)."""
    n = 1
    for lim in limits:
        if v >= lim:
            n += 1
    return n


def gauge(title, value, unit, lvl, status, sub=None, color=None, grad=True, reverse=False,
          ramp=None):
    """Mostrador padrão (o mesmo da tela de AQI):
    título (na cor da tela) · anel de 5 segmentos · valor grande · unidade ·
    status · linha extra. lvl: segmentos acesos (0–5). color: cor do valor
    (padrão: cor do nível). grad=False pinta o anel inteiro com color."""
    accent = ACCENT[screen]
    text(title, 40, accent, ("s",))
    if value is None:
        ring(0, RING_BG)
        text("--", 102, MUTED, ("l",))
        text(t("wait"), 158, MUTED, ("m", "s"))
    else:
        c = color or level_color(lvl)
        ring(lvl, c, grad, reverse, ramp)
        text(value, 100, c, ("xl", "l", "m"))
        if unit:
            text(unit, 142, dim(accent, 0.75), ("s",))
        text(status, 162, c, ("m", "s"))
    if sub:
        text(sub, 188, MUTED, ("s",))


def screen_aqi():
    _, _, aqi, tvoc, eco2 = shared_state.get_sensor_data()
    sub = "eCO2 {}  ·  TVOC {}".format(fmt(eco2), fmt(tvoc))
    if aqi in AQI_NAMES:
        names = AQI_NAMES[aqi]
        gauge(t("aqi"), aqi, "AQI (UBA)", aqi, names.get(language, names["pt"]), sub,
              level_color(aqi))
    else:
        gauge(t("aqi"), None, "", 0, "", sub)
    return (aqi, tvoc, eco2)


def screen_eco2():
    _, _, _, _, eco2 = shared_state.get_sensor_data()
    # ppm: <600 ótimo, <800 bom, <1000 moderado, <1500 ruim, acima péssimo
    lv = 0 if eco2 is None else level(eco2, (600, 800, 1000, 1500))
    gauge(t("eco2"), eco2, "eCO2 · ppm", lv, t("lv")[lv - 1] if lv else "",
          color=GAS[max(1, lv) - 1] if lv else None, ramp=GAS)
    return (eco2,)


def screen_tvoc():
    _, _, _, tvoc, _ = shared_state.get_sensor_data()
    # ppb (faixas UBA): <65, <220, <660, <2200, acima
    lv = 0 if tvoc is None else level(tvoc, (65, 220, 660, 2200))
    gauge(t("tvoc"), tvoc, "TVOC · ppb", lv, t("lv")[lv - 1] if lv else "",
          color=GAS[max(1, lv) - 1] if lv else None, ramp=GAS)
    return (tvoc,)


def screen_temp():
    temp, _, _, _, _ = shared_state.get_sensor_data()
    tv = None if temp is None else round(temp, 1)
    if tv is None:
        gauge(t("temp"), None, "", 0, "")
        return (None,)
    # faixa: <16 frio, <20 fresco, <26 confortável, <30 quente, acima muito quente
    band = level(tv, (16, 20, 26, 30))
    comfort = (0, 3, 4, 5, 4, 2)[band]        # segmentos: cheio no conforto
    color = TEMP[band - 1]
    gauge(t("temp"), tv, "°C", comfort, t("tl")[band - 1], color=color, grad=False)
    return (tv,)


def screen_hum():
    _, hum, _, _, _ = shared_state.get_sensor_data()
    hv = None if hum is None else int(round(hum))
    if hv is None:
        gauge(t("hum"), None, "", 0, "")
        return (None,)
    # faixa: <30 muito seco, <40 seco, <60 ideal, <70 úmido, acima muito úmido
    band = level(hv, (30, 40, 60, 70))
    comfort = (0, 2, 4, 5, 4, 2)[band]
    color = HUM[band - 1]
    gauge(t("hum"), hv, "%", comfort, t("hl")[band - 1], color=color, grad=False)
    return (hv,)


def screen_network():
    status, ssid, ip = shared_state.get_wifi_state()
    rssi = shared_state.get_wifi_rssi()
    cloud = shared_state.get_cloud_status()
    state = cloud.get("state")
    net = shared_state.get_network_info()
    if status == "CONNECTED" and not net["internet"]:
        nuvem = t("nonet")                                   # Wi-Fi sem saída: AP fica ligado
    elif status == "CONNECTED" and net["ap_active"]:
        nuvem = t("hyb")                                     # internet OK, AP desligando
    else:
        nuvem = "{}: {}".format(t("cloud"), t("ok") if state == "ok" else t("err") if state == "error" else t("idle"))
    if status != "CONNECTED" or rssi is None:
        accent = ACCENT[screen]
        text(t("signal"), 40, accent, ("s",))
        ring(0, RING_BG)
        text(t("ap") if status == "AP" else t("noap"), 96, YELLOW, ("m", "s"))
        text(AP_SSID, 128, TEXT, ("s",))
        text("IP " + AP_IP, 150, accent, ("m", "s"))
        text(nuvem, 188, MUTED, ("s",))
        return (status, None, state, net["internet"], net["ap_active"])
    # dBm: >= -50 excelente, -60 forte, -70 bom, -80 ruim, abaixo fraco
    bars = 5 - level(-rssi, (51, 61, 71, 81)) + 1     # 5 = melhor sinal
    color = level_color(6 - bars)
    rssi5 = (rssi // 5) * 5                            # evita redesenho a cada dBm
    gauge(t("signal"), rssi5, "dBm · " + (ssid or "-"), bars, t("sl")[bars - 1],
          "IP " + (ip or "-"), color, reverse=True)
    return (status, ssid, ip, rssi5, state, net["internet"], net["ap_active"])


def screen_connect():
    """Mostra um dos dois QR fixos, sem gerar ou gravar QR em runtime.
    O QR do AP conecta em EcoBreath-AP sem senha. O QR do app abre o PWA."""
    status, _, _ = shared_state.get_wifi_state()
    accent = ACCENT[screen]
    wifi_mode = status == "CONNECTED"
    if wifi_mode:
        mod = _QR_APP
        title, line = t("qr_open"), "projectairguard.web.app"
        payload = APP_URL
    else:
        mod = _QR_AP
        title, line = t("qr_join"), AP_SSID
        payload = "WIFI:T:nopass;S:EcoBreath-AP;;"
    px = 5
    side = (_QR_SIZE + 2) * px
    x0 = CX - side // 2
    y0 = 112 - side // 2
    light = rgb(255, 255, 255)
    dark = rgb(0, 0, 0)
    fb.fill_rect(x0, y0, side, side, light)
    ox, oy = x0 + px, y0 + px
    for y in range(_QR_SIZE):
        row = y * _QR_SIZE
        for x in range(_QR_SIZE):
            i = row + x
            if mod[i // 8] & (1 << (7 - (i % 8))):
                fb.fill_rect(ox + x * px, oy + y * px, px, px, dark)
    text(title, 24, accent, ("s",))
    text(line, 200, TEXT, ("s",))
    return (payload, wifi_mode)


def read_battery():
    check_home()
    v = battery_adc.read_u16() * 3.3 / 65535 * 2
    pct = 0
    for lim, p in BATTERY_TABLE:
        if v >= lim:
            pct = p
            break
    shared_state.set_battery_data(v, pct)
    return v, pct


def screen_battery():
    v, pct = shared_state.get_battery_data()
    if pct is None:
        gauge(t("bat"), None, "", 0, "")
        return (None,)
    segs = 0 if pct <= 0 else 1 + min(4, pct // 20)    # 1..5 segmentos acesos
    color = RED if pct <= 20 else ORANGE if pct < 50 else LIME
    gauge(t("bat"), pct, "% · {:.2f} V".format(v), segs, t("bl")[segs - 1] if segs else t("bl")[0],
          color=color, reverse=True)
    return (pct, round(v, 2))


SCREEN_FN = (screen_aqi, screen_eco2, screen_tvoc, screen_temp, screen_hum, screen_network,
             screen_connect, screen_battery)


def render_no_preempt():
    """Igual a render(), mas sem pontos de interrupção (para restaurar)."""
    global _armed
    _armed = False
    try:
        return render()
    finally:
        _armed = True


def render():
    """Monta a tela atual no framebuffer. Retorna a assinatura dos dados."""
    check_home()
    fb.fill(BG)
    sig = SCREEN_FN[screen]()
    check_home()
    dots()
    return (screen, language, sig)


# ==============================================================================
# Transição: a tela nova entra pela direita empurrando a antiga (~180 ms)
# ==============================================================================
def reveal():
    """Transição sem memória extra: a tela nova (já pronta no framebuffer)
    abre do centro para cima e para baixo. Cada passo envia só as duas faixas
    novas de linhas inteiras (2 escritas SPI), então é rápido (~25 ms no total
    de SPI) e não precisa de um segundo quadro."""
    prev = 0
    for step in range(1, SLIDE_STEPS + 1):
        if step > 1 and home_pending():  # outro toque no meio: mostra o resto já
            break
        h = _REVEAL_H[step]
        tft.show_band(CY - h, CY - prev)
        tft.show_band(CY + prev, CY + h)
        prev = h
    if prev < CY:
        tft.show_band(0, CY - prev)
        tft.show_band(CY + prev, H)


def go_to(index, animate=True):
    """Troca de tela. Se o HOME interromper:
      * durante a montagem: o display ainda mostra a tela antiga inteira (nada
        foi enviado); o framebuffer é remontado com a tela antiga;
      * durante a transição: o resto da tela nova é enviado de uma vez.
    Nos dois casos a tela fica consistente e o HOME é tratado em seguida."""
    global screen, _shown
    old = screen
    screen = index
    try:
        sig = render()
    except Home:
        screen = old
        _restore()
        raise
    _shown = sig
    if animate and not eco:            # economia: troca direta, menos SPI
        try:
            reveal()
        except Home:
            tft.show()
            raise
    else:
        tft.show()


def _restore():
    """Remonta no framebuffer a tela que está no display (sem enviar)."""
    global _shown
    try:
        _shown = render_no_preempt()
    except Exception:
        pass


# ==============================================================================
# Splash
# ==============================================================================
def draw_logo(cx, cy):
    """logo.bin (RGB565 big-endian 80x80) copiado para o framebuffer. O buffer
    já guarda os pixels em big-endian (rgb() troca os bytes), então é cópia direta."""
    try:
        with open("logo.bin", "rb") as f:
            x0, y0 = cx - 40, cy - 40
            mv = memoryview(tft.buf)
            for y in range(80):
                o = ((y0 + y) * W + x0) * 2
                f.readinto(mv[o:o + 160])
    except OSError:
        pass


def draw_screen_start():
    """Compatibilidade com o main.py antigo: o splash e a espera do primeiro
    toque agora ficam dentro de run()."""


def wait_for_home():
    """Compatibilidade com o main.py antigo (ver draw_screen_start)."""


def draw_splash():
    fb.fill(BG)
    draw_logo(CX, 92)
    text("EcoBreath", 150, LIME, ("m",))
    text(t("press"), 182, MUTED, ("s",))
    tft.show()


# ==============================================================================
# Loop principal (Core 0)
# ==============================================================================
def _grey(c, k):
    """Escurece um cinza rgb565 pelo fator k (0–1): o brilho em economia."""
    v = ((c & 0xFF) << 8) | (c >> 8)          # rgb565 de volta
    r = (v >> 11) & 0x1F
    g = (v >> 5) & 0x3F
    b = v & 0x1F
    r, g, b = int(r * k), int(g * k), int(b * k)
    out = (r << 11) | (g << 5) | b
    return ((out & 0xFF) << 8) | (out >> 8)


def set_palette():
    """Escolhe a paleta: economia > claro/escuro. Atualiza as cores globais."""
    global BG, RING_BG, TEXT, MUTED, LIME, GOOD, YELLOW, ORANGE, RED, BLUE, ACCENT, GRAD
    global GAS, HUM, TEMP
    if eco:
        # Sem controle de brilho no hardware: o brilho escolhido escurece os
        # cinzas. 60 % = cinza claro, 30 % = médio, 10 % = bem escuro.
        k = eco_brightness / 100
        pal = tuple(_grey(c, k) for c in _ECO)
        ACCENT = tuple(_grey(c, k) for c in _ACCENT_ECO)
        GRAD = tuple(_grey(c, k) for c in _GRAD_ECO)
        GAS = HUM = TEMP = (_grey(rgb(200, 200, 200), k),) * 5
    elif theme == "light":
        pal, ACCENT, GRAD = _LIGHT, _ACCENT_LIGHT, _GRAD_LIGHT
        GAS, HUM, TEMP = _GAS_LIGHT, _HUM_LIGHT, _TEMP_LIGHT
    else:
        pal, ACCENT, GRAD = _DARK, _ACCENT_DARK, _GRAD_DARK
        GAS, HUM, TEMP = _GAS_DARK, _HUM_DARK, _TEMP_DARK
    BG, RING_BG, TEXT, MUTED, LIME, GOOD, YELLOW, ORANGE, RED, BLUE = pal


def _apply_prefs():
    """Lê tema, idioma, economia e tela ligada. Retorna True se o que aparece
    na tela mudou (precisa remontar)."""
    global language, theme, eco, display_on, eco_brightness, eco_refresh_ms, eco_sleep_ms
    prefs = shared_state.get_preferences()
    new_bri = int(prefs.get("eco_brightness", 30))
    eco_refresh_ms = int(prefs.get("eco_refresh_s", 5)) * 1000
    eco_sleep_ms = int(prefs.get("eco_sleep_s", 15)) * 1000
    lang = prefs.get("language", "pt")
    th = prefs.get("theme", "dark")
    ec = bool(prefs.get("energy_saver", False))
    on = bool(prefs.get("display_enabled", True))
    changed = (lang, th, ec, new_bri) != (language, theme, eco, eco_brightness)
    language, theme, eco, display_on = lang, th, ec, on
    eco_brightness = new_bri
    if changed:
        set_palette()
    _apply_brightness()
    return changed


def _apply_brightness():
    if not display_on or not awake:
        set_brightness(0)
    else:
        set_brightness(eco_brightness if eco else 100)


def sleep_screen():
    """Apaga a tela (preto + backlight 0). O HOME acorda."""
    global awake
    awake = False
    fb.fill(0)
    tft.show()
    _apply_brightness()


def wake_screen():
    global awake
    awake = True
    _apply_brightness()


def _log_error(where, e):
    import gc
    gc.collect()
    msg = "[display] {}: {} (livre {} KB)".format(where, e, gc.mem_free() // 1024)
    print(msg)
    try:
        shared_state.add_log(msg)
    except Exception:
        pass


def _reset_confirmation_expired(now):
    global _reset_confirm, _reset_taps
    if _reset_confirm and time.ticks_diff(now, _reset_confirm_at) > RESET_CONFIRM_MS:
        _reset_confirm = False
        _reset_taps = 0
        return True
    return False


def on_home(touches, long_press):
    """Toque = próxima tela; segurar = volta ao AQI.
    Vinte toques curtos abrem a confirmação de reset. Um novo toque confirma;
    sem confirmação por 10 s, a sequência é cancelada."""
    global display_on, _reset_taps, _reset_taps_at, _reset_confirm, _reset_confirm_at
    now = time.ticks_ms()
    if _reset_confirm:
        if time.ticks_diff(now, _reset_confirm_at) <= RESET_CONFIRM_MS:
            if touches or long_press:
                _reset_confirm = False
                _reset_taps = 0
                _factory_reset()
                return
        _reset_confirm = False
        _reset_taps = 0
    elif not long_press and touches:
        if time.ticks_diff(now, _reset_taps_at) > RESET_SEQUENCE_MS:
            _reset_taps = 0
        _reset_taps += touches
        _reset_taps_at = now
        if _reset_taps >= RESET_TAP_COUNT:
            _reset_taps = 0
            _reset_confirm = True
            _reset_confirm_at = now
            _draw_reset_confirmation()
            return
    if not awake or not display_on:
        display_on = True
        wake_screen()
        go_to(screen, animate=False)
        return
    if long_press:
        target = HOME_SCREEN
    elif eco and shared_state.get_preferences().get("eco_simple"):
        order = SIMPLE_SCREENS
        pos = order.index(screen) if screen in order else 0
        target = order[(pos + touches) % len(order)]
    else:
        target = (screen + touches) % SCREENS
    go_to(target)


def _work(now, st):
    """Trabalho normal do Core 0 (tudo interrompível pelo HOME)."""
    if not awake:
        # tela apagada: só bateria e preferências; nada é desenhado
        if time.ticks_diff(now, st[1]) >= BATTERY_MS:
            st[1] = now
            read_battery()
        if time.ticks_diff(now, st[2]) >= 1000:
            st[2] = now
            was_eco, was_on = eco, display_on
            _apply_prefs()
            # o app tirou a economia ou religou a tela: acende
            if (was_eco and not eco and display_on) or (not was_on and display_on):
                st[0] = now
                wake_screen()
                go_to(screen, animate=False)
        sleep_ms(50)
        return
    if eco and time.ticks_diff(now, st[0]) >= eco_sleep_ms:
        sleep_screen()
        return
    if screen != HOME_SCREEN and time.ticks_diff(now, st[0]) >= IDLE_RETURN_MS:
        st[0] = now
        go_to(HOME_SCREEN)
    if time.ticks_diff(now, st[1]) >= BATTERY_MS:
        st[1] = now
        read_battery()
    if time.ticks_diff(now, st[2]) >= 1000:
        st[2] = now
        if _apply_prefs():
            st[0] = now                       # mudou o modo: recomeça a contagem
            go_to(screen, animate=False)      # tema/idioma/economia mudou
        if not display_on:
            sleep_screen()                    # app desligou a tela
            return
    if time.ticks_diff(now, st[3]) >= (eco_refresh_ms if eco else REFRESH_MS):
        st[3] = now
        refresh()
    sleep_ms(10)


def refresh():
    """Remonta a tela parada e só envia ao display se algum valor mudou."""
    global _shown
    sig = render()
    if sig != _shown:
        _shown = sig
        tft.show()


# ==============================================================================
# Alerta de emergência (vem do app pela nuvem): a tela pisca em vermelho até
# o usuário apertar HOME. Enquanto estiver ativo, nada mais é desenhado.
# ==============================================================================
ALERT_BLINK_MS = const(400)    # meio ciclo do pisca (on/off)
_alert_on = False              # True enquanto o alerta está ativo
_alert_phase = False           # estado atual do pisca


def _draw_alert_frame(on):
    """Quadro do alerta: vermelho cheio (aceso) ou preto (apagado)."""
    fb.fill(RED if on else BG)
    text(t("alert_title"), 100, rgb(255, 255, 255), ("l", "m"))
    text(t("alert_hint"), 150, rgb(255, 255, 255), ("s",))
    tft.show()


def _alert_loop():
    """Um passo do pisca. Espera ALERT_BLINK_MS, mas acorda na hora se o HOME for
    apertado: nesse caso levanta Home, e o loop principal desliga o alerta."""
    global _alert_phase
    _alert_phase = not _alert_phase
    _draw_alert_frame(_alert_phase)
    sleep_ms(ALERT_BLINK_MS)


def run():
    _apply_prefs()
    set_palette()
    draw_splash()
    try:
        sleep_ms(4000)                # splash: qualquer toque já abre o AQI
    except Home:
        pass
    _take_home()
    go_to(HOME_SCREEN)

    now = time.ticks_ms()
    st = [now, time.ticks_add(now, -10000), now, now]   # toque, bateria, prefs, refresh
    global _alert_on, _alert_phase
    while True:
        _watch_long_press()
        now = time.ticks_ms()
        _reset_confirmation_expired(now)
        touches, long_press = _take_home()

        # Enquanto a confirmação estiver visível, nenhum refresh normal pode
        # sobrescrever a mensagem. Um novo toque curto confirma o reset.
        if _reset_confirm:
            if touches and not long_press:
                try:
                    on_home(touches, long_press)
                except Exception as e:
                    _log_error("reset", e)
            else:
                time.sleep_ms(20)
            continue

        if _alert_on and (touches or long_press):
            # HOME desliga o alerta e volta à tela normal
            _alert_on = False
            shared_state.set_alert(False)
            st[0] = st[3] = time.ticks_ms()
            _alert_phase = False
            go_to(HOME_SCREEN)
            continue
        if not _alert_on and shared_state.get_alert():
            _alert_on = True
            _alert_phase = False
            wake_screen()
        if _alert_on:
            try:
                _alert_loop()
            except Home:
                # HOME apertado durante o pisca: o próximo passo do loop o consome
                pass
            except Exception as e:
                _log_error("alert", e)
            continue
        if touches or long_press:
            # 1º: a função do HOME, antes de qualquer outra coisa
            st[0] = st[3] = time.ticks_ms()
            try:
                on_home(touches, long_press)
            except Home:
                pass                  # novo toque durante a transição: trata já
            except Exception as e:
                _log_error("home", e)
                try:
                    tft.show()       # pelo menos mostra o que está no buffer
                except Exception:
                    pass
            continue
        # 2º: o resto; se o HOME for apertado no meio, abandona e volta ao topo
        try:
            _work(time.ticks_ms(), st)
        except Home:
            pass
        except Exception as e:          # nunca deixar o display travado
            _log_error("work", e)
