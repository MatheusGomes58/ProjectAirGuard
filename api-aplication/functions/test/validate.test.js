const test = require("node:test");
const assert = require("node:assert");
const { validateReading } = require("../validate");

const good = { device_id: "pico-001", temperature: 24.63, humidity: 52.3, aqi: 4, tvoc: 900, eco2: 1500, battery_volt: 3.85, battery_pct: 70, fw: "2.1.0" };

test("leitura completa do protótipo é aceita", () => {
  const r = validateReading(good);
  assert.equal(r.ok, true);
  assert.equal(r.deviceId, "pico-001");
  assert.equal(r.reading.temperature, 24.63);
  assert.equal(r.reading.aqi, 4);
});

test("ENS160 ainda aquecendo (aqi null) é aceito", () => {
  const r = validateReading({ ...good, aqi: null, tvoc: null, eco2: null });
  assert.equal(r.ok, true);
  assert.equal(r.reading.aqi, null);
});

test("valores fora da faixa são recusados", () => {
  assert.equal(validateReading({ ...good, aqi: 9 }).ok, false);
  assert.equal(validateReading({ ...good, humidity: 140 }).ok, false);
  assert.equal(validateReading({ ...good, temperature: "25" }).ok, false);
});

test("device_id inválido é recusado", () => {
  assert.equal(validateReading({ ...good, device_id: "../x" }).ok, false);
  assert.equal(validateReading({ ...good, device_id: "" }).ok, false);
});

test("corpo vazio ou leitura vazia é recusado", () => {
  assert.equal(validateReading(null).ok, false);
  assert.equal(validateReading({ device_id: "pico-001" }).ok, false);
});

const { validateConfig, validatePrefs } = require("../validate");

test("config do app: aceita campos válidos", () => {
  const r = validateConfig({ device_id: "pico-001", theme: "light", energy_saver: true, interval: 60 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.config, { theme: "light", energy_saver: true, interval: 60 });
});

test("config do app: recusa valores inválidos e corpo vazio", () => {
  assert.equal(validateConfig({ theme: "azul" }).ok, false);
  assert.equal(validateConfig({ energy_saver: "sim" }).ok, false);
  assert.equal(validateConfig({ interval: 5 }).ok, false);
  assert.equal(validateConfig({ device_id: "pico-001" }).ok, false);
});

test("prefs da placa: filtra campos desconhecidos", () => {
  assert.deepEqual(validatePrefs({ theme: "dark", language: "xx", energy_saver: false, foo: 1 }),
    { theme: "dark", energy_saver: false });
  assert.equal(validatePrefs("x"), null);
  assert.equal(validatePrefs({}), null);
});

const { validateNetwork, validateCommand } = require("../validate");

test("rede da placa: aceita campos válidos e corta o resto", () => {
  assert.deepEqual(
    validateNetwork({ mode: "wifi", ssid: "Casa", ip: "192.168.0.42", internet: true, ap_active: false, rssi: -58, x: 1 }),
    { mode: "wifi", ssid: "Casa", ip: "192.168.0.42", internet: true, ap_active: false, rssi: -58 });
  assert.equal(validateNetwork({ mode: "lan" }), null);
  assert.equal(validateNetwork({ mode: "ap", ip: "<script>" }).ip, undefined);
});

test("comando: só wifi_disconnect", () => {
  assert.equal(validateCommand({ type: "wifi_disconnect" }).ok, true);
  assert.equal(validateCommand({ type: "reboot" }).ok, false);
});

const { validateLocation } = require("../validate");

test("localização: aceita válida, arredonda e recusa 0,0/fora da faixa", () => {
  assert.deepEqual(validateLocation({ lat: -23.5505199, lng: -46.6333084, accuracy: 8.4, source: "painel" }),
    { lat: -23.55052, lng: -46.633308, accuracy: 8, source: "painel" });
  assert.equal(validateLocation({ lat: 0, lng: 0 }), null);
  assert.equal(validateLocation({ lat: 91, lng: 0 }), null);
  assert.equal(validateLocation({ lat: "x", lng: 1 }), null);
});

test("config: economia inclui ciclo do sensor e modos de rede/interface", () => {
  const r = validateConfig({ eco_sensor_s: 10, eco_ap_only: true, eco_simple: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.config, { eco_sensor_s: 10, eco_ap_only: true, eco_simple: false });
  assert.equal(validateConfig({ eco_sensor_s: 3 }).ok, false);
  assert.equal(validateConfig({ eco_ap_only: "sim" }).ok, false);
});

test("config: public e location", () => {
  assert.equal(validateConfig({ public: true }).config.public, true);
  assert.equal(validateConfig({ public: "sim" }).ok, false);
  assert.equal(validateConfig({ location: { lat: -22.9, lng: -43.1 } }).config.location.lat, -22.9);
  assert.equal(validateConfig({ location: { lat: 0, lng: 0 } }).ok, false);
});
