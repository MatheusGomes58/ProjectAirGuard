# Testa localização e mapa público no firmware.
# Uso (na pasta firmware/): micropython ../pc/sim/test_location.py
import sys
sys.path.insert(0, "../pc/sim"); sys.path.insert(1, ".")
import ujson
from lib import shared_state as ss
from lib import cloud_sync as cs
ok = True
def check(name, cond):
    global ok
    print(("OK   " if cond else "FALHA"), name); ok = ok and cond

ss.clear_location(); ss.set_public(False)
check("começa privado e sem localização", ss.get_location() is None and not ss.get_public())
check("recusa latitude inválida", ss.set_location(120, 10) is None)
check("recusa 0,0 (GPS sem sinal)", ss.set_location(0, 0) is None)
check("recusa texto", ss.set_location("abc", 1) is None)
l = ss.set_location(-23.5505199, -46.6333084, 8.4, "painel")
check("aceita e arredonda a 6 casas (~10 cm)", l["lat"] == -23.55052 and l["lng"] == -46.633308 and l["accuracy"] == 8)
ss.set_public(True)
ss._location = None; ss._public = False; ss.load_location()
check("persistência: volta depois de reiniciar", ss.get_public() and ss.get_location()["lng"] == -46.633308)
ss.set_sensor_data(24.6, 52.3, 3, 300, 900)
p = ujson.loads(cs.build_payload())
check("envio leva localização e visibilidade", p["public"] is True and p["location"]["lat"] == -23.55052)
cs._remote_stamp = None
cs.apply_remote(ujson.dumps({"config": {"public": False, "updated_at": "t1",
                                        "location": {"lat": -22.9068, "lng": -43.1729, "accuracy": 5, "source": "app"}}}))
check("app -> placa: visibilidade e localização aplicadas",
      not ss.get_public() and ss.get_location()["lat"] == -22.9068 and ss.get_location()["source"] == "app")
ss.clear_location(); ss.set_public(False)
print("RESULTADO", "OK" if ok else "FALHA")
