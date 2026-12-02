# Gera a tela de QR (modo AP e modo Wi-Fi) e as telas de cores novas.
# Uso (na pasta firmware/): micropython ../pc/sim/test_qr_screen.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import machine
import display_core as dc
from lib import shared_state as ss

dc.init_display()


def save(name):
    with open("../pc/sim/out/{}.raw".format(name), "wb") as f:
        f.write(machine.FB)


def shot(name, index, theme="dark", eco=False):
    ss._theme, ss._energy_saver = theme, eco
    dc._apply_prefs()
    dc.set_palette()
    dc.go_to(index, animate=False)
    save(name)


QR = dc.SCREEN_FN.index(dc.screen_connect)
NET = dc.SCREEN_FN.index(dc.screen_network)

# modo AP
ss.set_wifi_ap(); ss.set_ap_active(True)
shot("qr_ap", QR)
shot("qr_ap_claro", QR, "light")
shot("sinal_ap", NET)
# modo Wi-Fi (AP desligado)
ss.set_wifi_connected("Rede da Casa", "192.168.100.200"); ss.set_wifi_rssi(-58)
ss.set_ap_active(False); ss.set_internet(True)
shot("qr_wifi", QR)
shot("qr_wifi_eco", QR, "dark", True)
shot("sinal_wifi", NET)
# cores novas
for i, (tv, hv, tvoc, eco2) in enumerate(((12.0, 18, 40, 450), (18.0, 35, 150, 700),
                                         (23.0, 52, 400, 900), (28.0, 66, 1200, 1300),
                                         (34.0, 90, 3000, 2500))):
    ss.set_sensor_data(tv, hv, 3, tvoc, eco2)
    shot("cor_temp_{}".format(i + 1), 3)
    shot("cor_hum_{}".format(i + 1), 4)
    shot("cor_eco2_{}".format(i + 1), 1)
    shot("cor_tvoc_{}".format(i + 1), 2)
    shot("cor_hum_{}_claro".format(i + 1), 4, "light")
    shot("cor_eco2_{}_claro".format(i + 1), 1, "light")
print("ok")
