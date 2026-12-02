# ==============================================================================
# teste_botao_pico.py — roda NA PICO (Thonny: abrir e F5, ou mpremote run).
# Não precisa do resto do firmware. Aperte o botão HOME algumas vezes.
#
# Mostra:
#   1) se o pino configurado (config.PIN_HOME_BTN) muda de nível ao apertar;
#   2) se a interrupção de hardware dispara;
#   3) se o botão está ligado em OUTRO pino (varre GP0–GP22 e GP26–GP28);
#   4) quanta RAM livre a Pico tem (o display precisa de ~150 KB).
# ==============================================================================
import gc
import time
import machine

try:
    from config import PIN_HOME_BTN
except ImportError:
    PIN_HOME_BTN = 1

gc.collect()
print("RAM livre: {} KB (o display precisa de ~150 KB)".format(gc.mem_free() // 1024))
print("Pino configurado: GP{}".format(PIN_HOME_BTN))

count = [0]


def irq(p):
    count[0] += 1


btn = machine.Pin(PIN_HOME_BTN, machine.Pin.IN, machine.Pin.PULL_UP)
try:
    btn.irq(trigger=machine.Pin.IRQ_FALLING, handler=irq, hard=True)
except TypeError:
    btn.irq(trigger=machine.Pin.IRQ_FALLING, handler=irq)

# pinos livres para varrer (não mexe em SPI do display, I2C nem no ADC da bateria)
SKIP = {17, 18, 19, 20, 21, 4, 5, 26, 23, 24, 25, 29}
others = {}
for n in list(range(0, 23)) + [27, 28]:
    if n in SKIP or n == PIN_HOME_BTN:
        continue
    try:
        others[n] = machine.Pin(n, machine.Pin.IN, machine.Pin.PULL_UP)
    except Exception:
        pass

time.sleep_ms(50)
base = {n: p.value() for n, p in others.items()}
print("Nível parado do GP{}: {} (esperado 1 com pull-up)".format(PIN_HOME_BTN, btn.value()))
print("Aperte o HOME várias vezes nos próximos 15 s...")

lows = 0
moved = {}
end = time.ticks_add(time.ticks_ms(), 15000)
last = btn.value()
while time.ticks_diff(end, time.ticks_ms()) > 0:
    v = btn.value()
    if v != last:
        last = v
        if v == 0:
            lows += 1
            print("  GP{}: apertou (nível 0)".format(PIN_HOME_BTN))
    for n, p in others.items():
        if p.value() != base[n]:
            moved[n] = moved.get(n, 0) + 1
            base[n] = p.value()
    time.sleep_ms(2)

print()
print("Resultado:")
print("  GP{} foi a 0 por {} vez(es) (leitura direta)".format(PIN_HOME_BTN, lows))
print("  interrupção disparou {} vez(es)".format(count[0]))
if lows and count[0]:
    print("  -> pino e interrupção OK. Se o display não troca de tela, rode o main.py")
    print("     com o Thonny aberto e mande a mensagem que começa com [display].")
elif lows and not count[0]:
    print("  -> o pino muda mas a interrupção não dispara: atualize o MicroPython da Pico 2W.")
elif moved:
    print("  -> o botão parece estar em outro pino: {}".format(
        ", ".join("GP{}".format(n) for n in sorted(moved))))
    print("     Troque PIN_HOME_BTN no config.py para esse número.")
else:
    print("  -> nenhum pino mudou: confira a ligação do botão (um lado no GP, outro no GND).")
