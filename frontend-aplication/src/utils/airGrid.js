// Grade de qualidade do ar da região visível, com dados da API pública Open-Meteo
// (gratuita, sem chave). A grade é desenhada no mapa separada dos protótipos.
// AQI europeu é exibido apenas como referência. O índice brasileiro do mapa
// é calculado separadamente a partir das concentrações dos poluentes.

export const EU_SCALE = [
  { max: 20, label: { pt: 'Boa', en: 'Good', es: 'Buena' }, color: '#00C853' },
  { max: 40, label: { pt: 'Razoável', en: 'Fair', es: 'Razonable' }, color: '#8BC34A' },
  { max: 60, label: { pt: 'Moderada', en: 'Moderate', es: 'Moderada' }, color: '#FFEB3B' },
  { max: 80, label: { pt: 'Ruim', en: 'Poor', es: 'Mala' }, color: '#FF9800' },
  { max: 100, label: { pt: 'Muito ruim', en: 'Very poor', es: 'Muy mala' }, color: '#F44336' },
  { max: Infinity, label: { pt: 'Extremamente ruim', en: 'Extremely poor', es: 'Extremadamente mala' }, color: '#7B1FA2' },
];

const cache = new Map();
const aqiGridCache = new Map();
const aqiCellCache = new Map();
const aqiRequests = new Map();
let aqiLastRequestAt = 0;
let aqiRetryAfter = 0;
const AIR_QUALITY_API = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const TTL_MS = 10 * 60 * 1000;
const AQI_GRID_TTL_MS = 5 * 60 * 1000;
const AQI_CELL_TTL_MS = 10 * 60 * 1000;
const AQI_GLOBAL_TTL_MS = 20 * 60 * 1000;
const AQI_MIN_REQUEST_GAP_MS = 12000;
const MAX_CELLS = 36;

/** Pontos de uma malha de `n` x `n` dentro do retângulo [s, w, n, e]. */
export function gridPoints(bounds, n = 6) {
  const [s, w, nn, e] = bounds;
  const stepLat = (nn - s) / n;
  const stepLng = (e - w) / n;
  const pts = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      pts.push({
        lat: +(s + stepLat * (i + 0.5)).toFixed(3),
        lng: +(w + stepLng * (j + 0.5)).toFixed(3),
        south: s + stepLat * i,
        north: s + stepLat * (i + 1),
        west: w + stepLng * j,
        east: w + stepLng * (j + 1),
      });
    }
  }
  return pts.slice(0, MAX_CELLS);
}

function cellKey(point) {
  return `${Number(point.lat).toFixed(3)},${Number(point.lng).toFixed(3)}`;
}

function placeholderCell(point) {
  return {
    ...point,
    euAqi: null,
    brAqi: 40,
    brasil: { iqar: 40, classe: iqarClasse(40), poluente: null, subindices: {} },
    pm25: null,
    pm10: null,
    ozone: null,
    co: null,
    no2: null,
    so2: null,
    provisional: true,
  };
}

export function getAqiGridSnapshot(points, previous = []) {
  const oldByKey = new Map(previous.map((cell) => [cellKey(cell), cell]));
  return points.map((point) => {
    const cached = aqiCellCache.get(cellKey(point));
    if (cached) return { ...point, ...cached.data, provisional: Date.now() - cached.at > AQI_CELL_TTL_MS };
    const old = oldByKey.get(cellKey(point));
    return old ? { ...old, ...point, provisional: true } : placeholderCell(point);
  });
}

// Calcula o IQAr brasileiro a partir das concentrações retornadas pela API.
// Não converte o número agregado do AQI europeu, pois são índices diferentes.
// Média dos últimos valores válidos (ignora nulos).
function mean(arr) {
  const v = arr.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
function lastValid(arr) {
  for (let i = arr.length - 1; i >= 0; i--) if (Number.isFinite(arr[i])) return arr[i];
  return null;
}

export async function fetchAqiGrid(points, { global = false } = {}) {
  const key = `${global ? 'global' : 'local'}|${points.map((p) => cellKey(p)).join('|')}`;
  const hit = aqiGridCache.get(key);
  if (hit && Date.now() - hit.at < (global ? AQI_GLOBAL_TTL_MS : AQI_GRID_TTL_MS)) return hit.data;

  if (Date.now() < aqiRetryAfter) return getAqiGridSnapshot(points);
  if (aqiRequests.has(key)) return aqiRequests.get(key);

  const request = (async () => {
    const gap = AQI_MIN_REQUEST_GAP_MS - (Date.now() - aqiLastRequestAt);
    if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
    aqiLastRequestAt = Date.now();

    const lats = points.map((p) => p.lat).join(',');
    const lngs = points.map((p) => p.lng).join(',');
    const url = `${AIR_QUALITY_API}?latitude=${lats}&longitude=${lngs}&current=european_aqi,pm2_5,pm10,ozone,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide&timezone=auto`;
    const response = await fetch(url);
    if (!response.ok) {
      const error = new Error(`Air quality API HTTP ${response.status}`);
      error.status = response.status;
      if (response.status === 429) aqiRetryAfter = Date.now() + 60000;
      throw error;
    }

    const body = await response.json();
    const list = Array.isArray(body) ? body : [body];
    const data = list.map((item, i) => {
      const current = item.current || {};
      const conc = {
        pm25: current.pm2_5 ?? null,
        pm10: current.pm10 ?? null,
        ozone: current.ozone ?? null,
        co: current.carbon_monoxide ?? null,
        no2: current.nitrogen_dioxide ?? null,
        so2: current.sulphur_dioxide ?? null,
      };
      const brasil = iqar(conc);
      return {
        ...points[i],
        euAqi: current.european_aqi ?? null,
        brAqi: brasil.iqar,
        brasil,
        ...conc,
        provisional: false,
      };
    });

    aqiGridCache.set(key, { at: Date.now(), data });
    data.forEach((cell) => aqiCellCache.set(cellKey(cell), { at: Date.now(), data: cell }));
    return data;
  })();

  aqiRequests.set(key, request);
  try {
    return await request;
  } finally {
    aqiRequests.delete(key);
  }
}

export function fetchGlobalAqiGrid(points) {
  return fetchAqiGrid(points, { global: true });
}

export async function fetchAirGrid(points) {
  const key = points.map((p) => `${p.lat},${p.lng}`).join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const lats = points.map((p) => p.lat).join(',');
  const lngs = points.map((p) => p.lng).join(',');
  // Séries horárias: o IQAr usa média de 24 h (MP, SO2), 8 h (O3, CO) e 1 h (NO2).
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lngs}&hourly=pm2_5,pm10,ozone,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,european_aqi&past_days=1&forecast_days=1&timezone=auto`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.json();
  const list = Array.isArray(body) ? body : [body];
  const data = list.map((x, i) => {
    const h = x.hourly || {};
    const at = (k, from) => (h[k] ? mean(h[k].slice(-from)) : null);
    const conc = {
      pm25: at('pm2_5', 24),
      pm10: at('pm10', 24),
      so2: at('sulphur_dioxide', 24),
      ozone: at('ozone', 8),
      co: at('carbon_monoxide', 8),
      no2: h.nitrogen_dioxide ? lastValid(h.nitrogen_dioxide) : null,
    };
    const euAqi = h.european_aqi ? lastValid(h.european_aqi) : null;
    const brasil = iqar(conc);
    return { lat: points[i].lat, lng: points[i].lng, half: points[i].half, ...conc, euAqi, brasil };
  });
  cache.set(key, { at: Date.now(), data });
  return data;
}


// ─────────────────────────────────────────────────────────────────────────────
// IQAr brasileiro (CONAMA 506/2024, tabela do MMA)
// Cada poluente: faixas [C_ini, C_fin, I_ini, I_fin] na unidade da tabela.
// Nota = maior índice entre os poluentes (pior poluente).
// ─────────────────────────────────────────────────────────────────────────────
const UG_PER_PPM_CO = 1145;   // CO: 1 ppm ≈ 1145 µg/m³ a 25 °C e 1 atm

// Faixas da tabela: [C_ini, C_fin, I_ini, I_fin]. A última faixa de cada
// poluente tem C_fin = Infinity (classe N5, acima do limite).
export const IQAR_TABLE = {
  pm25: [[0, 15, 0, 40], [16, 50, 41, 80], [51, 75, 81, 120], [76, 125, 121, 200], [126, Infinity, 201, 400]],
  pm10: [[0, 45, 0, 40], [46, 100, 41, 80], [101, 150, 81, 120], [151, 250, 121, 200], [251, Infinity, 201, 400]],
  o3:   [[0, 100, 0, 40], [101, 130, 41, 80], [131, 160, 81, 120], [161, 200, 121, 200], [201, Infinity, 201, 400]],
  co:   [[0, 9, 0, 40], [9.1, 11, 41, 80], [11.1, 13, 81, 120], [13.1, 15, 121, 200], [15.1, Infinity, 201, 400]],
  no2:  [[0, 200, 0, 40], [201, 240, 41, 80], [241, 320, 81, 120], [321, 1130, 121, 200], [1131, Infinity, 201, 400]],
  so2:  [[0, 40, 0, 40], [41, 50, 41, 80], [51, 365, 81, 120], [366, 800, 121, 200], [801, Infinity, 201, 400]],
};

/** Índice de um poluente pela interpolação linear da faixa onde C se encaixa. */
export function iqarSub(pollutant, c) {
  if (c == null || !Number.isFinite(c) || c < 0) return null;
  const rows = IQAR_TABLE[pollutant];
  const faixa = rows.find(([cini, cfin]) => c >= cini && c <= cfin) || rows[rows.length - 1];
  const [cini, cfin, iini, ifin] = faixa;
  if (!Number.isFinite(cfin)) return iini;   // acima da última faixa: limite da classe
  return iini + ((ifin - iini) / (cfin - cini)) * (c - cini);
}

/**
 * IQAr de uma estação a partir das concentrações medidas.
 * entrada: { pm25 (µg/m³ 24 h), pm10 (µg/m³ 24 h), ozone (µg/m³ 8 h),
 *            co (µg/m³ 8 h, convertido para ppm), no2 (µg/m³ 1 h), so2 (µg/m³ 24 h) }
 * saída: { iqar (inteiro, pior poluente), classe, poluente, subindices }
 */
export function iqar(c) {
  const co_ppm = c.co != null ? c.co / UG_PER_PPM_CO : null;
  const sub = {
    pm25: iqarSub('pm25', c.pm25),
    pm10: iqarSub('pm10', c.pm10),
    o3: iqarSub('o3', c.ozone),
    co: iqarSub('co', co_ppm),
    no2: iqarSub('no2', c.no2),
    so2: iqarSub('so2', c.so2),
  };
  const validos = Object.entries(sub).filter(([, v]) => v != null);
  if (!validos.length) return { iqar: null, classe: null, poluente: null, subindices: sub };
  const [poluente, pior] = validos.reduce((a, b) => (b[1] > a[1] ? b : a));
  const valor = Math.round(pior);
  return { iqar: valor, classe: iqarClasse(valor), poluente, subindices: sub };
}

/** Classe N1–N5 e cor (escala do IQAr). */
export function iqarClasse(v) {
  if (v == null) return null;
  if (v <= 40) return { code: 'N1', label: { pt: 'Boa', en: 'Good', es: 'Buena' }, color: '#00C853' };
  if (v <= 80) return { code: 'N2', label: { pt: 'Moderada', en: 'Moderate', es: 'Moderada' }, color: '#FFEB3B' };
  if (v <= 120) return { code: 'N3', label: { pt: 'Ruim', en: 'Poor', es: 'Mala' }, color: '#FF9800' };
  if (v <= 200) return { code: 'N4', label: { pt: 'Muito ruim', en: 'Very poor', es: 'Muy mala' }, color: '#F44336' };
  return { code: 'N5', label: { pt: 'Péssima', en: 'Severe', es: 'Pésima' }, color: '#7B1FA2' };
}


// ─────────────────────────────────────────────────────────────────────────────
// Regiões: pontos vizinhos com a mesma classe do IQAr viram uma área única.
// Valor igual numa área grande = um só desenho. Quando a classe muda, nasce
// outra região. A grade é a malha de pontos buscada na API.
// ─────────────────────────────────────────────────────────────────────────────
const CONC_KEYS = ['pm25', 'pm10', 'ozone', 'co', 'no2', 'so2'];

/**
 * Agrupa células vizinhas (na malha) com a mesma classe N1–N5.
 * cells: pontos com {lat, lng, brasil}. step: distância entre pontos vizinhos em graus.
 * Retorna regiões: { key, cells, lat, lng, classe, brasil (média) }.
 */
export function regionsFromGrid(cells) {
  const valid = cells.filter((c) => c.brasil && c.brasil.iqar != null);
  if (!valid.length) return [];
  const lats = [...new Set(valid.map((c) => c.lat))].sort((a, b) => a - b);
  const lngs = [...new Set(valid.map((c) => c.lng))].sort((a, b) => a - b);
  const idx = new Map();
  valid.forEach((c) => idx.set(`${c.lat}|${c.lng}`, c));
  const seen = new Set();
  const regions = [];
  const keyOf = (c) => `${c.lat}|${c.lng}`;
  for (const start of valid) {
    if (seen.has(keyOf(start))) continue;
    const cls = iqarClasse(start.brasil.iqar).code;
    const group = [];
    const stack = [start];
    seen.add(keyOf(start));
    while (stack.length) {
      const c = stack.pop();
      group.push(c);
      const i = lats.indexOf(c.lat), j = lngs.indexOf(c.lng);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = lats[i + di] !== undefined && lngs[j + dj] !== undefined
          ? idx.get(`${lats[i + di]}|${lngs[j + dj]}`) : null;
        if (n && !seen.has(keyOf(n)) && iqarClasse(n.brasil.iqar).code === cls) {
          seen.add(keyOf(n));
          stack.push(n);
        }
      }
    }
    regions.push(summarizeRegion(group));
  }
  return regions;
}

function summarizeRegion(group) {
  const avg = (f) => {
    const v = group.map(f).filter((x) => Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const iqarMean = Math.round(avg((c) => c.brasil.iqar));
  const subs = {};
  for (const k of Object.keys(group[0].brasil.subindices)) subs[k] = avg((c) => c.brasil.subindices[k]);
  const [poluente] = Object.entries(subs).filter(([, v]) => v != null)
    .reduce((a, b) => (b[1] > a[1] ? b : a));
  const out = {
    key: group.map(keyOf2).sort().join(';'),
    cells: group,
    n: group.length,
    lat: avg((c) => c.lat),
    lng: avg((c) => c.lng),
    bounds: [
      [Math.min(...group.map((c) => c.lat)), Math.min(...group.map((c) => c.lng))],
      [Math.max(...group.map((c) => c.lat)), Math.max(...group.map((c) => c.lng))],
    ],
    brasil: { iqar: iqarMean, classe: iqarClasse(iqarMean), poluente, subindices: subs },
  };
  for (const k of CONC_KEYS) out[k] = avg((c) => c[k]);
  return out;
}
const keyOf2 = (c) => `${c.lat}|${c.lng}`;
