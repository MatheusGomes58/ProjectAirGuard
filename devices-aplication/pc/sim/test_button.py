# Testa o botão HOME como prioridade (IRQ de hardware que interrompe tudo).
# Uso (na pasta firmware/): micropython ../pc/sim/test_button.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import time
import gc
import machine
import display_core as dc
from lib import shared_state as ss

dc.init_display()
pin = dc.home_btn
ok = True


class _Clock:
    """Relógio do firmware com timers simulados (dispara dentro do sleep)."""
    ticks_ms = staticmethod(time.ticks_ms)
    ticks_diff = staticmethod(time.ticks_diff)
    ticks_add = staticmethod(time.ticks_add)

    @staticmethod
    def sleep_ms(ms):
        time.sleep_ms(ms)
        machine._run_timers()


dc.time = _Clock


def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name)
    ok = ok and cond


def tap(ms=60, bounces=0):
    for _ in range(bounces):
        pin.sim_set(0); pin.sim_set(1)
    pin.sim_set(0)
    time.sleep_ms(ms)
    pin.sim_set(1)
    for _ in range(bounces):
        pin.sim_set(0); pin.sim_set(1)
    time.sleep_ms(dc.DEBOUNCE_MS + 5)


ss.set_sensor_data(24, 50, 3, 300, 900)
ss.set_battery_data(3.8, 60)
ss.set_wifi_connected("Rede", "192.168.0.2")
dc.go_to(0, animate=False)
dc._take_home()

# 1) evento nasce no APERTO, não no soltar
pin.sim_set(0)
check("evento registrado no aperto (antes de soltar)", dc._btn[dc.B_PRESS] == 1)
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5); dc._take_home()

# 2) debounce
tap(bounces=6)
check("6 quiques = 1 toque", dc._take_home() == (1, 0))
check("estado solto depois dos quiques de soltura", dc._btn[dc.B_DOWN] == 0)

# quique só no aperto: botão fica apertado e o estado tem que refletir isso
pin.sim_set(0); pin.sim_set(1); pin.sim_set(0)
check("quique no aperto: 1 toque e estado apertado", dc._btn[dc.B_PRESS] == 1 and dc._btn[dc.B_DOWN] == 1)
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5); dc._take_home()
tap(); tap(); tap()
check("3 toques rápidos = 3 toques", dc._take_home() == (3, 0))

# 3) segurar = volta ao AQI
pin.sim_set(0)
time.sleep_ms(dc.LONG_PRESS_MS + 20)
dc._watch_long_press()
n, lg = dc._take_home()
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5)
check("segurar 0,8 s = volta ao AQI (sem contar como toque)", (n, lg) == (0, 1))

# 4) HOME interrompe a montagem da tela: display continua consistente
dc.go_to(1, animate=False)
shown_before = bytes(machine.FB)
pin.sim_set(0)                       # aperta antes de começar a desenhar
try:
    dc.go_to(2)
    aborted = False
except dc.Home:
    aborted = True
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5)
check("HOME aborta a montagem da tela", aborted)
check("tela atual não mudou nem ficou pela metade", dc.screen == 1 and bytes(machine.FB) == shown_before)
check("framebuffer remontado com a tela antiga", bytes(dc.tft.buf) == shown_before)

# 5) HOME aborta a espera do loop (o toque chega DURANTE a espera, via timer)
dc._take_home()
time.sleep_ms(dc.DEBOUNCE_MS + 5)
press_at = [0]
def _late_press(_t):
    press_at[0] = time.ticks_ms()
    pin.sim_set(0)
try:
    tm = machine.Timer(-1)
    tm.init(mode=machine.Timer.ONE_SHOT, period=100, callback=_late_press)
    use_timer = True
except AttributeError:
    use_timer = False
t0 = time.ticks_ms()
if not use_timer:
    pin.sim_set(0); press_at[0] = t0
try:
    dc.sleep_ms(5000)
except dc.Home:
    pass
reaction = time.ticks_diff(time.ticks_ms(), press_at[0])
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5)
check("HOME acorda a espera na hora (reação {} ms)".format(reaction), 0 <= reaction < 20)

# 6) a função do HOME roda: próxima tela, com transição completa
dc._take_home()
dc.go_to(0, animate=False)
f0 = machine.SPI_FRAMES[0]
tap()
n, lg = dc._take_home()
dc.on_home(n, lg)
check("toque -> tela 1", dc.screen == 1)
check("transição em {} escritas".format(machine.SPI_FRAMES[0] - f0), machine.SPI_FRAMES[0] - f0 > dc.SLIDE_STEPS)
check("quadro final = tela nova", bytes(machine.FB) == bytes(dc.tft.buf))

# 7) toque no meio da transição: aborta e a tela final fica inteira
f0 = machine.SPI_FRAMES[0]
pin.sim_set(0)
try:
    dc.on_home(1, 0)
except dc.Home:
    pass
pin.sim_set(1); time.sleep_ms(dc.DEBOUNCE_MS + 5)
check("toque durante a transição não deixa tela pela metade",
      bytes(machine.FB) == bytes(dc.tft.buf))

# 8) a IRQ não aloca memória
dc._take_home()
gc.collect(); gc.disable()
before = gc.mem_free()
for _ in range(50):
    pin.sim_set(0); pin.sim_set(1)
after = gc.mem_free()
gc.enable()
check("IRQ não aloca memória ({} bytes)".format(before - after), before - after == 0)

print("RESULTADO", "OK" if ok else "FALHA")
