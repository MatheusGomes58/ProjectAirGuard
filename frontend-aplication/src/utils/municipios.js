// Municípios com o contorno real (IBGE, malhas geográficas em GeoJSON, sem chave).
// Cada município recebe um ponto interno para medir a qualidade do ar, e a área
// desenhada no mapa é a própria forma do município.
import { fetchAirGrid, iqarClasse } from './airGrid.js';

const UF_BY_STATE = { SP: 35 };        // estados carregados: por enquanto São Paulo
const cacheMalha = new Map();
const cacheIqar = new Map();           // id do município -> { at, air }
const TTL_MS = 60 * 60 * 1000;         // 1 h: a cota da API é por hora
const LOTE = 200;                       // pontos por chamada: a API aceita vários pontos num pedido

/** Carrega (uma vez) as malhas e nomes dos municípios de um estado. */
export async function loadStateMunicipios(uf = 'SP') {
  if (cacheMalha.has(uf)) return cacheMalha.get(uf);
  const code = UF_BY_STATE[uf];
  const p = (async () => {
    const [geo, nomes] = await Promise.all([
      fetch(`https://servicodados.ibge.gov.br/api/v4/malhas/estados/${code}?formato=application/vnd.geo%2Bjson&qualidade=minima&intrarregiao=municipio`).then((r) => r.json()),
      fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${code}/municipios`).then((r) => r.json()),
    ]);
    const nome = new Map(nomes.map((m) => [String(m.id), m.nome]));
    return geo.features.map((f) => {
      const id = String(f.properties.codarea);
      const rings = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      return { id, nome: nome.get(id) || id, rings };
    });
  })();
  cacheMalha.set(uf, p);
  return p;
}

/** Ponto dentro do município (ray casting no anel externo, pelo centro da caixa). */
export function interiorPoint(rings) {
  const outer = rings[0][0];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  if (inside(cx, cy, outer)) return [cy, cx];
  // fallback: varre a caixa até achar um ponto interno
  for (let i = 1; i <= 8; i++) {
    for (let j = 1; j <= 8; j++) {
      const x = minX + ((maxX - minX) * i) / 9, y = minY + ((maxY - minY) * j) / 9;
      if (inside(x, y, outer)) return [y, x];
    }
  }
  return [cy, cx];
}

function inside(x, y, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * IQAr dos municípios pedidos. Só busca os que não estão no cache (ou estão
 * vencidos). Lotes pequenos com pausa, para não estourar a cota da API.
 * Retorna os municípios com o campo `air` (quando já houver dado).
 */
export async function iqarForMunicipios(munis) {
  const agora = Date.now();
  const pending = munis.filter((m) => {
    const hit = cacheIqar.get(m.id);
    return !hit || agora - hit.at > TTL_MS;
  });
  for (let i = 0; i < pending.length; i += LOTE) {
    const batch = pending.slice(i, i + LOTE);
    const pts = batch.map((m) => {
      const [lat, lng] = interiorPoint(m.rings);
      return { lat: +lat.toFixed(4), lng: +lng.toFixed(4), half: 0 };
    });
    try {
      const rows = await fetchAirGrid(pts);
      batch.forEach((m, k) => cacheIqar.set(m.id, { at: Date.now(), air: rows[k] }));
    } catch (e) {
      // cota esgotada ou falha: mantém o que já tem e para este ciclo
      break;
    }
  }
  return munis.map((m) => {
    const hit = cacheIqar.get(m.id);
    return { ...m, air: hit ? hit.air : null };
  });
}

export { iqarClasse };
