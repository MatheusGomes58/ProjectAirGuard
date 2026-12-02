# ==============================================================================
# web_server.py — HTTP Server | EcoBreath Merged
# Hardware: ENS160 + AHT21 (sem relés) — dashboard de monitoramento
# ==============================================================================
import uasyncio as asyncio
import ujson
import gc
import os
import utime
from lib import shared_state
from lib import wifi_manager as wifi


def _parse_request(raw):
    try:
        lines = raw.split(b'\r\n')
        req   = lines[0].decode('utf-8', 'ignore')
        parts = req.split(' ')
        method = parts[0] if len(parts) > 0 else 'GET'
        path   = parts[1] if len(parts) > 1 else '/'
        body   = b''
        for i, line in enumerate(lines):
            if line == b'': body = b'\r\n'.join(lines[i+1:]); break
        return method, path, body.decode('utf-8', 'ignore')
    except: return 'GET', '/', ''


def _json_response(writer, data):
    body = ujson.dumps(data)
    writer.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n".format(len(body)).encode())
    writer.write(body.encode())


def _json_str(writer, s):
    writer.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n".format(len(s)).encode())
    writer.write(s.encode())


def _redirect(writer, url):
    writer.write("HTTP/1.1 302 Found\r\nLocation: {}\r\nConnection: close\r\n\r\n".format(url).encode())


def _serve_dashboard(writer):
    try:
        size = os.stat("index.html")[6]
    except:
        err = b"<html><body style='background:#0a0f0d;color:#fff;padding:40px'><h2>index.html not found</h2><p>Run build.py first</p></body></html>"
        writer.write("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n".format(len(err)).encode())
        writer.write(err); return
    writer.write("HTTP/1.1 200 OK\r\nContent-Type: text/html;charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n".format(size).encode())
    with open("index.html", "rb") as f:
        while True:
            chunk = f.read(512)
            if not chunk: break
            writer.write(chunk)


def _serve_static(writer, filepath):
    ctype = 'text/css' if filepath.endswith('.css') else 'application/javascript' if filepath.endswith('.js') else 'application/octet-stream'
    try:
        size = os.stat(filepath)[6]
    except:
        writer.write(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); return
    writer.write("HTTP/1.1 200 OK\r\nContent-Type: {};charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n".format(ctype, size).encode())
    with open(filepath, "rb") as f:
        while True:
            chunk = f.read(512)
            if not chunk: break
            writer.write(chunk)


# ==============================================================================
# Handlers
# ==============================================================================
_last_seen_ms = None      # última vez que a interface local pediu dados
ACCESS_TTL_MS = 60000     # sem pedidos por 60 s, a interface local é considerada fechada


def _touch_access():
    global _last_seen_ms
    _last_seen_ms = utime.ticks_ms()


def _access_active():
    return _last_seen_ms is not None and utime.ticks_diff(utime.ticks_ms(), _last_seen_ms) < ACCESS_TTL_MS


async def _h_data(writer):
    # Quem pede /data é a própria interface aberta: ela marca o acesso ativo.
    _touch_access()
    temp, hum, aqi, tvoc, eco2 = shared_state.get_sensor_data()
    bat_v, bat_p = shared_state.get_battery_data()
    wifi_st, ssid, ip = shared_state.get_wifi_state()
    _json_response(writer, {
        "temperature":   round(temp, 1)  if temp is not None else None,
        "humidity":      round(hum, 1)   if hum  is not None else None,
        "aqi":           aqi,
        "tvoc":          tvoc,
        "eco2":          eco2,
        "battery_volt":  round(bat_v, 2) if bat_v is not None else None,
        "battery_pct":   bat_p,
        "wifi_status":   wifi_st,
        "wifi_ssid":     ssid,
        "wifi_ip":       ip,
        "ap_ip":         wifi.get_ap_ip(),
        "sta_connected": wifi.is_connected(),
        "network":       shared_state.get_network_info(),
        "preferences":   shared_state.get_preferences(),
    })


async def _h_wifi_scan(writer):
    _json_response(writer, {"networks": await wifi.scan_networks_async()})


async def _h_wifi_connect(writer, body):
    try: params = ujson.loads(body)
    except: params = {}
    ssid     = params.get('ssid', '')
    password = params.get('password', '')
    if not ssid:
        _json_str(writer, '{"status":"error","message":"SSID vazio"}'); return
    # o AP desliga 8 s depois, para esta resposta (com o IP novo) chegar
    success, ip = await wifi.connect_to_wifi_async(ssid, password, save=True, keep_ap_ms=8000)
    if success:
        _json_str(writer, '{{"status":"ok","ssid":"{}","ip":"{}"}}'.format(ssid, ip))
    else:
        _json_str(writer, '{"status":"error","message":"Falha na conexao"}')


async def _h_wifi_disconnect(writer):
    # O monitor de rede (main.py) desconecta, esquece a rede e liga o AP logo
    # depois que esta resposta sair (senão a conexão cairia antes da resposta).
    shared_state.request_disconnect()
    _json_str(writer, '{"status":"ok","message":"Desconectando: o AP EcoBreath-AP volta em alguns segundos"}')


async def _h_cloud(writer, body):
    from lib import cloud_sync
    try: params = ujson.loads(body)
    except: params = {}
    if params:
        cloud_sync.set_cloud_config(int(params.get('interval', 30)), bool(params.get('enabled', False)))
    _json_response(writer, {"status": "ok", "cloud": cloud_sync.get_cloud_config()})


async def _h_location(writer, body):
    """Somente leitura: localização automática e publicação no mapa."""
    _json_response(writer, {"status": "ok", "location": shared_state.get_location(),
                            "public": shared_state.get_public()})


async def _h_preferences(writer, body):
    """Lê ou persiste tema e idioma usados pelo dashboard embarcado."""
    try: params = ujson.loads(body)
    except: params = {}
    prefs = shared_state.set_preferences(params.get('theme'), params.get('language'), params.get('energy_saver'), params.get('display_enabled'), params.get('eco_brightness'), params.get('eco_refresh_s'), params.get('eco_sleep_s'), params.get('eco_sensor_s'), params.get('eco_ap_only'), params.get('eco_simple')) if params else shared_state.get_preferences()
    _json_response(writer, {"status": "ok", "preferences": prefs})


# ==============================================================================
# Router
# ==============================================================================
async def _handle(reader, writer):
    try:
        raw = await asyncio.wait_for(reader.read(2048), timeout=5.0)
        if not raw: return
        method, path, body = _parse_request(raw)
        if '?' in path: path = path.split('?', 1)[0]

        if path == '/data':
            await _h_data(writer)
        elif path.startswith('/web/') and method == 'GET':
            _serve_static(writer, path[1:])
        elif path == '/wifi/scan':
            await _h_wifi_scan(writer)
        elif path == '/wifi/connect' and method == 'POST':
            await _h_wifi_connect(writer, body)
        elif path == '/wifi/disconnect' and method == 'POST':
            await _h_wifi_disconnect(writer)
        elif path == '/log':
            _json_response(writer, {"logs": shared_state.get_logs() if _access_active() else []})
        elif path == '/diag':
            from lib import diag
            _json_response(writer, {"diag": diag.snapshot()})
        elif path == '/history':
            _json_response(writer, {"history": shared_state.get_history()[-30:] if _access_active() else []})
        elif path == '/cloud' and method == 'POST':
            await _h_cloud(writer, body)
        elif path == '/cloud' and method == 'GET':
            from lib import cloud_sync
            _json_response(writer, {"cloud": cloud_sync.get_cloud_config()})
        elif path == '/location' and method == 'GET':
            await _h_location(writer, '')
        elif path == '/settings' and method in ('GET', 'POST'):
            await _h_preferences(writer, body if method == 'POST' else '')
        elif path in ('/generate_204', '/hotspot-detect.html', '/ncsi.txt', '/connecttest.txt', '/redirect'):
            _redirect(writer, 'http://{}/'.format(wifi.get_ap_ip()))
        else:
            _serve_dashboard(writer)

        await writer.drain()
    except asyncio.TimeoutError: pass
    except Exception as e: print("[http] ERR:", e)
    finally:
        writer.close()
        await writer.wait_closed()
        gc.collect()


_server = None      # servidor local ativo (só no modo AP ou Wi-Fi sem internet)


async def start_web_server(port=80):
    """Liga o servidor local. Em modo AP ele serve a página e as APIs locais."""
    global _server
    if _server is None:
        _server = await asyncio.start_server(_handle, '0.0.0.0', port)
        print("[web] HTTP porta {}".format(port))
    return _server


def stop_web_server():
    """Desliga o servidor local (modo Wi-Fi com internet: só o Firebase)."""
    global _server
    if _server is not None:
        try:
            _server.close()
        except Exception:
            pass
        _server = None
        print("[web] servidor local desligado (modo Wi-Fi com internet)")
