# ==============================================================================
# wifi_manager.py — Wi-Fi + Access Point | EcoBreath
#
# Regra de rede (um modo de cada vez, nunca os dois juntos):
#   * Modo Wi-Fi: conectou numa rede Wi-Fi -> o AP "EcoBreath-AP" é DESLIGADO
#     na hora e a placa fica só no Wi-Fi (painel em http://<ip da rede>/).
#   * Modo AP: sem Wi-Fi salvo, ou o usuário mandou desconectar (painel local,
#     app ou API) -> a placa esquece a rede e liga o AP (192.168.4.1).
#   * Se a rede salva cair, a placa tenta reconectar; só depois de
#     AP_FALLBACK_MS sem conseguir ela liga o AP para não ficar inacessível,
#     e desliga de novo assim que a rede voltar.
#   * "internet" é só informativo (mostrado no app); não decide o modo.
# ==============================================================================
import network
import utime
import usocket
import uasyncio as asyncio
import ujson
import os
from lib import shared_state
from config import AP_SSID, WIFI_RETRY_ATTEMPTS, WIFI_RETRY_DELAY_MS, CONFIG_DIR

_ap_if = network.WLAN(network.AP_IF)
_sta_if = network.WLAN(network.STA_IF)
WIFI_FILE = CONFIG_DIR + "/wifi.json"
AP_FALLBACK_MS = 120000          # 2 min sem a rede salva -> religa o AP
INTERNET_HOSTS = (("firestore.googleapis.com", 443), ("www.google.com", 80))


def _ensure_config_dir():
    try: os.stat(CONFIG_DIR)
    except OSError: os.mkdir(CONFIG_DIR)


# --- Persistência ---
def load_wifi_properties():
    try:
        with open(WIFI_FILE, 'r') as f:
            data = ujson.load(f)
            return data.get('ssid'), data.get('password')
    except: return None, None


def save_wifi_properties(ssid, password):
    _ensure_config_dir()
    try:
        with open(WIFI_FILE, 'w') as f: ujson.dump({"ssid": ssid, "password": password}, f)
        return True
    except: return False


def delete_wifi_properties():
    try: os.remove(WIFI_FILE); return True
    except: return False


# --- Access Point ---
def start_ap():
    if not _sta_if.isconnected(): _sta_if.active(False)
    _ap_if.active(False); utime.sleep_ms(500)
    _ap_if.active(True)
    for _ in range(30):
        if _ap_if.active(): break
        utime.sleep_ms(200)
    try: _ap_if.config(essid=AP_SSID, security=0, password='')
    except:
        try: _ap_if.config(essid=AP_SSID, authmode=0)
        except:
            try: _ap_if.config(essid=AP_SSID, security=0)
            except: _ap_if.config(essid=AP_SSID)
    utime.sleep_ms(1000)
    ip = _ap_if.ifconfig()[0]
    if not _sta_if.isconnected():
        shared_state.set_wifi_ap()
    shared_state.set_ap_active(True)
    return ip


def get_ap_ip():
    return _ap_if.ifconfig()[0] if _ap_if.active() else "0.0.0.0"


def ap_active():
    return _ap_if.active()


def stop_ap():
    _ap_if.active(False)
    shared_state.set_ap_active(False)


# --- Scan ---
async def scan_networks_async():
    """Escaneia sem travar o loop (a espera de 1 s deixa o envio e o servidor rodarem)."""
    _sta_if.active(True)
    await asyncio.sleep_ms(1000)
    return scan_networks()


def scan_networks():
    _sta_if.active(True)
    try: results = _sta_if.scan()
    except: return []
    networks = []; seen = set()
    for r in results:
        ssid = r[0].decode('utf-8', 'ignore').strip()
        if not ssid or ssid in seen: continue
        seen.add(ssid)
        rssi = r[3]
        signal = 4 if rssi >= -50 else 3 if rssi >= -60 else 2 if rssi >= -70 else 1 if rssi >= -80 else 0
        networks.append({"ssid": ssid, "rssi": rssi, "signal": signal, "secure": r[4] != 0})
    networks.sort(key=lambda x: x['rssi'], reverse=True)
    return networks


# --- DNS ---
def _fix_dns():
    """O DHCP da rede nem sempre repassa o DNS para o MicroPython (getaddrinfo
    falha com -2 mesmo conectado). Define o DNS do roteador e, se não houver,
    um DNS público, mantendo IP, máscara e gateway."""
    try:
        ip, mask, gw, dns = _sta_if.ifconfig()
        if dns in ("0.0.0.0", "", None) or dns == ip:
            dns = "8.8.8.8"
        _sta_if.ifconfig((ip, mask, gw, dns))
    except Exception as e:
        shared_state.add_log("[wifi] DNS não ajustado: {}".format(e))


# --- Connect ---
async def connect_to_wifi_async(ssid, password, save=True, keep_ap_ms=0):
    """Mesma regra de connect_to_wifi, mas sem travar o loop: as esperas liberam
    o núcleo 1 para o envio e o servidor web continuarem atendendo."""
    shared_state.set_wifi_connecting()
    _sta_if.active(True)
    await asyncio.sleep_ms(500)
    if _sta_if.isconnected():
        _sta_if.disconnect()
        await asyncio.sleep_ms(1000)
    _sta_if.connect(ssid, password)
    for _ in range(WIFI_RETRY_ATTEMPTS):
        if _sta_if.isconnected():
            break
        await asyncio.sleep_ms(WIFI_RETRY_DELAY_MS)
    if _sta_if.isconnected():
        _fix_dns()
        ip = _sta_if.ifconfig()[0]
        shared_state.set_wifi_connected(ssid, ip)
        if save:
            save_wifi_properties(ssid, password)
        if _ap_if.active():
            if keep_ap_ms:
                shared_state.schedule_ap_off(keep_ap_ms)
            else:
                stop_ap()
        return True, ip
    _sta_if.disconnect()
    shared_state.set_wifi_ap()
    return False, ""


def connect_to_wifi(ssid, password, save=True, keep_ap_ms=0):
    """Conecta no Wi-Fi e, se conseguir, desliga o AP (modo só Wi-Fi).
    keep_ap_ms: atraso antes de desligar o AP, para a página que pediu a
    conexão (aberta pelo AP) receber a resposta com o novo IP."""
    shared_state.set_wifi_connecting()
    _sta_if.active(True); utime.sleep_ms(500)
    if _sta_if.isconnected(): _sta_if.disconnect(); utime.sleep_ms(1000)
    _sta_if.connect(ssid, password)
    for _ in range(WIFI_RETRY_ATTEMPTS):
        if _sta_if.isconnected(): break
        utime.sleep_ms(WIFI_RETRY_DELAY_MS)
    if _sta_if.isconnected():
        _fix_dns()
        ip = _sta_if.ifconfig()[0]
        shared_state.set_wifi_connected(ssid, ip)
        if save: save_wifi_properties(ssid, password)
        if _ap_if.active():
            if keep_ap_ms:
                shared_state.schedule_ap_off(keep_ap_ms)   # o monitor desliga depois
            else:
                stop_ap()
        return True, ip
    _sta_if.disconnect()
    shared_state.set_wifi_ap()
    return False, ""


def disconnect_wifi(forget=True):
    """Desconecta (pedido do usuário): esquece a rede e volta ao modo AP."""
    if _sta_if.isconnected(): _sta_if.disconnect()
    _sta_if.active(False)
    if forget:
        delete_wifi_properties()
    shared_state.set_internet(False)
    start_ap()


def get_sta_ip():
    return _sta_if.ifconfig()[0] if _sta_if.isconnected() else ""


def is_connected():
    return _sta_if.isconnected()


def get_rssi():
    """Intensidade do sinal (dBm) da rede conectada, ou None."""
    try:
        return _sta_if.status("rssi") if _sta_if.isconnected() else None
    except Exception:
        return None


def try_saved_wifi():
    ssid, password = load_wifi_properties()
    if ssid:
        success, _ = connect_to_wifi(ssid, password, save=False)
        return success
    return False


# --- Internet de verdade (não só associado ao roteador) ---
async def has_internet(timeout_s=5):
    """True se resolve DNS e abre TCP em algum host conhecido."""
    if not _sta_if.isconnected():
        return False
    for host, port in INTERNET_HOSTS:
        try:
            r, w = await asyncio.wait_for(asyncio.open_connection(host, port), timeout_s)
            w.close()
            try:
                await w.wait_closed()
            except Exception:
                pass
            return True
        except Exception:
            continue
    return False


async def network_task(log=print):
    """Mantém a regra de rede (roda no Core 1, a cada 2 s)."""
    lost_since = None
    tick = 0
    while True:
        await asyncio.sleep_ms(2000)
        tick += 1
        # Economia "só AP": desliga o Wi-Fi e fica só no AP. Ao sair da economia
        # (ou desligar a opção), o Wi-Fi salvo volta sozinho.
        prefs = shared_state.get_preferences()
        if prefs.get("energy_saver") and prefs.get("eco_ap_only"):
            if _sta_if.isconnected() or _sta_if.active():
                log("[rede] economia só-AP: desligando o Wi-Fi")
                _sta_if.disconnect()
                _sta_if.active(False)
            if not _ap_if.active():
                start_ap()
            shared_state.set_internet(False)
            continue
        if not prefs.get("energy_saver") or not prefs.get("eco_ap_only"):
            if not _sta_if.active() and load_wifi_properties()[0] and not _sta_if.isconnected():
                _sta_if.active(True)
        # desligamento do AP agendado por connect_to_wifi(keep_ap_ms=...)
        if shared_state.ap_off_due() and _sta_if.isconnected() and _ap_if.active():
            log("[rede] conectado no Wi-Fi: desligando o AP")
            stop_ap()
        ssid, _ = load_wifi_properties()
        if not ssid:
            shared_state.set_internet(False)
            if not _ap_if.active():
                log("[rede] sem Wi-Fi salvo: ligando o AP")
                start_ap()
            lost_since = None
            continue
        if _sta_if.isconnected():
            lost_since = None
            if _ap_if.active() and not shared_state.ap_off_pending():
                log("[rede] conectado no Wi-Fi: desligando o AP")
                stop_ap()
            if tick % 15 == 1:                       # internet: só informativo (~30 s)
                shared_state.set_internet(await has_internet())
            continue
        # rede salva fora do ar: tenta reconectar; AP só depois do prazo
        shared_state.set_internet(False)
        if lost_since is None:
            lost_since = utime.ticks_ms()
        log("[rede] reconectando em '{}'...".format(ssid))
        if try_saved_wifi():
            lost_since = None
            continue
        if not _ap_if.active() and utime.ticks_diff(utime.ticks_ms(), lost_since) >= AP_FALLBACK_MS:
            log("[rede] rede salva fora há 2 min: ligando o AP")
            start_ap()


# --- DNS Captivo (só atende enquanto o AP estiver ligado) ---
async def dns_server_task():
    sock = usocket.socket(usocket.AF_INET, usocket.SOCK_DGRAM)
    sock.setsockopt(usocket.SOL_SOCKET, usocket.SO_REUSEADDR, 1)
    sock.bind(('0.0.0.0', 53))
    sock.setblocking(False)
    while True:
        if not _ap_if.active():
            await asyncio.sleep_ms(1000)
            continue
        try:
            data, addr = sock.recvfrom(512)
            if data and len(data) > 12:
                ip_bytes = bytes(int(x) for x in get_ap_ip().split('.'))
                tid = data[:2]
                flags = b'\x81\x80'
                qd = data[4:6]
                header = tid + flags + qd + b'\x00\x01\x00\x00\x00\x00'
                qend = 12
                while qend < len(data) and data[qend] != 0: qend += data[qend] + 1
                qend += 5
                question = data[12:qend]
                answer = b'\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04' + ip_bytes
                sock.sendto(header + question + answer, addr)
        except OSError: pass
        await asyncio.sleep_ms(50)
