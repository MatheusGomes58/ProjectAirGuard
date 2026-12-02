# Servidor de teste para tools/sim/test_cloud.py (roda no Python do PC).
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path == "/slow":
            time.sleep(5); return
        ok_json = self.headers.get("Content-Type") == "application/json"
        data = json.loads(body)
        if self.path == "/unauthorized":
            code, out = 401, {"error": "invalid device key"}
        elif self.path == "/withconfig":
            # mesma resposta da API real quando o app mudou a config da placa
            code, out = 200, {"status": "ok", "config": {"theme": "light", "energy_saver": True,
                              "language": "en", "interval": 120, "updated_at": "2026-12-01T18:00:00Z"}}
        elif ok_json and data.get("device_id") == "J3zCshT2v3ZgzS1wPIIG" and self.headers.get("X-Device-Key") is not None:
            code, out = 200, {"status": "ok", "config": None}
        else:
            code, out = 400, {"error": "bad request"}
        raw = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


srv = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H)
srv.handle_error = lambda *a: None   # o teste de timeout fecha a conexão de propósito
srv.serve_forever()
