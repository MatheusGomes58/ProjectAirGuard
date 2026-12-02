# Testa lib/cloud_sync.py contra um servidor HTTP local (sem TLS).
# Uso (na pasta firmware/): micropython ../pc/sim/test_cloud.py <porta>
# O servidor (tools/sim/fake_api.py) responde conforme o caminho.
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import asyncio
import json
port = int(sys.argv[1])

import config
config.API_HOST = "127.0.0.1"
from lib import cloud_sync as cs
from lib import shared_state as ss
cs.TIMEOUT_S = 2

# no PC não há TLS para 127.0.0.1: conecta em texto puro na porta do teste
_open = asyncio.open_connection
def _plain(host, p, ssl=None):
    return _open(host, port)
asyncio.open_connection = _plain

ok = True
def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name)
    ok = ok and cond

ss.set_sensor_data(24.6, 52.3, 4, 900, 1500)
ss.set_battery_data(3.85, 70)
p = json.loads(cs.build_payload())
check("payload tem todos os campos", sorted(p) == sorted(
    ["device_id", "temperature", "humidity", "aqi", "tvoc", "eco2", "battery_volt", "battery_pct", "fw",
     "prefs", "network", "location", "public", "cmd_seen", "hist", "wifi_list"]))
check("payload hist padrão é falso", p["hist"] is False)
check("payload leva a lista Wi-Fi", isinstance(p["wifi_list"], list))
check("payload leva as preferências da placa", p["prefs"]["theme"] in ("dark", "light"))

async def main():
    cs.API_PATH = "/ok"
    check("200 -> sucesso", await cs.send_once(False))
    check("200 consecutivo -> sucesso", await cs.send_once(False))
    check("status ok", ss.get_cloud_status()["state"] == "ok")
    cs.API_PATH = "/unauthorized"
    check("401 -> falha", not await cs.send_once())
    check("mensagem de erro da API", "401" in ss.get_cloud_status()["error"])
    cs.API_PATH = "/slow"
    check("servidor lento -> timeout sem travar", not await cs.send_once())
    check("erro = timeout", ss.get_cloud_status()["error"] == "timeout")
    cs.API_PATH = "/withconfig"
    check("200 com config do app", await cs.send_once())
    pr = ss.get_preferences()
    check("app -> placa: tema/economia/idioma aplicados", pr["theme"] == "light" and pr["energy_saver"] is True and pr["language"] == "en")
    check("app -> placa: intervalo aplicado", cs._sync_interval == 120)
    ss.set_preferences(theme="dark")             # usuário muda no painel local da placa
    await cs.send_once()                         # mesma config (mesmo updated_at) não sobrescreve
    check("config repetida não desfaz mudança local", ss.get_preferences()["theme"] == "dark")
    asyncio.open_connection = lambda h, p, ssl=None: _open(h, 1)   # porta fechada
    check("sem servidor -> falha de rede", not await cs.send_once())

asyncio.run(main())
print("RESULTADO", "OK" if ok else "FALHA")
