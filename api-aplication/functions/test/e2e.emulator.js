// Teste de ponta a ponta no Emulator Suite (não toca no projeto real).
// Uso (na pasta api-aplication):
//   DEVICE_KEY=teste firebase emulators:exec --only functions,firestore,auth \
//     --project demo-ecobreath "node functions/test/e2e.emulator.js"
const assert = require("node:assert");

const PROJECT = "demo-ecobreath";
const FN = `http://127.0.0.1:5101/${PROJECT}/us-central1`;
const FS = `http://127.0.0.1:8181/v1/projects/${PROJECT}/databases/(default)/documents`;
const AUTH = "http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1";

async function j(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}

const ok = (name) => console.log("OK  ", name);

(async () => {
  // usuário de teste no emulador de Auth
  const signUp = await j(`${AUTH}/accounts:signUp?key=fake`, {
    method: "POST", body: JSON.stringify({ email: "a@b.com", password: "123456", returnSecureToken: true }),
  });
  const { idToken, localId: uid } = signUp.body;
  // dispositivo cadastrado pelo app (como o addDeviceModal faz)
  await j(`${FS}/devices?documentId=pico-001`, {
    method: "POST", headers: { Authorization: "Bearer owner" },
    body: JSON.stringify({ fields: { code: { stringValue: "pico-001" }, uids: { arrayValue: { values: [{ stringValue: uid }] } } } }),
  });

  const reading = { device_id: "pico-001", temperature: 24.6, humidity: 52.3, aqi: 4, tvoc: 900, eco2: 1500,
    battery_volt: 3.85, battery_pct: 70, fw: "2.1.0", prefs: { theme: "dark", language: "pt", energy_saver: false, display_enabled: true } };

  let r = await j(`${FN}/ingest`, { method: "POST", body: JSON.stringify(reading) });
  assert.equal(r.status, 401); ok("ingest sem chave -> 401");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify({ ...reading, device_id: "outro" }) });
  assert.equal(r.status, 404); ok("ingest de dispositivo não cadastrado -> 404");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify({ ...reading, aqi: 9 }) });
  assert.equal(r.status, 400); ok("ingest com AQI inválido -> 400");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify(reading) });
  assert.equal(r.status, 200); assert.equal(r.body.config, null); ok("ingest válido -> 200 (sem config do app ainda)");

  r = await j(`${FN}/readDevice?device_id=pico-001`);
  assert.equal(r.status, 200);
  assert.equal(r.body.latest.aqi, 4); assert.equal(r.body.latest.eco2, 1500);
  assert.equal(r.body.device_prefs.theme, "dark"); assert.equal(r.body.count, 1);
  ok("deviceData devolve leitura, prefs da placa e histórico");

  r = await j(`${FN}/deviceConfig`, { method: "POST", body: JSON.stringify({ device_id: "pico-001", theme: "light" }) });
  assert.equal(r.status, 401); ok("deviceConfig sem login -> 401");

  r = await j(`${FN}/deviceConfig`, { method: "POST", headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ device_id: "pico-001", theme: "light", energy_saver: true }) });
  assert.equal(r.status, 200); assert.equal(r.body.config.theme, "light"); ok("deviceConfig do dono -> 200");

  const other = await j(`${AUTH}/accounts:signUp?key=fake`, { method: "POST", body: JSON.stringify({ email: "x@y.com", password: "123456", returnSecureToken: true }) });
  r = await j(`${FN}/deviceConfig`, { method: "POST", headers: { Authorization: `Bearer ${other.body.idToken}` },
    body: JSON.stringify({ device_id: "pico-001", theme: "dark" }) });
  assert.equal(r.status, 403); ok("deviceConfig de outro usuário -> 403");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify(reading) });
  assert.equal(r.status, 200);
  assert.equal(r.body.config.theme, "light"); assert.equal(r.body.config.energy_saver, true);
  assert.ok(r.body.config.updated_at);
  ok("próximo ingest devolve a config do app para a placa");

  // ── Desconectar Wi-Fi pelo app (comando único) ──
  r = await j(`${FN}/deviceCommand`, { method: "POST", body: JSON.stringify({ device_id: "pico-001", type: "wifi_disconnect" }) });
  assert.equal(r.status, 401); ok("deviceCommand sem login -> 401");

  r = await j(`${FN}/deviceCommand`, { method: "POST", headers: { Authorization: `Bearer ${other.body.idToken}` },
    body: JSON.stringify({ device_id: "pico-001", type: "wifi_disconnect" }) });
  assert.equal(r.status, 403); ok("deviceCommand de outro usuário -> 403");

  r = await j(`${FN}/deviceCommand`, { method: "POST", headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ device_id: "pico-001", type: "reboot" }) });
  assert.equal(r.status, 400); ok("deviceCommand com tipo inválido -> 400");

  r = await j(`${FN}/deviceCommand`, { method: "POST", headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ device_id: "pico-001", type: "wifi_disconnect" }) });
  assert.equal(r.status, 200); const cmdId = r.body.command.id; ok("deviceCommand do dono -> 200");

  const net = { mode: "wifi", ssid: "Casa", ip: "192.168.0.42", internet: true, ap_active: false, rssi: -58 };
  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify({ ...reading, network: net, cmd_seen: null }) });
  assert.equal(r.body.command.id, cmdId); assert.equal(r.body.command.type, "wifi_disconnect");
  ok("ingest entrega o comando pendente para a placa");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" }, body: JSON.stringify({ ...reading, network: { ...net, mode: "ap", ap_active: true, internet: false }, cmd_seen: cmdId }) });
  assert.equal(r.body.command, null); ok("placa confirma (cmd_seen) e o comando não é reenviado");

  r = await j(`${FN}/readDevice?device_id=pico-001`);
  assert.ok(r.body.command.done_at); assert.equal(r.body.network.mode, "ap");
  ok("readDevice mostra comando concluído e a placa em modo AP");

  // ── Mapa público ──
  r = await j(`${FN}/publicDevices`);
  assert.equal(r.status, 200); assert.equal(r.body.count, 0); ok("mapa público começa vazio (dispositivo privado)");

  // placa informa localização exata e pede para aparecer no mapa
  const here = { lat: -23.5505199, lng: -46.6333084, accuracy: 6, source: "painel" };
  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" },
    body: JSON.stringify({ ...reading, location: here, public: true, cmd_seen: cmdId }) });
  assert.equal(r.status, 200);
  r = await j(`${FN}/publicDevices?lat=-23.56&lng=-46.64&radius_km=5`);
  assert.equal(r.body.count, 1);
  const pub = r.body.devices[0];
  assert.equal(pub.lat, -23.55052); assert.equal(pub.aqi, 4); assert.equal(pub.online, true);
  assert.ok(pub.distance_km < 2);
  for (const k of ["uids", "usersData", "device_config", "device_network", "device_command", "code"]) assert.equal(pub[k], undefined, k);
  ok("placa pública aparece no mapa com posição exata e só dados públicos");

  r = await j(`${FN}/publicDevices?lat=-22.9&lng=-43.2&radius_km=10`);
  assert.equal(r.body.count, 0); ok("filtro por região: fora do raio não aparece");

  // dono tira do mapa pelo app
  r = await j(`${FN}/deviceConfig`, { method: "POST", headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ device_id: "pico-001", public: false }) });
  assert.equal(r.status, 200);
  r = await j(`${FN}/publicDevices`);
  assert.equal(r.body.count, 0); ok("dono desativa: some do mapa na hora");

  r = await j(`${FN}/ingest`, { method: "POST", headers: { "X-Device-Key": "teste" },
    body: JSON.stringify({ ...reading, location: here, public: true, cmd_seen: cmdId }) });
  assert.equal(r.body.config.public, false);
  r = await j(`${FN}/publicDevices`);
  assert.equal(r.body.count, 0); ok("placa antiga não religa: a escolha do app prevalece e volta para a placa");

  console.log("RESULTADO OK");
})().catch((e) => { console.error("FALHA", e.message); process.exit(1); });
