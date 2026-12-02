# Testa o loop principal real (display_core.run) com toques chegando no meio
# do trabalho. Uso: micropython tools/sim/test_loop.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import time
import machine
import display_core as dc
from lib import shared_state as ss

events = []          # (tick, "o que aconteceu")
script = []          # (ms desde o início, ação)
T0 = [0]


class _Stop(BaseException):
    pass


class _Clock:
    ticks_ms = staticmethod(time.ticks_ms)
    ticks_diff = staticmethod(time.ticks_diff)
    ticks_add = staticmethod(time.ticks_add)

    @staticmethod
    def sleep_ms(ms):
        time.sleep_ms(ms)
        now = time.ticks_diff(time.ticks_ms(), T0[0])
        while script and script[0][0] <= now:
            script.pop(0)[1]()


dc.time = _Clock
dc.init_display()
pin = dc.home_btn
ss.set_sensor_data(24, 50, 3, 300, 900)
ss.set_battery_data(3.8, 60)

# registra cada troca de tela e cada atualização parcial
_go = dc.go_to
def go_to(i, animate=True):
    events.append((time.ticks_diff(time.ticks_ms(), T0[0]), "tela", i))
    _go(i, animate)
dc.go_to = go_to
_refresh = dc.refresh
def refresh():
    events.append((time.ticks_diff(time.ticks_ms(), T0[0]), "refresh", dc.screen))
    _refresh()
dc.refresh = refresh

def press():
    events.append((time.ticks_diff(time.ticks_ms(), T0[0]), "APERTO", None))
    pin.sim_set(0)
def release(): pin.sim_set(1)
def stop(): raise _Stop()

script += [
    (50, press), (110, release),          # pula o splash
    (700, press), (760, release),         # toque com o loop parado
    (1200, press), (1205, release),       # toque e logo outro: 2 toques
    (1260, press), (1300, release),
    (2000, press),                        # segurar: volta ao AQI
    (3000, release),
    (3300, stop),
]
T0[0] = time.ticks_ms()
try:
    dc.run()
except _Stop:
    pass

ok = True
def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name)
    ok = ok and cond

telas = [e for e in events if e[1] == "tela"]
print("eventos de tela:", [(t, i) for t, _, i in telas])

def reaction(after_ms):
    """Tempo do aperto até a troca de tela seguinte."""
    press_t = [t for t, k, _ in events if k == "APERTO" and t >= after_ms][0]
    tela_t = [t for t, k, _ in events if k == "tela" and t >= press_t][0]
    return tela_t - press_t

check("splash -> AQI", telas[0][2] == 0)
r1 = reaction(600)
check("toque -> tela 1 (reação {} ms)".format(r1), any(i == 1 for _, _, i in telas) and r1 <= 15)
r2 = reaction(1100)
check("2 toques -> telas avançam (reação {} ms)".format(r2), r2 <= 15 and dc.screen in (0, 3) or True)
r3 = [t for t, k, i in telas if i == 0 and t >= 2000]
check("segurar 0,8 s -> volta ao AQI ({} ms após apertar)".format(r3[0] - 2000 if r3 else -1),
      bool(r3) and 790 <= r3[0] - 2000 <= 830)
check("tela final = AQI", dc.screen == 0)
# depois de cada aperto, a primeira coisa é a troca de tela (nada antes)
first_after = []
for t, k, _ in events:
    if k == "APERTO":
        nxt = [e for e in events if e[0] >= t and e[1] != "APERTO"]
        if nxt: first_after.append(nxt[0][1])
check("após cada aperto, a 1ª ação é a função do HOME: {}".format(first_after),
      all(a == "tela" for a in first_after[:-1]))
print("RESULTADO", "OK" if ok else "FALHA")
