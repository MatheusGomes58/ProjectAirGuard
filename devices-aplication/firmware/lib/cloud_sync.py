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
import utime
import gc
import os
from lib import shared_state
from lib import wifi_manager as wifi
from lib import diag
from config import CONFIG_DIR, API_HOST, API_PATH, DEVICE_ID, DEVICE_KEY, FW_VERSION

CLOUD_FILE = CONFIG_DIR + "/cloud.json"
TIMEOUT_S = 30          # o handshake TLS da Pico 2W leva vários segundos
LIVE_MS = 2000          # tempo quase real: estado e configurações a cada 2 s
BACKOFF_MAX_S = 30      # após falha, tenta de novo em no máximo 30 s

_sync_interval = 10      # envio ao Firebase a cada 10 s (ajustável pelo app)
_enabled = True
_remote_stamp = None   # updated_at das preferências do app já aplicadas
_cmd_seen = None       # id do último comando do app já executado (ex.: desconectar)


def _ensure_config_dir():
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
    _enabled = True             # Firestore é parte obrigatória do produto
    try:
        with open(CLOUD_FILE, "r") as f:
            data = ujson.load(f)
            _sync_interval = max(10, min(600, int(data.get("interval", 10))))
    except (OSError, ValueError):
        pass


def set_cloud_config(interval, enabled=True):
    global _sync_interval, _enabled
    _sync_interval = max(10, min(600, int(interval)))
    _enabled = True             # não permite desligar a sincronização com o Firestore
    save_cloud_config()


def get_cloud_config():
    cfg = {"device_id": DEVICE_ID, "interval": _sync_interval, "enabled": _enabled,
           "endpoint": "https://{}{}".format(API_HOST, API_PATH),
           "format": "firestore-v2"}
    cfg.update(shared_state.get_cloud_status())
    return cfg


_last_hist_ms = 0
HIST_MS = 60000          # histórico (Firestore) a cada 60 s; o estado vai a cada LIVE_MS


def _hist_due():
    global _last_hist_ms
    now = utime.ticks_ms()
    if utime.ticks_diff(now, _last_hist_ms) >= HIST_MS:
        _last_hist_ms = now
        return True
    return False


def build_payload(hist=False):
    """Monta o JSON da leitura atual, ou None se ainda não há dados.
    hist=True pede à API que grave também o histórico."""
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
        "hist": hist,                              # True a cada 60 s: grava histórico
        "wifi_list": shared_state.get_wifi_list(),  # últimas redes varridas (para o app)
    })


def build_live():
    """Estado para o tempo real: sem histórico, então não mexe no temporizador de 60 s."""
    return build_payload(False)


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
                                 cfg.get("energy_saver"), cfg.get("display_enabled"),
                                 cfg.get("eco_brightness"), cfg.get("eco_refresh_s"),
                                 cfg.get("eco_sleep_s"), cfg.get("eco_sensor_s"),
                                 cfg.get("eco_ap_only"), cfg.get("eco_simple"))
    if isinstance(cfg.get("public"), bool):
        shared_state.set_public(cfg["public"])
    loc = cfg.get("location")
    if isinstance(loc, dict):
        shared_state.set_location(loc.get("lat"), loc.get("lng"), loc.get("accuracy"),
                                  loc.get("source") or "app", loc.get("updated_at"))
    iv = cfg.get("interval")
    if isinstance(iv, int) and 10 <= iv <= 600:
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
    elif cmd.get("type") == "alert":
        shared_state.add_log("[cloud] alerta de emergência do app")
        shared_state.set_alert(True)
    elif cmd.get("type") == "wifi_scan":
        shared_state.add_log("[cloud] app pediu a lista de redes Wi-Fi")
        shared_state.request_wifi_scan()
    elif cmd.get("type") == "wifi_connect":
        ssid = cmd.get("ssid")
        password = cmd.get("password") or ""
        if isinstance(ssid, str) and ssid:
            shared_state.add_log("[cloud] app pediu trocar para '{}'".format(ssid))
            shared_state.request_wifi_change(ssid, password)


def parse_status(head):
    """Extrai o código HTTP de b'HTTP/1.1 200 OK...' (0 se inválido)."""
    try:
        return int(head.split(b" ", 2)[1])
    except (IndexError, ValueError):
        return 0


_conn = None      # (reader, writer), usado somente pela task cloud_sync_task


async def _close_conn():
    global _conn
    if _conn is not None:
        try:
            _conn[1].close()
            await asyncio.wait_for(_conn[1].wait_closed(), TIMEOUT_S)
        except Exception:
            pass
    _conn = None


async def _post(body):
    """POST HTTPS em conexão persistente, usado por uma única task.

    O handshake TLS da Pico é caro. Como não há mais uma segunda task usando a
    conexão, o keep-alive reduz o atraso entre o PWA e o protótipo. Se o proxy
    fechar a conexão, o próximo ciclo abre outra automaticamente.
    """
    global _conn
    data = body.encode()
    for tentativa in (1, 2):
        try:
            if _conn is None:
                gc.collect()
                _conn = await asyncio.wait_for(
                    asyncio.open_connection(API_HOST, 443, ssl=True), TIMEOUT_S)
            reader, writer = _conn
            head = ("POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\n"
                    "X-Device-Key: {}\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n").format(
                        API_PATH, API_HOST, DEVICE_KEY, len(data)).encode()
            writer.write(head)
            writer.write(data)
            await asyncio.wait_for(writer.drain(), TIMEOUT_S)
            status = parse_status(await asyncio.wait_for(reader.readline(), TIMEOUT_S))
            length = None
            keep = True
            while True:
                line = await asyncio.wait_for(reader.readline(), TIMEOUT_S)
                if not line or line == b"\r\n":
                    break
                low = line.lower()
                if low.startswith(b"content-length:"):
                    length = int(line.split(b":", 1)[1])
                elif low.startswith(b"connection:") and b"close" in low:
                    keep = False
            if length is None:
                keep = False
                resp = await asyncio.wait_for(reader.read(4096), TIMEOUT_S)
            else:
                resp = b""
                while len(resp) < length:
                    chunk = await asyncio.wait_for(reader.read(length - len(resp)), TIMEOUT_S)
                    if not chunk:
                        break
                    resp += chunk
            if not keep:
                await _close_conn()
            return status, resp
        except asyncio.TimeoutError:
            await _close_conn()
            raise
        except Exception:
            await _close_conn()
            if tentativa == 2:
                raise
    raise OSError("POST sem resposta")


async def live_sync_task():
    """Compatibilidade para versões antigas que ainda criam esta task.

    A sincronização agora fica em cloud_sync_task(), que é a única task que
    acessa a rede. Manter duas tasks fazendo POST era a causa do travamento
    após o primeiro envio em algumas versões do uasyncio/TLS.
    """
    return


def _log_json(body):
    """Registra o JSON exato que vai para o Firebase (uma linha por campo chave)."""
    shared_state.add_log("[cloud] -> POST https://{}{} ({} bytes)".format(API_HOST, API_PATH, len(body)))
    shared_state.add_log("[cloud]    json: " + body[:300])


async def send_once(hist=None):
    """Envia a leitura atual ao Firebase. Retorna True em sucesso.
    Cada tentativa fica no log do painel. hist=None decide pelo relógio; o
    loop realtime passa o valor explicitamente para não consumir o relógio
    duas vezes."""
    if hist is None:
        hist = _hist_due()
    body = build_payload(hist)
    if hist:
        diag.mem_sample('antes-envio')   # diagnóstico sem gravar flash a cada 2 s
    if body is None:
        shared_state.add_log("[cloud] sem leitura do sensor ainda; envio adiado")
        shared_state.set_cloud_status("error", "sem leitura do sensor")
        return False
    _log_json(body)
    try:
        status, resp = await _post(body)
    except asyncio.TimeoutError:
        shared_state.set_cloud_status("error", "timeout")
        shared_state.add_log("[cloud] FALHA: timeout (sem resposta em {} s)".format(TIMEOUT_S))
        return False
    except Exception as e:
        shared_state.set_cloud_status("error", "rede: {}".format(e))
        shared_state.add_log("[cloud] FALHA de rede: {}".format(e))
        return False
    if (status == 200):
        try:
            if ujson.loads(resp).get("realtime") is False:
                shared_state.set_cloud_status("error", "Realtime Database indisponível")
                shared_state.add_log("[cloud] API gravou, mas realtime falhou")
                return False
        except (ValueError, AttributeError):
            pass
        shared_state.set_cloud_status("ok")
        shared_state.add_log("[cloud] OK HTTP 200 - dados gravados no Firebase")
        apply_remote(resp)
        apply_command(resp)
        return True
    msg = "HTTP {}".format(status)
    try:
        msg += " " + ujson.loads(resp).get("error", "")
    except (ValueError, AttributeError):
        pass
    shared_state.set_cloud_status("error", msg)
    shared_state.add_log("[cloud] FALHA " + msg)
    return False


async def cloud_sync_task():
    """Único loop de sincronização da placa.

    Cada ciclo grava o estado atual no Realtime Database através da ingest.
    A mesma requisição grava o histórico somente quando hist=True. Uma única
    task evita concorrência no Wi-Fi/TLS e garante que uma exceção fique dentro
    do ciclo, sem matar o loop inteiro.
    """
    backoff = 0
    offline_logged = False
    await asyncio.sleep(2)   # primeiro sensor e Wi-Fi têm tempo de iniciar
    while True:
        try:
            if not wifi.is_connected():
                if not offline_logged:
                    shared_state.add_log("[cloud] protótipo OFFLINE: sem Wi-Fi, envio pausado")
                    offline_logged = True
                await asyncio.sleep(2)
                continue
            if offline_logged:
                shared_state.add_log("[cloud] Wi-Fi voltou: retomando o envio")
                offline_logged = False
            ok = await send_once(_hist_due())
            if ok:
                backoff = 0
                await asyncio.sleep_ms(LIVE_MS)
            else:
                backoff = 2 if backoff == 0 else min(BACKOFF_MAX_S, backoff * 2)
                await asyncio.sleep(backoff)
        except Exception as e:
            # Nunca deixar uma falha inesperada encerrar a task realtime.
            shared_state.set_cloud_status("error", "loop: {}".format(e))
            shared_state.add_log("[cloud] loop protegido: {}".format(e))
            await asyncio.sleep(15)
