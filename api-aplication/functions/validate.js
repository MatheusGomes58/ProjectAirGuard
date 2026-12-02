// Validação dos corpos recebidos pela API. Sem dependências.
const LIMITS = {
  temperature: [-40, 85],
  humidity: [0, 100],
  aqi: [1, 5],
  tvoc: [0, 65000],
  eco2: [400, 65000],
  battery_volt: [0, 6],
  battery_pct: [0, 100],
};
const INTEGER = new Set(["aqi", "tvoc", "eco2", "battery_pct"]);
const THEMES = ["dark", "light"];
const LANGS = ["pt", "en", "es"];

/** POST /ingest — leitura enviada pelo protótipo. */
function validateReading(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "JSON inválido" };
  }
  const deviceId = body.device_id;
  if (typeof deviceId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) {
    return { ok: false, error: "device_id inválido" };
  }
  const reading = {};
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = body[k];
    if (v === undefined || v === null) { reading[k] = null; continue; }
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
      return { ok: false, error: `${k} fora da faixa (${min}–${max})` };
    }
    reading[k] = INTEGER.has(k) ? Math.round(v) : Math.round(v * 100) / 100;
  }
  if (reading.temperature === null && reading.aqi === null) {
    return { ok: false, error: "leitura vazia" };
  }
  reading.fw = typeof body.fw === "string" ? body.fw.slice(0, 16) : null;
  return { ok: true, reading, deviceId };
}

/** Preferências informadas pela placa (opcional). Retorna objeto limpo ou null. */
function validatePrefs(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out = {};
  if (THEMES.includes(p.theme)) out.theme = p.theme;
  if (LANGS.includes(p.language)) out.language = p.language;
  if (typeof p.energy_saver === "boolean") out.energy_saver = p.energy_saver;
  if (typeof p.display_enabled === "boolean") out.display_enabled = p.display_enabled;
  for (const k of ["eco_brightness", "eco_refresh_s", "eco_sleep_s", "eco_sensor_s"]) {
    if (Number.isInteger(p[k])) out[k] = p[k];
  }
  for (const k of ["eco_ap_only", "eco_simple"]) {
    if (typeof p[k] === "boolean") out[k] = p[k];
  }
  return Object.keys(out).length ? out : null;
}

/** POST /deviceConfig — o que o app manda para a placa. Ao menos 1 campo. */
function validateConfig(body) {
  if (!body || typeof body !== "object") return { ok: false, error: "JSON inválido" };
  const c = {};
  if (body.theme !== undefined) {
    if (!THEMES.includes(body.theme)) return { ok: false, error: "theme: dark ou light" };
    c.theme = body.theme;
  }
  if (body.language !== undefined) {
    if (!LANGS.includes(body.language)) return { ok: false, error: "language: pt, en ou es" };
    c.language = body.language;
  }
  for (const k of ["energy_saver", "display_enabled"]) {
    if (body[k] !== undefined) {
      if (typeof body[k] !== "boolean") return { ok: false, error: `${k}: true ou false` };
      c[k] = body[k];
    }
  }
  // Economia de energia: brilho, atualização e tempo para apagar (valores fixos).
  if (body.eco_brightness !== undefined) {
    if (![10, 30, 60].includes(body.eco_brightness)) return { ok: false, error: "eco_brightness: 10, 30 ou 60" };
    c.eco_brightness = body.eco_brightness;
  }
  if (body.eco_refresh_s !== undefined) {
    if (![5, 15, 30].includes(body.eco_refresh_s)) return { ok: false, error: "eco_refresh_s: 5, 15 ou 30" };
    c.eco_refresh_s = body.eco_refresh_s;
  }
  if (body.eco_sleep_s !== undefined) {
    if (![15, 30, 60].includes(body.eco_sleep_s)) return { ok: false, error: "eco_sleep_s: 15, 30 ou 60" };
    c.eco_sleep_s = body.eco_sleep_s;
  }
  if (body.eco_sensor_s !== undefined) {
    if (![2, 10, 30].includes(body.eco_sensor_s)) return { ok: false, error: "eco_sensor_s: 2, 10 ou 30" };
    c.eco_sensor_s = body.eco_sensor_s;
  }
  for (const k of ["eco_ap_only", "eco_simple"]) {
    if (body[k] !== undefined) {
      if (typeof body[k] !== "boolean") return { ok: false, error: `${k}: true ou false` };
      c[k] = body[k];
    }
  }
  // Ambiente: "indoor" (espaço fechado, raio de 10 m no mapa) ou "outdoor" (aberto, 50 m).
  if (body.space !== undefined) {
    if (!["indoor", "outdoor"].includes(body.space)) return { ok: false, error: "space: indoor ou outdoor" };
    c.space = body.space;
  }
  if (body.public !== undefined) {
    if (typeof body.public !== "boolean") return { ok: false, error: "public: true ou false" };
    c.public = body.public;
  }
  if (body.location !== undefined) {
    const loc = validateLocation(body.location);
    if (!loc) return { ok: false, error: "location: {lat, lng} válidos" };
    c.location = loc;
  }
  if (body.interval !== undefined) {
    if (!Number.isInteger(body.interval) || body.interval < 10 || body.interval > 600) {
      return { ok: false, error: "interval: inteiro de 10 a 600 s" };
    }
    c.interval = body.interval;
  }
  if (!Object.keys(c).length) return { ok: false, error: "nada para alterar" };
  return { ok: true, config: c };
}

/** Estado da rede informado pela placa (opcional). */
function validateNetwork(n) {
  if (!n || typeof n !== "object" || Array.isArray(n)) return null;
  const out = {};
  if (["wifi", "hybrid", "ap", "offline"].includes(n.mode)) out.mode = n.mode;
  if (typeof n.ssid === "string") out.ssid = n.ssid.slice(0, 32);
  if (typeof n.ip === "string" && /^[0-9.]{0,15}$/.test(n.ip)) out.ip = n.ip;
  if (typeof n.internet === "boolean") out.internet = n.internet;
  if (typeof n.ap_active === "boolean") out.ap_active = n.ap_active;
  if (Number.isInteger(n.rssi) && n.rssi >= -120 && n.rssi <= 0) out.rssi = n.rssi;
  return out.mode ? out : null;
}

/** Localização exata: {lat, lng, accuracy?, source?}. Recusa 0,0 (GPS sem sinal). */
function validateLocation(l) {
  if (!l || typeof l !== "object" || Array.isArray(l)) return null;
  const lat = Number(l.lat), lng = Number(l.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) return null;
  const out = { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
  if (Number.isFinite(l.accuracy) && l.accuracy >= 0 && l.accuracy < 100000) out.accuracy = Math.round(l.accuracy);
  out.source = ["painel", "app", "gps", "ip"].includes(l.source) ? l.source : "app";
  return out;
}

const COMMANDS = ["wifi_disconnect", "wifi_connect", "wifi_scan", "alert"];

/** POST /deviceCommand — comando único para a placa. wifi_connect leva ssid e password. */
function validateCommand(body) {
  if (!body || typeof body !== "object") return { ok: false, error: "JSON inválido" };
  if (!COMMANDS.includes(body.type)) return { ok: false, error: `type: ${COMMANDS.join(", ")}` };
  if (body.type === "wifi_connect") {
    if (typeof body.ssid !== "string" || body.ssid.length < 1 || body.ssid.length > 32) {
      return { ok: false, error: "ssid: 1 a 32 caracteres" };
    }
    if (typeof body.password !== "string" || body.password.length > 63) {
      return { ok: false, error: "password: até 63 caracteres" };
    }
    return { ok: true, type: body.type, ssid: body.ssid, password: body.password };
  }
  return { ok: true, type: body.type };
}

module.exports = { validateReading, validatePrefs, validateConfig, validateNetwork, validateCommand, validateLocation, LIMITS };
