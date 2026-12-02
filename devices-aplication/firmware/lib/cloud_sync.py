# ==============================================================================
# cloud_sync.py — Envio das leituras para a API EcoBreath (Cloud Function)
#
# POST https://<região>-<projeto>.cloudfunctions.net/ingest
#   Headers: Content-Type: application/json
#            X-Device-Key: <DEVICE_KEY de config.py>
#   Body:    {"device_id", "temperature", "humidity", "aqi", "tvoc", "eco2",
#             "battery_volt", "battery_pct", "fw"}
#   Resposta 200: {"status":"ok", ...}
#
# A função grava no Firestore em devices/{device_id} (último valor) e em
# devices/{device_id}/readings (histórico) — o mesmo formato que o front lê.
#
# Resiliência:
#   * roda no Core 1 (uasyncio); o display e o botão ficam no Core 0 e nunca
#     esperam a rede;
#   * conexão e leitura com timeout (asyncio.wait_for);
#   * em falha, tenta de novo com espera crescente (15 s, 30 s, 60 s ... até 5 min);
#   * respostas 4xx (ex.: chave errada) não são repetidas em loop rápido.
# ==============================================================================
import uasyncio as asyncio
import ujson
import gc
from lib import shared_state
from lib import wifi_manager as wifi
from config import CONFIG_DIR, API_HOST, API_PATH, DEVICE_ID, DEVICE_KEY, FW_VERSION

CLOUD_FILE = CONFIG_DIR + "/cloud.json"
TIMEOUT_S = 15
BACKOFF_MAX_S = 300

_sync_interval = 60
_enabled = True
_remote_stamp = None   # updated_at das preferências do app já aplicadas
_cmd_seen = None       # id do último comando do app já executado (ex.: desconectar)


def _ensure_config_dir():
    import os
    try: os.stat(CONFIG_DIR)
    except OSError: os.mkdir(CONFIG_DIR)


def save_cloud_config():
    _ensure_config_dir()
    try:
        with open(CLOUD_FILE, "w") as f:
            ujson.dump({"interval": _sync_interval, "enabled": _enabled}, f)
    except OSError:
        pass


def load_cloud_config():
    global _sync_interval, _enabled
    try:
        with open(CLOUD_FILE, "r") as f:
            data = ujson.load(f)
            _sync_interval = max(30, min(600, int(data.get("interval", 60))))
            _enabled = bool(data.get("enabled", True))
    except (OSError, ValueError):
        pass


def set_cloud_config(interval, enabled):
    global _sync_interval, _enabled
    _sync_interval = max(30, min(600, int(interval)))
    _enabled = bool(enabled)
    save_cloud_config()


def get_cloud_config():
    cfg = {"device_id": DEVICE_ID, "interval": _sync_interval, "enabled": _enabled,
           "endpoint": "https://{}{}".format(API_HOST, API_PATH)}
    cfg.update(shared_state.get_cloud_status())
    return cfg


def build_payload():
    """Monta o JSON da leitura atual, ou None se ainda não há dados."""
    temp, hum, aqi, tvoc, eco2 = shared_state.get_sensor_data()
    if temp is None and aqi is None:
        return None
    bat_v, bat_p = shared_state.get_battery_data()
    return ujson.dumps({
        "device_id": DEVICE_ID,
        "temperature": round(temp, 1) if temp is not None else None,
        "humidity": round(hum, 1) if hum is not None else None,
        "aqi": aqi,
        "tvoc": tvoc,
        "eco2": eco2,
        "battery_volt": round(bat_v, 2) if bat_v is not None else None,
        "battery_pct": bat_p,
        "fw": FW_VERSION,
        "prefs": shared_state.get_preferences(),   # protótipo → app
        "network": shared_state.get_network_info(),
        "location": shared_state.get_location(),   # posição exata (definida pelo usuário)
        "public": shared_state.get_public(),       # aparece no mapa público?
        "cmd_seen": _cmd_seen,                     # último comando já executado
    })


def apply_remote(resp):
    """Aplica as preferências que a API devolve (app → protótipo).
    Resposta: {"status":"ok","config":{"theme","language","energy_saver",
    "display_enabled","interval","updated_at"}}. Só aplica se updated_at mudou,
    para não desfazer uma mudança feita no painel local da Pico."""
    global _remote_stamp, _sync_interval
    try:
        cfg = ujson.loads(resp).get("config") or {}
    except (ValueError, AttributeError):
        return
    stamp = cfg.get("updated_at")
    if not stamp or stamp == _remote_stamp:
        return
    _remote_stamp = stamp
    shared_state.set_preferences(cfg.get("theme"), cfg.get("language"),
                                 cfg.get("energy_saver"), cfg.get("display_enabled"))
    if isinstance(cfg.get("public"), bool):
        shared_state.set_public(cfg["public"])
    loc = cfg.get("location")
    if isinstance(loc, dict):
        shared_state.set_location(loc.get("lat"), loc.get("lng"), loc.get("accuracy"),
                                  loc.get("source") or "app", loc.get("updated_at"))
    iv = cfg.get("interval")
    if isinstance(iv, int) and 30 <= iv <= 600:
        _sync_interval = iv
    shared_state.add_log("[cloud] preferências do app aplicadas")


def apply_command(resp):
    """Comando único vindo do app/API: {"command":{"id","type":"wifi_disconnect"}}.
    Cada id é executado uma vez só; o próximo envio informa cmd_seen."""
    global _cmd_seen
    try:
        cmd = ujson.loads(resp).get("command") or {}
    except (ValueError, AttributeError):
        return
    cid = cmd.get("id")
    if not cid or cid == _cmd_seen:
        return
    _cmd_seen = cid
    if cmd.get("type") == "wifi_disconnect":
        shared_state.add_log("[cloud] app pediu para desconectar do Wi-Fi")
        shared_state.request_disconnect()


def parse_status(head):
    """Extrai o código HTTP de b'HTTP/1.1 200 OK...' (0 se inválido)."""
    try:
        return int(head.split(b" ", 2)[1])
    except (IndexError, ValueError):
        return 0


async def _post(body):
    """POST HTTPS não bloqueante. Retorna (status_http, corpo)."""
    reader = writer = None
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(API_HOST, 443, ssl=True), TIMEOUT_S)
        data = body.encode()
        req = ("POST {} HTTP/1.0\r\nHost: {}\r\nContent-Type: application/json\r\n"
               "X-Device-Key: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n").format(
                   API_PATH, API_HOST, DEVICE_KEY, len(data))
        writer.write(req.encode())
        writer.write(data)
        await asyncio.wait_for(writer.drain(), TIMEOUT_S)
        status = parse_status(await asyncio.wait_for(reader.readline(), TIMEOUT_S))
        while True:                                   # pula os headers
            line = await asyncio.wait_for(reader.readline(), TIMEOUT_S)
            if not line or line == b"\r\n":
                break
        resp = await asyncio.wait_for(reader.read(1024), TIMEOUT_S)
        return status, resp
    finally:
        if writer is not None:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass
        gc.collect()


async def send_once():
    """Envia a leitura atual. Retorna True em sucesso."""
    body = build_payload()
    if body is None:
        return False
    try:
        status, resp = await _post(body)
    except asyncio.TimeoutError:
        shared_state.set_cloud_status("error", "timeout")
        shared_state.add_log("[cloud] timeout")
        return False
    except Exception as e:
        shared_state.set_cloud_status("error", "rede: {}".format(e))
        shared_state.add_log("[cloud] erro de rede: {}".format(e))
        return False
    if status == 200:
        shared_state.set_cloud_status("ok")
        shared_state.add_log("[cloud] OK")
        apply_remote(resp)
        apply_command(resp)
        return True
    msg = "HTTP {}".format(status)
    try:
        msg += " " + ujson.loads(resp).get("error", "")
    except (ValueError, AttributeError):
        pass
    shared_state.set_cloud_status("error", msg)
    shared_state.add_log("[cloud] " + msg)
    return False


async def cloud_sync_task():
    backoff = 0
    await asyncio.sleep(10)   # dá tempo ao Wi-Fi e ao primeiro ciclo do sensor
    while True:
        if not _enabled:
            shared_state.set_cloud_status("idle")
            await asyncio.sleep(5)
            continue
        if not wifi.is_connected():
            await asyncio.sleep(5)
            continue
        ok = await send_once()
        if ok:
            backoff = 0
            await asyncio.sleep(_sync_interval)
        else:
            backoff = 15 if backoff == 0 else min(BACKOFF_MAX_S, backoff * 2)
            await asyncio.sleep(max(backoff, 15))
