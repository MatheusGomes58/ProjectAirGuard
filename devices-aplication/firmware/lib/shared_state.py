# ==============================================================================
# shared_state.py — Estado compartilhado thread-safe | EcoBreath Merged
# Hardware: Display + ENS160 + AHT21 + Bateria (sem relés)
# ==============================================================================
import _thread
import ujson
import os
from config import CONFIG_DIR

_lock = _thread.allocate_lock()
STATE_FILE = CONFIG_DIR + "/state.json"

def _ensure_config_dir():
    try: os.stat(CONFIG_DIR)
    except OSError:
        try: os.mkdir(CONFIG_DIR)
        except: pass

# --- Runtime State ---
_wifi_status = "AP"
_wifi_ssid   = ""
_wifi_ip     = ""
_net_mode    = "ap"       # "ap" | "wifi" | "hybrid"

_temperature = None
_humidity    = None
_aqi         = None       # ENS160 AQI UBA (1-5)
_tvoc        = None       # ENS160 TVOC em ppb
_eco2        = None       # ENS160 eCO2 em ppm

_battery_volt = None
_battery_pct  = None

# Preferencias da interface web e do dispositivo.
_theme = "dark"       # "dark" | "light"
_language = "pt"       # "pt" | "en" | "es"
_energy_saver = False
_display_enabled = True

# Status do envio para a nuvem (lido pelo display e pelo dashboard local)
_cloud_state   = "idle"   # "idle" | "ok" | "error"
_cloud_last_ok = None     # ticks_ms do último envio aceito
_cloud_error   = ""

_log_buffer = []
_LOG_MAX    = 15
_history    = []
_HISTORY_MAX = 60

# ==============================================================================
# WiFi
# ==============================================================================
def set_wifi_connected(ssid, ip):
    global _wifi_status, _wifi_ssid, _wifi_ip
    with _lock: _wifi_status = "CONNECTED"; _wifi_ssid = ssid; _wifi_ip = ip

def set_wifi_connecting():
    global _wifi_status
    with _lock: _wifi_status = "CONNECTING"

def set_wifi_ap():
    global _wifi_status
    with _lock: _wifi_status = "AP"

def get_wifi_state():
    with _lock: return _wifi_status, _wifi_ssid, _wifi_ip

_wifi_rssi = None     # dBm do Wi-Fi conectado (atualizado pelo Core 1)
_internet = False     # True = Wi-Fi conectado E internet respondendo
_ap_active = True     # Access Point "EcoBreath-AP" ligado
_disconnect_req = False   # pedido de desconexão vindo do app/API

def set_internet(v):
    global _internet
    with _lock: _internet = bool(v)

def get_internet():
    with _lock: return _internet

def set_ap_active(v):
    global _ap_active
    with _lock: _ap_active = bool(v)

def get_ap_active():
    with _lock: return _ap_active

_ap_off_at = None     # ticks_ms em que o AP deve ser desligado (após conectar)

def schedule_ap_off(delay_ms):
    import time
    global _ap_off_at
    with _lock: _ap_off_at = time.ticks_add(time.ticks_ms(), delay_ms)

def ap_off_pending():
    with _lock: return _ap_off_at is not None

def ap_off_due():
    """True (uma vez) quando chegou a hora agendada de desligar o AP."""
    import time
    global _ap_off_at
    with _lock:
        if _ap_off_at is None or time.ticks_diff(time.ticks_ms(), _ap_off_at) < 0:
            return False
        _ap_off_at = None
        return True

def request_disconnect():
    """Pedido de desconectar do Wi-Fi (app/API). Atendido pelo Core 1."""
    global _disconnect_req
    with _lock: _disconnect_req = True

def take_disconnect_request():
    global _disconnect_req
    with _lock:
        v = _disconnect_req
        _disconnect_req = False
        return v

# ==============================================================================
# Localização e mapa público
# ==============================================================================
# A Pico 2W não tem GPS: a posição exata vem do GPS do celular/navegador do
# usuário (painel local ou app) e fica salva na placa, que a envia à nuvem.
_location = None          # {"lat", "lng", "accuracy", "source", "updated_at"}
_public = False           # True = aparece no mapa público com os dados do sensor
LOC_FILE = CONFIG_DIR + "/location.json"

def set_location(lat, lng, accuracy=None, source="app", stamp=None):
    """Valida e guarda a posição. Retorna o dicionário salvo ou None."""
    global _location
    try:
        lat = float(lat); lng = float(lng)
    except (TypeError, ValueError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180) or (lat == 0 and lng == 0):
        return None
    loc = {"lat": round(lat, 6), "lng": round(lng, 6), "source": source,
           "accuracy": int(accuracy) if isinstance(accuracy, (int, float)) and accuracy >= 0 else None,
           "updated_at": stamp}
    with _lock:
        _location = loc
    _save_location()
    return loc

def clear_location():
    global _location
    with _lock: _location = None
    _save_location()

def get_location():
    with _lock: return dict(_location) if _location else None

def set_public(v):
    global _public
    with _lock: _public = bool(v)
    _save_location()

def get_public():
    with _lock: return _public

def _save_location():
    _ensure_config_dir()
    try:
        with open(LOC_FILE, 'w') as f:
            ujson.dump({"location": _location, "public": _public}, f)
    except: pass

def load_location():
    global _location, _public
    try:
        with open(LOC_FILE, 'r') as f:
            d = ujson.load(f)
        _public = bool(d.get("public", False))
        loc = d.get("location")
        if loc and "lat" in loc and "lng" in loc:
            _location = loc
    except: pass

def get_network_info():
    """Resumo da rede para o dashboard, a nuvem e o display."""
    with _lock:
        if _wifi_status == "CONNECTED":
            # "hybrid" só existe nos segundos entre conectar e o AP desligar
            mode = "wifi" if not _ap_active else "hybrid"
        else:
            mode = "ap" if _ap_active else "offline"
        return {"mode": mode, "ssid": _wifi_ssid, "ip": _wifi_ip, "internet": _internet,
                "ap_active": _ap_active, "rssi": _wifi_rssi}

def set_wifi_rssi(v):
    global _wifi_rssi
    with _lock: _wifi_rssi = v

def get_wifi_rssi():
    with _lock: return _wifi_rssi

# ==============================================================================
# Net mode (ap | wifi | hybrid)
# ==============================================================================
def get_net_mode():
    with _lock: return _net_mode

def set_net_mode(mode):
    global _net_mode
    with _lock: _net_mode = mode

# ==============================================================================
# Sensor (AHT21 + ENS160)
# ==============================================================================
def set_sensor_data(temp, hum, aqi=None, tvoc=None, eco2=None):
    global _temperature, _humidity, _aqi, _tvoc, _eco2
    with _lock:
        _temperature = temp
        _humidity    = hum
        _aqi         = aqi
        _tvoc        = tvoc
        _eco2        = eco2

def get_sensor_data():
    """Retorna (temp, hum, aqi, tvoc, eco2)."""
    with _lock:
        return _temperature, _humidity, _aqi, _tvoc, _eco2

# ==============================================================================
# Battery
# ==============================================================================
def set_battery_data(volt, pct):
    global _battery_volt, _battery_pct
    with _lock: _battery_volt = volt; _battery_pct = pct

def get_battery_data():
    with _lock: return _battery_volt, _battery_pct

# ==============================================================================
# Interface (tema + idioma)
# ==============================================================================
def get_preferences():
    with _lock: return {"theme": _theme, "language": _language, "energy_saver": _energy_saver, "display_enabled": _display_enabled}

def set_preferences(theme=None, language=None, energy_saver=None, display_enabled=None):
    global _theme, _language, _energy_saver, _display_enabled
    with _lock:
        if theme in ("dark", "light"):
            _theme = theme
        if language in ("pt", "en", "es"):
            _language = language
        if isinstance(energy_saver, bool):
            _energy_saver = energy_saver
        if isinstance(display_enabled, bool):
            _display_enabled = display_enabled
    save_state()
    return get_preferences()

# ==============================================================================
# Cloud status
# ==============================================================================
def set_cloud_status(state, error=""):
    global _cloud_state, _cloud_last_ok, _cloud_error
    import time
    with _lock:
        _cloud_state = state
        _cloud_error = error
        if state == "ok":
            _cloud_last_ok = time.ticks_ms()

def get_cloud_status():
    import time
    with _lock:
        age = None
        if _cloud_last_ok is not None:
            age = time.ticks_diff(time.ticks_ms(), _cloud_last_ok) // 1000
        return {"state": _cloud_state, "error": _cloud_error, "age_s": age}

# ==============================================================================
# Log
# ==============================================================================
def add_log(msg):
    global _log_buffer
    with _lock:
        _log_buffer.append(msg)
        if len(_log_buffer) > _LOG_MAX:
            _log_buffer = _log_buffer[-_LOG_MAX:]

def get_logs():
    with _lock: return list(_log_buffer)

# ==============================================================================
# History (leituras ao longo do tempo)
# ==============================================================================
def add_history_point(temp, hum, aqi=None, tvoc=None, eco2=None):
    global _history
    with _lock:
        _history.append({"t": temp, "h": hum, "a": aqi, "v": tvoc, "c": eco2})
        if len(_history) > _HISTORY_MAX:
            _history = _history[-_HISTORY_MAX:]

def get_history():
    with _lock: return list(_history)

# ==============================================================================
# State Persistence
# ==============================================================================
def save_state():
    _ensure_config_dir()
    try:
        with open(STATE_FILE, 'w') as f:
            ujson.dump({"wifi_ssid": _wifi_ssid, "theme": _theme, "language": _language, "energy_saver": _energy_saver, "display_enabled": _display_enabled}, f)
    except: pass

def load_state():
    global _theme, _language, _energy_saver, _display_enabled
    try:
        with open(STATE_FILE, 'r') as f:
            data = ujson.load(f)
            if data.get("theme") in ("dark", "light"):
                _theme = data.get("theme")
            if data.get("language") in ("pt", "en", "es"):
                _language = data.get("language")
            if isinstance(data.get("energy_saver"), bool):
                _energy_saver = data.get("energy_saver")
            if isinstance(data.get("display_enabled"), bool):
                _display_enabled = data.get("display_enabled")
    except: pass
