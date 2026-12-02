# Simulação mínima de network (só para importar wifi_manager nos testes do PC).
AP_IF = 1
STA_IF = 0


class WLAN:
    def __init__(self, i): self._a = False
    def active(self, v=None):
        if v is None: return self._a
        self._a = v
    def isconnected(self): return True
    def ifconfig(self): return ("127.0.0.1", "255.0.0.0", "127.0.0.1", "8.8.8.8")
    def config(self, **k): pass
    def connect(self, *a): pass
    def disconnect(self): pass
    def scan(self): return []
