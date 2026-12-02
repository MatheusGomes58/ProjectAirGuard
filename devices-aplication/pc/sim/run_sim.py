# Gera as telas do firmware no MicroPython do PC (../pc/sim/out/*.raw) e mede
# o tempo de montagem e da transição.
# Uso (na pasta devices-aplication/firmware):  micropython ../pc/sim/run_sim.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import os
import time
import machine
from lib import shared_state as ss
import display_core as dc

dc.init_display()
try: os.mkdir("../pc/sim/out")
except OSError: pass


def save(name):
    with open("../pc/sim/out/{}.raw".format(name), "wb") as f:
        f.write(machine.FB)


bad = [0]


def shot(name, index, lang="pt"):
    dc.language = lang
    dc.screen = index
    t0 = time.ticks_us()
    sig = dc.render()
    build = time.ticks_diff(time.ticks_us(), t0)
    dc.tft.show()
    dc._shown = sig
    same = dc.render() == sig            # mesmo dado -> mesma assinatura
    save(name)
    print("{:20s} montagem={:6d} us  assinatura_estavel={}".format(name, build, same))
    if not same: bad[0] += 1


def sensors(temp, hum, aqi, tvoc, eco2):
    ss.set_sensor_data(temp, hum, aqi, tvoc, eco2)


ss.set_wifi_connected("Rede da Casa do Matheus", "192.168.0.42")
ss.set_wifi_rssi(-58)
ss.set_battery_data(3.85, 70)
ss.set_cloud_status("ok")

# AQI
for aqi in (1, 3, 5):
    sensors(24.6, 52.3, aqi, 300, 900)
    shot("0_aqi_{}".format(aqi), 0)
sensors(None, None, None, None, None)
for i, n in enumerate(("aqi", "eco2", "tvoc", "temp", "hum")):
    shot("{}_{}_aquecendo".format(i, n), i)
# eCO2 e TVOC: normal e extremo
sensors(24.6, 52.3, 2, 120, 640); shot("1_eco2_640", 1); shot("2_tvoc_120", 2)
sensors(24.6, 52.3, 5, 65000, 65000); shot("1_eco2_65000", 1); shot("2_tvoc_65000", 2)
sensors(24.6, 52.3, 4, 1800, 1300); shot("1_eco2_1300", 1); shot("2_tvoc_1800", 2)
# Temperatura em todas as faixas
for tv in (-12.4, 18.0, 24.6, 28.3, 41.7):
    sensors(tv, 52.3, 2, 120, 640); shot("3_temp_{}".format(tv), 3)
# Umidade em todas as faixas
for hv in (12, 35, 52, 66, 100):
    sensors(24.6, hv, 2, 120, 640); shot("4_hum_{}".format(hv), 4)
# Sinal Wi-Fi
for r in (-42, -66, -88):
    ss.set_wifi_rssi(r); shot("5_wifi_{}".format(-r), 5)
ss.set_wifi_ap(); ss.set_cloud_status("error", "timeout"); shot("5_wifi_ap", 5)
# Bateria
for v, p in ((4.1, 100), (3.85, 70), (3.70, 40), (3.4, 10), (3.0, 0)):
    ss.set_battery_data(v, p); shot("6_bat_{}".format(p), 6)
# Idiomas (os textos mais longos)
sensors(41.7, 100, 5, 2650, 3800); ss.set_wifi_connected("Rede", "1.2.3.4"); ss.set_wifi_rssi(-88)
for lang in ("en", "es"):
    for i, n in ((0, "aqi"), (1, "eco2"), (2, "tvoc"), (3, "temp"), (4, "hum"), (5, "wifi"), (6, "bat")):
        shot("{}_{}_{}".format(i, n, lang), i, lang)

# Transição: tempo de CPU para montar os quadros (sem contar o SPI real)
dc.language = "pt"
dc.screen = 0
w0 = machine.SPI_FRAMES[0]
t0 = time.ticks_ms()
dc.go_to(1)
ms = time.ticks_diff(time.ticks_ms(), t0)
print("transição: escritas={} tempo_cpu={} ms".format(machine.SPI_FRAMES[0] - w0, ms))
print("ASSINATURA_INSTAVEL", bad[0])
