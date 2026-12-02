# Testa a regra de rede (AP desliga com internet, volta ao desconectar ou se a
# rede salva cair por 2 min). Uso (na pasta firmware/):
#   micropython ../pc/sim/test_network.py
import sys
sys.path.insert(0, "../pc/sim")
sys.path.insert(1, ".")
import asyncio
import network
import utime
from lib import shared_state as ss
from lib import wifi_manager as wm

ok = True


def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name)
    ok = ok and cond


# rede simulada: controla conexão e internet
state = {"connected": False, "internet": False, "wifi_saved": False, "connect_ok": True}
wm._sta_if.isconnected = lambda: state["connected"]
wm._sta_if.ifconfig = lambda: ("192.168.0.42", "255.255.255.0", "192.168.0.1", "8.8.8.8")
wm._sta_if.connect = lambda *a: state.__setitem__("connected", state["connect_ok"])
wm._sta_if.disconnect = lambda: state.__setitem__("connected", False)
wm.load_wifi_properties = lambda: ("Rede", "senha") if state["wifi_saved"] else (None, None)
wm.delete_wifi_properties = lambda: state.__setitem__("wifi_saved", False) or True
wm.save_wifi_properties = lambda s, p: state.__setitem__("wifi_saved", True) or True


async def fake_internet(timeout_s=5):
    return state["connected"] and state["internet"]
wm.has_internet = fake_internet
class _UT:                                      # sem esperas reais no teste
    ticks_ms = staticmethod(utime.ticks_ms)
    ticks_diff = staticmethod(utime.ticks_diff)
    @staticmethod
    def sleep_ms(ms): pass
wm.utime = _UT
wm.WIFI_RETRY_ATTEMPTS = 1


class FakeAP:
    def __init__(self): self.on = False
    def active(self, v=None):
        if v is None: return self.on
        self.on = bool(v)
    def config(self, **k): pass
    def ifconfig(self): return ("192.168.4.1", "255.255.255.0", "192.168.4.1", "8.8.8.8")
wm._ap_if = FakeAP()


_real_sleep = asyncio.sleep_ms


async def fast_sleep(ms):
    # cada espera de 5 s do network_task vira 1 ms (o tempo "passa" rápido)
    await _real_sleep(1 if ms >= 1000 else ms)
asyncio.sleep_ms = fast_sleep


async def tick(n=1):
    """Roda n ciclos do network_task (cada ciclo = 5 s simulados = ~1 ms)."""
    task = asyncio.create_task(wm.network_task(lambda m: None))
    await _real_sleep(3 * n + 2)
    task.cancel()
    await _real_sleep(1)


async def run():
    wm.start_ap()
    check("início: AP ligado (modo AP)", wm._ap_if.active() and ss.get_ap_active())

    # 1) conectou pelo app/monitor: AP desliga NA HORA, mesmo sem internet
    state.update(wifi_saved=True, internet=False, connect_ok=True)
    ok_c, ip = wm.connect_to_wifi("Rede", "senha", save=True)
    check("conectou no Wi-Fi", ok_c and ip == "192.168.0.42")
    check("conectou: AP desligado na hora", not wm._ap_if.active() and not ss.get_ap_active())
    check("modo = wifi (mesmo sem internet)", ss.get_network_info()["mode"] == "wifi")

    # 2) conectou pelo painel local (aberto via AP): AP fica 8 s para a resposta sair
    wm.start_ap()
    wm.connect_to_wifi("Rede", "senha", save=True, keep_ap_ms=50)
    check("pelo painel: AP ainda ligado logo após conectar", wm._ap_if.active())
    await tick()
    check("pelo painel: AP continua até o prazo", wm._ap_if.active())
    await _real_sleep(60)
    await tick()
    check("pelo painel: AP desliga depois do prazo", not wm._ap_if.active())

    # 3) AP ligado por engano com Wi-Fi conectado: monitor desliga
    wm.start_ap()
    await tick()
    check("monitor desliga o AP se o Wi-Fi está conectado", not wm._ap_if.active())

    # 4) rede cai por pouco tempo: AP NÃO volta (fica tentando o Wi-Fi)
    state.update(connected=False, connect_ok=False)
    await tick(2)
    check("rede caiu < 2 min: AP continua desligado", not wm._ap_if.active())

    # 5) rede salva fora por mais de 2 min: AP volta para a placa não sumir
    wm.AP_FALLBACK_MS = 0
    await tick()
    check("rede fora > 2 min: AP religado", wm._ap_if.active())
    wm.AP_FALLBACK_MS = 120000

    # 6) rede voltou: AP desliga de novo
    state.update(connect_ok=True)
    await tick(2)
    check("rede voltou: AP desliga de novo", not wm._ap_if.active())

    # 7) usuário manda desconectar: esquece a rede e liga o AP
    wm.disconnect_wifi(forget=True)
    check("desconectar: AP ligado", wm._ap_if.active())
    check("desconectar: rede esquecida", not state["wifi_saved"])
    await tick()
    check("depois de desconectar, sem rede salva, AP fica ligado", wm._ap_if.active())

asyncio.run(run())

# 7) comando de desconexão vindo da nuvem é executado uma vez só
from lib import cloud_sync as cs
import ujson
resp = ujson.dumps({"status": "ok", "config": None, "command": {"id": "c1", "type": "wifi_disconnect"}})
ss.take_disconnect_request()
cs.apply_command(resp)
check("comando da nuvem vira pedido de desconexão", ss.take_disconnect_request())
cs.apply_command(resp)
check("mesmo comando (mesmo id) não repete", not ss.take_disconnect_request())
ss.set_sensor_data(24.6, 52.3, 3, 300, 900)
check("próximo envio informa cmd_seen = c1", ujson.loads(cs.build_payload())["cmd_seen"] == "c1")
check("próximo envio informa a rede", ujson.loads(cs.build_payload())["network"]["mode"] in ("ap", "wifi", "hybrid", "offline"))
print("RESULTADO", "OK" if ok else "FALHA")
