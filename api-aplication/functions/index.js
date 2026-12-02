/**
 * API EcoBreath — Cloud Functions (2ª geração, Node 22)
 *
 * Um único documento por dispositivo no Firestore, lido pelo front e pela API:
 *
 *   devices/{code}
 *     temperature, humidity        AHT21  (°C, %)
 *     aqi                          ENS160 (1–5, escala UBA)
 *     tvoc, eco2                   ENS160 (ppb, ppm)
 *     battery_volt, battery_pct    bateria
 *     fw, last_seen, timestamp     versão do firmware, ISO 8601, serverTimestamp
 *     device_config                app → protótipo (aplicado pela placa no próximo envio)
 *       theme, language, energy_saver, display_enabled, interval, updated_at
 *     device_prefs                 protótipo → app (o que está valendo na placa)
 *       theme, language, energy_saver, display_enabled, reported_at
 *     device_network               protótipo → app: mode (wifi|hybrid|ap), ssid, ip,
 *                                  internet, ap_active, rssi, reported_at
 *     location {lat,lng,accuracy,source,updated_at}  posição exata (placa ou app)
 *     latitude, longitude          cópia de location (o mapa antigo usa esses campos)
 *     public                       true = aparece no mapa público (todos veem)
 *   public_devices/{code}          cópia SÓ com dados públicos (sem dono/uids/config):
 *     name, lat, lng, temperature, humidity, aqi, tvoc, eco2, last_seen
 *     device_command               app → protótipo, executado UMA vez:
 *       id, type ("wifi_disconnect"), created_at, done_at (quando a placa confirma)
 *   devices/{code}/readings/{id}   histórico (mesmos campos de leitura + timestamp)
 *
 * Endpoints HTTPS:
 *   POST /ingest      protótipo → API. Header X-Device-Key. Responde com device_config.
 *   GET  /readDevice  ?device_id=pico-001&limit=50   leitura pública
 *        (nome novo: a "deviceData" 1ª geração antiga continua no projeto)
 *   POST /deviceConfig usuário logado (Authorization: Bearer <ID token do Firebase>)
 *                      body {device_id, theme?, language?, energy_saver?, display_enabled?,
 *                            eco_brightness?, eco_refresh_s?, eco_sleep_s?, eco_sensor_s?,
 *                            eco_ap_only?, eco_simple?, interval?}
 *   POST /deviceCommand usuário logado. body {device_id, type: "wifi_disconnect"}
 *   GET  /publicDevices  ?lat=&lng=&radius_km=25   mapa público (só leitura, sem login)
 */
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { validateReading, validateConfig, validatePrefs, validateNetwork, validateCommand, validateLocation } = require("./validate");

admin.initializeApp({
  databaseURL: "https://projectairguard-default-rtdb.firebaseio.com",
});
const db = admin.firestore();
const rtdb = admin.database();   // último estado em tempo real (Realtime Database)
const DEVICE_KEY = defineSecret("DEVICE_KEY");

const OPTS = { region: "us-central1", cors: true, maxInstances: 5, memory: "256MiB" };
const READING_FIELDS = ["temperature", "humidity", "aqi", "tvoc", "eco2", "battery_volt", "battery_pct", "fw"];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RECENT_MAX = 30;

/** Comando sem a senha de Wi-Fi (nunca devolvido ao usuário). */
function safeCommand(c) {
  if (!c) return null;
  const { password: _p, ...rest } = c;
  return rest;
}   // pontos guardados para as miniaturas do mapa

function clientIp(req) {
  const forwarded = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  const raw = forwarded || req.ip || req.socket?.remoteAddress || "";
  return raw.replace(/^::ffff:/, "").replace(/^\[|\]$/g, "");
}

/**
 * Localização aproximada pela internet (IP público). Não substitui GPS/app:
 * só é usada quando o dispositivo ainda não tem location. O serviço não exige
 * chave; falhas/limites não impedem o ingest nem a gravação dos sensores.
 */
async function approximateLocation(req) {
  const ip = clientIp(req);
  if (!ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$)/.test(ip)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, { signal: ctrl.signal });
    if (!r.ok) return null;
    const x = await r.json();
    if (!x.success || !Number.isFinite(x.latitude) || !Number.isFinite(x.longitude)) return null;
    return {
      lat: Math.round(x.latitude * 1e6) / 1e6,
      lng: Math.round(x.longitude * 1e6) / 1e6,
      accuracy: 25000,
      source: "ip",
      label: [x.city, x.region, x.country].filter(Boolean).join(", ").slice(0, 80),
    };
  } catch (e) {
    logger.warn("geoip indisponível", { message: e.message });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sameKey(a, b) {
  const crypto = require("node:crypto");
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

exports.ingest = onRequest({ ...OPTS, secrets: [DEVICE_KEY] }, async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "use POST" });
  if (!sameKey(req.get("X-Device-Key"), DEVICE_KEY.value())) {
    return res.status(401).json({ error: "invalid device key" });
  }
  const { ok, error, reading, deviceId } = validateReading(req.body);
  if (!ok) return res.status(400).json({ error });

  const ref = db.collection("devices").doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists) {
    // O doc é criado ao cadastrar o dispositivo no app (código = device_id).
    return res.status(404).json({ error: "device not registered: " + deviceId });
  }
  const now = new Date();
  const ts = FieldValue.serverTimestamp();
  const latest = { last_seen: now.toISOString(), timestamp: ts };
  for (const k of READING_FIELDS) latest[k] = reading[k];
  // Últimos pontos para as miniaturas de gráfico no mapa (sem nova leitura do banco).
  const prevRecent = Array.isArray(snap.get("recent")) ? snap.get("recent") : [];
  latest.recent = [...prevRecent, {
    t: reading.temperature, h: reading.humidity, a: reading.aqi,
    v: reading.tvoc, c: reading.eco2, at: now.toISOString(),
  }].slice(-RECENT_MAX);

  // Preferências que a placa informa (protótipo → app). Só registra; quem manda
  // na placa é device_config (app → protótipo), devolvido na resposta.
  const prefs = validatePrefs(req.body.prefs);
  if (prefs) latest.device_prefs = { ...prefs, reported_at: now.toISOString() };
  const net = validateNetwork(req.body.network);
  if (net) latest.device_network = { ...net, reported_at: now.toISOString() };
  // Lista de redes varridas pela placa (a pedido do app): guarda para o app ler.
  if (Array.isArray(req.body.wifi_list)) {
    latest.wifi_list = req.body.wifi_list
      .filter((n) => n && typeof n.ssid === "string")
      .slice(0, 12)
      .map((n) => ({ ssid: n.ssid.slice(0, 32), rssi: Number.isFinite(n.rssi) ? n.rssi : null, secure: !!n.secure }));
    latest.wifi_list_at = now.toISOString();
  }
  // O estado realtime é independente da escrita pesada do histórico e da
  // localização por IP. Grave-o primeiro para o PWA receber a leitura logo.
  let realtimeOk = true;
  try {
    await rtdb.ref(`devices/${deviceId}/live`).set({
      t: reading.temperature,
      h: reading.humidity,
      aqi: reading.aqi,
      tvoc: reading.tvoc,
      eco2: reading.eco2,
      bat: reading.battery_pct,
      mode: net ? net.mode : null,
      ip: net ? net.ip || null : null,
      ssid: net ? net.ssid || null : null,
      at: now.toISOString(),
    });
  } catch (e) {
    realtimeOk = false;
    logger.error("ingest: realtime database", { deviceId, message: e.message });
  }

  // Localização e visibilidade informadas pela placa (definidas no painel local).
  // Se o app mudou depois (device_config.updated_at mais novo), vale o app.
  const cfgSaved = snap.get("device_config") || {};
  const explicit = cfgSaved.location && cfgSaved.location.source === "gps";
  const requestedLoc = validateLocation(req.body.location);
  const savedLoc = snap.get("location");
  // Não consulta o serviço de IP em toda leitura. Depois da primeira posição,
  // a localização salva é reutilizada até o usuário informar outra.
  let loc = explicit ? null : (requestedLoc || savedLoc);
  if (!loc && !explicit) loc = await approximateLocation(req);
  if (loc && (requestedLoc || !savedLoc)) {
    Object.assign(latest, {
      location: { ...loc, updated_at: now.toISOString() },
      latitude: loc.lat,
      longitude: loc.lng,
    });
  }
  // Publica por padrão; se o dono tirou do mapa pelo app, isso fica registrado.
  latest.public = cfgSaved.public === undefined ? true : cfgSaved.public === true;

  // Comando pendente: a placa informa em cmd_seen o último id executado.
  let command = snap.get("device_command") || null;
  if (command && !command.done_at && req.body.cmd_seen === command.id) {
    const { password: _drop, ...rest } = command;
    command = { ...rest, done_at: now.toISOString() };
    latest.device_command = command;
  }

  try {
    const batch = db.batch();
    batch.set(ref, latest, { merge: true });
    // cópia do mapa: só quando algo visível mudou ou a cada 60 s (economiza escrita)
    const pubNovo = { ...snap.data(), ...latest, last_seen: now.toISOString() };
    if (publicChanged(snap.data() || {}, pubNovo) || req.body.hist === true) {
      publicCopy(batch, deviceId, pubNovo);
    }
    // histórico: só se o envio for de histórico (a placa manda 'hist': true a cada 60 s)
    if (req.body.hist === true) {
      batch.set(ref.collection("readings").doc(), { ...reading, timestamp: ts, created_at: now.toISOString() });
    }
    await batch.commit();
  } catch (e) {
    logger.error("ingest: falha ao gravar", { deviceId, message: e.message });
    return res.status(500).json({ error: "storage error", realtime: realtimeOk });
  }

  const config = snap.get("device_config") || null;
  const pending = command && !command.done_at
    ? { id: command.id, type: command.type, ssid: command.ssid, password: command.password }
    : null;
  return res.status(200).json({ status: "ok", device_id: deviceId, received_at: now.toISOString(),
    realtime: realtimeOk, config, command: pending });
});

exports.readDevice = onRequest(OPTS, async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "use GET" });
  const deviceId = String(req.query.device_id || "");
  if (!ID_RE.test(deviceId)) return res.status(400).json({ error: "device_id inválido" });
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

  const ref = db.collection("devices").doc(deviceId);
  const [doc, hist] = await Promise.all([
    ref.get(),
    ref.collection("readings").orderBy("timestamp", "desc").limit(limit).get(),
  ]);
  if (!doc.exists) return res.status(404).json({ error: "device not found" });
  const d = doc.data();
  const latest = { last_seen: d.last_seen || null };
  for (const k of READING_FIELDS) latest[k] = d[k] ?? null;
  const readings = hist.docs.map((r) => {
    const x = r.data();
    const out = { created_at: x.created_at || null };
    for (const k of READING_FIELDS) out[k] = x[k] ?? null;
    return out;
  });
  return res.status(200).json({
    device_id: deviceId,
    latest,
    config: d.device_config || null,
    device_prefs: d.device_prefs || null,
    network: d.device_network || null,
    command: safeCommand(d.device_command),
    readings,
    count: readings.length,
  });
});

/**
 * Mantém public_devices/{code} (o que o mapa público lê). Só entra o que é
 * público: nome, posição e leituras. Sem uids, e-mails, config ou rede.
 * Se o dispositivo não for público ou não tiver posição, a cópia é apagada.
 */
function publicCopy(batch, deviceId, d) {
  const ref = db.collection("public_devices").doc(deviceId);
  const loc = d.location || (Number.isFinite(d.latitude) && Number.isFinite(d.longitude) && !(d.latitude === 0 && d.longitude === 0)
    ? { lat: d.latitude, lng: d.longitude } : null);
  if (!d.public || !loc) { batch.delete(ref); return; }
  const out = { name: String(d.name || "EcoBreath").slice(0, 40), lat: loc.lat, lng: loc.lng,
    accuracy: loc.accuracy ?? null, location_source: loc.source || null, location_label: loc.label || null,
    last_seen: d.last_seen || null };
  for (const k of ["temperature", "humidity", "aqi", "tvoc", "eco2"]) out[k] = d[k] ?? null;
  out.recent = Array.isArray(d.recent) ? d.recent.slice(-RECENT_MAX) : [];
  out.space = d.space === "indoor" ? "indoor" : "outdoor";   // raio no mapa: 10 m ou 50 m
  batch.set(ref, out);
}

/** Mudou algum campo que aparece no mapa (valores, posição, visibilidade)? */
function publicChanged(a, b) {
  const keys = ["temperature", "humidity", "aqi", "tvoc", "eco2", "public", "space", "location", "latitude", "longitude"];
  return keys.some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
}

/** Distância em km entre dois pontos (haversine). */
function km(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

exports.publicDevices = onRequest(OPTS, async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "use GET" });
  res.set("Cache-Control", "public, max-age=30");
  const center = { lat: Number(req.query.lat), lng: Number(req.query.lng) };
  const radius = Math.min(500, Math.max(1, Number(req.query.radius_km) || 25));
  const hasCenter = Number.isFinite(center.lat) && Number.isFinite(center.lng);
  const snap = await db.collection("public_devices").limit(500).get();
  const online = (iso) => iso && Date.now() - new Date(iso).getTime() < 10 * 60 * 1000;
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (hasCenter) {
    list = list.map((d) => ({ ...d, distance_km: Math.round(km(center, d) * 10) / 10 }))
      .filter((d) => d.distance_km <= radius).sort((a, b) => a.distance_km - b.distance_km);
  }
  list = list.map((d) => ({ ...d, online: !!online(d.last_seen) }));
  return res.status(200).json({ count: list.length, devices: list });
});

/** Verifica o ID token e se o usuário é dono do dispositivo. */
async function ownedDevice(req, res) {
  const m = /^Bearer (.+)$/.exec(req.get("Authorization") || "");
  if (!m) { res.status(401).json({ error: "login necessário" }); return null; }
  let uid;
  try {
    uid = (await admin.auth().verifyIdToken(m[1])).uid;
  } catch (e) {
    logger.warn("token recusado", { code: e.code, message: e.message });
    res.status(401).json({ error: "token inválido" });
    return null;
  }
  const deviceId = String((req.body || {}).device_id || "");
  if (!ID_RE.test(deviceId)) { res.status(400).json({ error: "device_id inválido" }); return null; }
  const ref = db.collection("devices").doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists) { res.status(404).json({ error: "device not found" }); return null; }
  if (!(snap.get("uids") || []).includes(uid)) {
    res.status(403).json({ error: "dispositivo não pertence a este usuário" });
    return null;
  }
  return { ref, snap, deviceId };
}

exports.deviceCommand = onRequest(OPTS, async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "use POST" });
  const own = await ownedDevice(req, res);
  if (!own) return undefined;
  const v = validateCommand(req.body);
  if (!v.ok) return res.status(400).json({ error: v.error });
  const now = new Date().toISOString();
  const command = { id: `c${Date.now().toString(36)}`, type: v.type, created_at: now, done_at: null };
  // A senha de wifi_connect só fica no documento até a placa confirmar (cmd_seen).
  if (v.type === "wifi_connect") { command.ssid = v.ssid; command.password = v.password; }
  await own.ref.set({ device_command: command }, { merge: true });
  return res.status(200).json({
    status: "ok", device_id: own.deviceId, command: safeCommand(command),
    message: "O protótipo executa no próximo envio para a nuvem.",
  });
});

exports.deviceConfig = onRequest(OPTS, async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "use POST" });
  const own = await ownedDevice(req, res);
  if (!own) return undefined;
  const { ok, error, config } = validateConfig(req.body);
  if (!ok) return res.status(400).json({ error });
  const now = new Date().toISOString();
  const merged = { ...(own.snap.get("device_config") || {}), ...config, updated_at: now };
  const patch = { device_config: merged };
  if (config.location) {
    patch.location = { ...config.location, updated_at: now };
    patch.latitude = config.location.lat;
    patch.longitude = config.location.lng;
  }
  patch.public = merged.public === undefined ? true : merged.public === true;
  patch.space = merged.space === "indoor" ? "indoor" : "outdoor";
  const batch = db.batch();
  batch.set(own.ref, patch, { merge: true });
  publicCopy(batch, own.deviceId, { ...own.snap.data(), ...patch });
  await batch.commit();
  return res.status(200).json({ status: "ok", device_id: own.deviceId, config: merged });
});
