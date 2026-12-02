# ==============================================================================
# main.py — EcoBreath Merged | Raspberry Pi Pico 2W (MicroPython)
# Core 0: Display + botão HOME por IRQ (display_core.py) — nunca espera rede nem I2C
# Core 1: Sensores I2C + WiFi + Web + envio para a API (uasyncio)
#
# Hardware: Display GC9A01 + ENS160 + AHT21 + Bateria + Botão (sem relés)
# ==============================================================================
import gc
gc.collect()
import gc9a01
gc9a01.reserve()        # 115 KB contínuos ANTES do Wi-Fi/TLS fragmentar a RAM
import _thread
import utime
import uasyncio as asyncio
import gc
from machine import Pin, I2C

from lib import shared_state
from lib import wifi_manager as wifi
from lib import web_server as web
from lib import cloud_sync
from lib import diag
from lib.ens160_aht21 import SensorHub
from config import PIN_I2C_SDA, PIN_I2C_SCL, I2C_FREQ, AP_SSID, SENSOR_READ_MS

# Motivo do último boot (watchdog/exceção) e contagem; fica em data/diag.json
_boot_reason = diag.load_and_mark_boot()

_original_print = print
def log(msg):
    _original_print(msg)
    shared_state.add_log(str(msg))


def _sensor_period_ms():
    """Ciclo de leitura: o normal (SENSOR_READ_MS) ou o da economia (eco_sensor_s)."""
    prefs = shared_state.get_preferences()
    if prefs.get("energy_saver"):
        return int(prefs.get("eco_sensor_s", 2)) * 1000
    return SENSOR_READ_MS


# ==============================================================================
# Task: Leitura dos sensores ENS160 + AHT21 (único leitor do barramento I2C)
# ==============================================================================
async def sensor_task():
    i2c = I2C(0, sda=Pin(PIN_I2C_SDA), scl=Pin(PIN_I2C_SCL), freq=I2C_FREQ)
    hub = SensorHub(i2c)
    tick = 0
    while True:
        try:
            temp, hum, aqi, tvoc, eco2 = hub.read()
            shared_state.set_sensor_data(temp, hum, aqi, tvoc, eco2)
            shared_state.add_history_point(temp, hum, aqi, tvoc, eco2)
            tick += 1
            if tick % 15 == 0:
                log("[sensor] T={} H={} AQI={} TVOC={} eCO2={}".format(
                    temp, hum, aqi, tvoc, eco2))
        except Exception as e:
            log("[sensor] Err: {}".format(e))
        await asyncio.sleep_ms(_sensor_period_ms())


# ==============================================================================
# Task: WiFi Monitor (reconecta se perder)
# ==============================================================================
async def wifi_monitor():
    """Sinal do Wi-Fi para a tela + pedidos de desconexão do app/API."""
    while True:
        await asyncio.sleep_ms(1000)
        shared_state.set_wifi_rssi(wifi.get_rssi())
        if shared_state.take_disconnect_request():
            log("[rede] desconexão pedida pelo app: esquecendo a rede e ligando o AP")
            await asyncio.sleep_ms(500)          # deixa a resposta HTTP sair antes
            wifi.disconnect_wifi(forget=True)
            gc.collect()
        if shared_state.take_wifi_scan_request():
            nets = await wifi.scan_networks_async()
            shared_state.set_wifi_list([{"ssid": n["ssid"], "rssi": n["rssi"], "secure": n["secure"]} for n in nets])
            log("[rede] {} redes encontradas".format(len(nets)))
        change = shared_state.take_wifi_change()
        if change:
            await _change_wifi(change[0], change[1])


async def _change_wifi(ssid, password):
    """Troca de Wi-Fi pedida pelo app. Tenta a rede nova; se não conectar em
    ~30 s, volta para a rede que estava. A senha usada não fica salva se falhar."""
    old_ssid, old_pass = wifi.load_wifi_properties()
    log("[rede] trocando para '{}' (anterior: {})".format(ssid, old_ssid or "nenhuma"))
    await asyncio.sleep_ms(500)
    ok, ip = await wifi.connect_to_wifi_async(ssid, password, save=True)
    if ok:
        log("[rede] nova rede OK, IP {}".format(ip))
        return
    log("[rede] não conectou em '{}': voltando para '{}'".format(ssid, old_ssid or "anterior"))
    if old_ssid:
        ok2, ip2 = await wifi.connect_to_wifi_async(old_ssid, old_pass, save=True)
        log("[rede] volta OK, IP {}".format(ip2) if ok2 else "[rede] volta falhou: tentando de novo pelo monitor")
    else:
        wifi.start_ap()
    gc.collect()


async def _local_api_manager():
    """Modo Wi-Fi com internet: desliga as APIs locais e a página; só o Firebase
    fica ativo. No AP (ou Wi-Fi sem internet) o servidor local volta."""
    while True:
        await asyncio.sleep_ms(3000)
        wifi_com_net = wifi.is_connected() and shared_state.get_internet() and not wifi.ap_active()
        if wifi_com_net:
            web.stop_web_server()
        else:
            await web.start_web_server(port=80)


# ==============================================================================
# Core 1: Async event loop (WiFi + Web + Cloud)
# ==============================================================================
async def core1_main():
    gc.collect()
    log("=" * 35)
    log("  EcoBreath Merged V2.0")
    log("  Core 1: Network + Web")
    log("=" * 35)

    # Load configs
    shared_state.load_state()
    shared_state.load_location()
    cloud_sync.load_cloud_config()

    # Network — start AP
    ap_ip = wifi.start_ap()
    log("AP: {} | IP: {}".format(AP_SSID, ap_ip))

    # Try saved WiFi
    ssid_salvo, _ = wifi.load_wifi_properties()
    if ssid_salvo:
        log("[wifi] Tentando '{}'...".format(ssid_salvo))
        if wifi.try_saved_wifi():
            log("[wifi] OK! IP: {}".format(wifi.get_sta_ip()))
        else:
            log("[wifi] Falha. Use o AP.")

    gc.collect()

    # Start tasks: sensor (ENS160+AHT21) e envio para o Firebase
    asyncio.create_task(sensor_task())
    shared_state.add_log("[core1] sensor e envio para a nuvem iniciados")
    shared_state.add_log("[boot] motivo do último reinício: {}".format(_boot_reason))

    asyncio.create_task(wifi.dns_server_task())     # só responde com o AP ligado
    asyncio.create_task(wifi.network_task(log))     # desliga o AP quando há internet
    asyncio.create_task(wifi_monitor())
    asyncio.create_task(web.start_web_server(port=80))
    asyncio.create_task(_local_api_manager())
    # Uma única task faz os POSTs. Duas tasks compartilhando TLS faziam a
    # placa enviar uma vez e parar em algumas versões do uasyncio.
    asyncio.create_task(cloud_sync.cloud_sync_task())

    log("[core1] Sistema pronto.")
    while True:
        await asyncio.sleep_ms(60000)
        gc.collect()


def core1_entry():
    """Roda o núcleo de rede/sensor. Qualquer erro é registrado (aparece no log
    do painel) e o núcleo reinicia sozinho, sem parar o display."""
    import sys
    while True:
        try:
            asyncio.run(core1_main())
        except Exception as e:
            msg = "[core1] erro: {}".format(e)
            print(msg)
            try:
                sys.print_exception(e)
            except Exception:
                pass
            shared_state.add_log(msg)
            utime.sleep(5)


# ==============================================================================
# ENTRY POINT (Core 0)
# ==============================================================================
print("=" * 35)
print("EcoBreath Merged V2.0")
print("Core 0: Display | Core 1: Network")
print("=" * 35)

# Build automatico do dashboard
try:
    import build
    build.build()
except Exception as e:
    print("[build] Pulou:", e)

utime.sleep_ms(200)

# Start Core 1 (WiFi) FIRST — CYW43 needs to init before SPI display
_thread.start_new_thread(core1_entry, ())

# Wait for CYW43/WiFi to stabilize before touching SPI
utime.sleep_ms(1500)

# Core 0: Now init display (SPI) and run
import display_core
display_core.init_display()
display_core.run()
