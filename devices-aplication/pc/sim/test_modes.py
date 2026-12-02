# Testa tema claro/escuro e modo economia no display (no MicroPython do PC).
# Uso (na pasta firmware/): micropython ../pc/sim/test_modes.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import time
import machine
import display_core as dc
from lib import shared_state as ss

ok = True


def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name)
    ok = ok and cond


def px(x, y):
    o = (y * 240 + x) * 2
    return (machine.FB[o] << 8) | machine.FB[o + 1]


def c565(r, g, b):
    return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)


def bg():
    """Pixel de fundo: canto superior esquerdo (fora do anel e do texto)."""
    return px(4, 4)


def save(name):
    with open("../pc/sim/out/{}.raw".format(name), "wb") as f:
        f.write(machine.FB)


dc.init_display()
ss.set_sensor_data(24.6, 52.3, 4, 900, 1500)
ss.set_battery_data(3.85, 70)
ss.set_wifi_connected("Rede", "1.2.3.4")
ss.set_wifi_rssi(-58)

# preferências vêm do shared_state (dashboard local ou nuvem)
ss._theme, ss._energy_saver, ss._display_enabled = "dark", False, True
dc._apply_prefs(); dc.set_palette(); dc.go_to(0, animate=False)
check("escuro: fundo escuro", bg() == c565(8, 14, 12))
save("modo_escuro")

ss._theme = "light"
changed = dc._apply_prefs()
dc.go_to(0, animate=False)
check("mudança de tema detectada", changed)
check("claro: fundo claro", bg() == c565(240, 247, 244))
save("modo_claro")
for i in range(7):
    dc.go_to(i, animate=False); save("claro_tela_{}".format(i))

ss._energy_saver = True
changed = dc._apply_prefs()
dc.go_to(0, animate=False)
check("economia detectada", changed)
check("economia: fundo preto", bg() == 0)
# economia: sem cores (todo pixel aceso é cinza: R≈G≈B)
colored = 0
for y in range(0, 240, 3):
    for x in range(0, 240, 3):
        v = px(x, y)
        r, g, b = (v >> 11) << 3, ((v >> 5) & 0x3F) << 2, (v & 0x1F) << 3
        if max(r, g, b) - min(r, g, b) > 24:
            colored += 1
check("economia: sem cores ({} px coloridos)".format(colored), colored == 0)
save("modo_economia")

# economia: animação desligada (troca direta = 1 escrita de quadro)
f0 = machine.SPI_FRAMES[0]
dc.go_to(1)
check("economia: troca de tela sem animação ({} escrita)".format(machine.SPI_FRAMES[0] - f0),
      machine.SPI_FRAMES[0] - f0 == 1)

# economia: após 15 s sem toque a tela apaga; HOME acende
now = time.ticks_ms()
st = [time.ticks_add(now, -dc.ECO_SLEEP_MS - 10), now, now, now]
try:
    dc._work(now, st)
except dc.Home:
    pass
check("economia: tela apaga após 15 s sem toque", not dc.awake and px(120, 120) == 0)
dc.on_home(1, 0)
check("HOME acende a tela apagada (sem trocar de tela)", dc.awake and dc.screen == 1)

# app desliga a tela (display_enabled=false) e HOME acende
ss._energy_saver = False
dc._apply_prefs(); dc.set_palette()
ss._display_enabled = False
now = time.ticks_ms()
st = [now, now, time.ticks_add(now, -2000), now]
try:
    dc._work(now, st)
except dc.Home:
    pass
check("app desliga a tela", not dc.awake)
dc.on_home(1, 0)
check("HOME acende mesmo com a tela desligada pelo app", dc.awake)
ss._display_enabled = True

# sair da economia pelo app com a tela apagada: acende sozinha
ss._energy_saver = True
dc._apply_prefs(); dc.set_palette(); dc.sleep_screen()
ss._energy_saver = False
now = time.ticks_ms()
st = [now, now, time.ticks_add(now, -2000), now]
dc._work(now, st)
check("desligar economia pelo app acende a tela", dc.awake and bg() == c565(240, 247, 244))

print("RESULTADO", "OK" if ok else "FALHA")
