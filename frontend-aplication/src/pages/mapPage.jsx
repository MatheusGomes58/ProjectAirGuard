import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Circle, Rectangle, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '../css/mapPage.css';
import { FiChevronDown, FiChevronUp, FiCrosshair, FiLayers } from 'react-icons/fi';
import { getAqiGridSnapshot, iqarClasse, fetchAqiGrid, fetchGlobalAqiGrid, gridPoints } from '../utils/airGrid.js';

// Mapa público estilo Uber: todos os protótipos públicos da região, de
// qualquer dono. Só leitura (nome, posição e leituras do sensor). Para
// configurar um protótipo, use a página dele em "Meus dispositivos".
const API_URL = 'https://us-central1-projectairguard.cloudfunctions.net';
const DEFAULT_CENTER = [-14.235, -51.9253]; // Brasil
const REFRESH_MS = 30000;
const GRID_ZOOM_GLOBAL = 4;
const GRID_ZOOM_REGIONAL = 7;
const GRID_SIZE_GLOBAL = 3;
const GRID_SIZE_REGIONAL = 3;
const GRID_SIZE_LOCAL = 4;

const AQI = {
    1: ['Excelente', '#00C853'], 2: ['Bom', '#66BB6A'], 3: ['Moderado', '#FBC02D'],
    4: ['Ruim', '#FB8C00'], 5: ['Péssimo', '#E53935'],
};
const aqiInfo = (v) => AQI[v] || ['Sem leitura', '#78909C'];

function kmBetween(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

const ago = (iso) => {
    if (!iso) return 'sem dados';
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `há ${s} s`;
    if (s < 3600) return `há ${Math.round(s / 60)} min`;
    if (s < 86400) return `há ${Math.round(s / 3600)} h`;
    return new Date(iso).toLocaleDateString();
};

// Um ícone por (aqi, online, meu, selecionado) — o Leaflet aceita HTML
const pinCache = new Map();
function pinIcon(d, selected) {
    const key = `${d.aqi}|${d.online}|${d.mine}|${selected}`;
    if (!pinCache.has(key)) {
        const [, color] = aqiInfo(d.aqi);
        const cls = ['umap-pin', d.mine ? 'mine' : '', d.online ? '' : 'off', selected ? 'sel' : ''].join(' ');
        pinCache.set(key, L.divIcon({
            className: 'umap-pin-wrap',
            html: `<div class="${cls}" style="background:${color}">${d.aqi ?? '·'}</div>`,
            iconSize: [38, 38],
            iconAnchor: [19, 19],
        }));
    }
    return pinCache.get(key);
}
const meIcon = L.divIcon({ className: 'umap-pin-wrap', html: '<div class="umap-me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });

function FlyTo({ target }) {
    const map = useMap();
    useEffect(() => {
        if (target) map.flyTo(target.pos, target.zoom || Math.max(map.getZoom(), 15), { duration: 0.8 });
    }, [target, map]);
    return null;
}

// Guarda o centro visível para buscar os protótipos da região
function TrackCenter({ onMove }) {
    useMapEvents({ moveend: (e) => { const c = e.target.getCenter(); onMove([c.lat, c.lng]); } });
    return null;
}

// Miniatura de gráfico (SVG): desenha uma linha a partir de uma série de números.
function Spark({ values, color }) {
    const pts = (values || []).filter((v) => Number.isFinite(v));
    if (pts.length < 2) return <svg className="umap-spark" viewBox="0 0 100 28" preserveAspectRatio="none" />;
    const min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1;
    const step = 100 / (pts.length - 1);
    const line = pts.map((v, i) => `${(i * step).toFixed(1)},${(26 - ((v - min) / span) * 24).toFixed(1)}`).join(' ');
    return (
        <svg className="umap-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

// Cor de cada métrica: temperatura em azul/amarelo/verde, umidade em azul, gases em cinza
const tempColor = (t) => (t == null ? '#8A9A92' : t < 20 ? '#42A5F5' : t < 26 ? '#00C853' : '#FFD600');
const humColor = (h) => (h == null ? '#8A9A92' : h < 40 ? '#81D4FA' : h < 60 ? '#42A5F5' : '#1E88E5');
const GREY = '#B0B0B0';

// Clima e poluentes da região do protótipo: Open-Meteo (gratuito, sem chave).
// Forecast: temperatura e umidade do ar. Air quality: PM2.5, PM10, ozônio e
// índice europeu (CAMS/Copernicus). Usa cache de 10 min por ponto.
const weatherCache = new Map();
async function fetchOutside(lat, lng) {
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    const hit = weatherCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
    const wx = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m&timezone=auto`;
    const aq = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lng}&current=pm2_5,pm10,ozone,european_aqi&timezone=auto`;
    const [a, b] = await Promise.all([fetch(wx).then((r) => r.json()), fetch(aq).then((r) => r.json())]);
    const data = {
        temperature: a.current?.temperature_2m ?? null,
        humidity: a.current?.relative_humidity_2m ?? null,
        pm25: b.current?.pm2_5 ?? null,
        pm10: b.current?.pm10 ?? null,
        ozone: b.current?.ozone ?? null,
        euAqi: b.current?.european_aqi ?? null,
    };
    weatherCache.set(key, { at: Date.now(), data });
    return data;
}

function useOutside(d) {
    const [out, setOut] = useState(null);
    useEffect(() => {
        let alive = true;
        setOut(null);
        if (!d || !Number.isFinite(d.lat) || !Number.isFinite(d.lng)) return undefined;
        fetchOutside(d.lat, d.lng).then((x) => alive && setOut(x)).catch(() => alive && setOut({ error: true }));
        return () => { alive = false; };
    }, [d && d.id]);
    return out;
}

// Grade da qualidade do ar calculada com a API pública. Não usa limites
// municipais do IBGE: cada célula representa diretamente os dados do ponto
// consultado na API Open-Meteo.
function gridSizeForZoom(zoom) {
    if (zoom <= GRID_ZOOM_GLOBAL) return GRID_SIZE_GLOBAL;
    if (zoom < GRID_ZOOM_REGIONAL) return GRID_SIZE_REGIONAL;
    return GRID_SIZE_LOCAL;
}

function AirGridLayer({ onPick, selected }) {
    const [cells, setCells] = useState([]);
    const [revision, setRevision] = useState(0);
    const requestId = useRef(0);
    const map = useMapEvents({
        moveend: () => setRevision((v) => v + 1),
        zoomend: () => setRevision((v) => v + 1),
    });

    useEffect(() => {
        let alive = true;
        const currentRequest = ++requestId.current;
        const zoom = map.getZoom();
        const size = gridSizeForZoom(zoom);
        const bounds = map.getBounds();
        const points = gridPoints([
            bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast(),
        ], size);

        // Pinta imediatamente com cache ou placeholders para não deixar o mapa vazio.
        setCells((previous) => getAqiGridSnapshot(points, previous));

        const timer = setTimeout(async () => {
            try {
                const rows = zoom <= GRID_ZOOM_GLOBAL
                    ? await fetchGlobalAqiGrid(points)
                    : await fetchAqiGrid(points);
                if (alive && requestId.current === currentRequest) setCells(rows);
            } catch (error) {
                // Os placeholders/cache permanecem desenhados; a próxima navegação tenta atualizar.
                if (alive && requestId.current === currentRequest) {
                    setCells((previous) => previous.length ? previous : getAqiGridSnapshot(points));
                }
            }
        }, 80);

        return () => { alive = false; clearTimeout(timer); };
    }, [map, revision]);

    return (
        <>
            {cells.map((cell) => {
                const cls = iqarClasse(cell.brAqi);
                if (!cls || cell.south == null || cell.north == null || cell.west == null || cell.east == null) return null;
                const isSelected = selected && selected.lat === cell.lat && selected.lng === cell.lng;
                return (
                    <Rectangle key={`${cell.lat}|${cell.lng}`} bounds={[[cell.south, cell.west], [cell.north, cell.east]]}
                        pathOptions={{
                            color: cls.color,
                            weight: isSelected ? 2 : 0,
                            fillColor: cls.color,
                            fillOpacity: isSelected ? 0.5 : (cell.provisional ? 0.14 : 0.24),
                        }}
                        eventHandlers={{ click: () => onPick(cell) }} />
                );
            })}
        </>
    );
}

// Cartão de uma célula da grade da API pública Open-Meteo.
function GridSheet({ c, onClose }) {
    const cls = iqarClasse(c.brAqi);
    const fmt = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? '--' : Number(v).toFixed(d));
    const coPpm = c.co == null ? null : Number(c.co) / 1145;
    return (
        <div className="umap-sheet" role="dialog" aria-label="AQI da região">
            <div className="umap-sheet-head">
                <div className="umap-aqi" style={{ background: cls ? cls.color : '#78909C' }}>
                    <span>{c.brAqi != null ? Math.round(c.brAqi) : '–'}</span>
                    <small>{c.euAqi != null ? 'IQAr BR' : 'IQAr'}</small>
                </div>
                <div className="umap-sheet-title">
                    <h3>{cls ? `${cls.code} · ${cls.label.pt}` : 'Sem leitura'}</h3>
                    <p>{c.euAqi != null ? `AQI europeu ${Number(c.euAqi).toFixed(0)} · fonte auxiliar` : 'AQI europeu indisponível'}</p>
                </div>
                <button className="umap-close" onClick={onClose} aria-label="Fechar">✕</button>
            </div>
            <div className="umap-metrics">
                <div className="umap-metric"><b>{fmt(c.pm25, 1)}</b><span>MP2,5 · µg/m³ atual</span></div>
                <div className="umap-metric"><b>{fmt(c.pm10, 1)}</b><span>MP10 · µg/m³ atual</span></div>
                <div className="umap-metric"><b>{fmt(c.ozone, 1)}</b><span>O₃ · µg/m³ atual</span></div>
                <div className="umap-metric"><b>{fmt(coPpm, 2)}</b><span>CO · ppm atual</span></div>
                <div className="umap-metric"><b>{fmt(c.no2, 1)}</b><span>NO₂ · µg/m³ atual</span></div>
                <div className="umap-metric"><b>{fmt(c.so2, 1)}</b><span>SO₂ · µg/m³ atual</span></div>
            </div>
            <p className="umap-foot">{c.lat.toFixed(2)}, {c.lng.toFixed(2)} · IQAr brasileiro calculado pelos poluentes da API Open-Meteo</p>
        </div>
    );
}

// Legenda com as faixas do IQAr brasileiro calculado pelos poluentes da API.
const API_LEGEND = [
    { color: '#00C853', text: 'N1 Boa 0–40' },
    { color: '#FFEB3B', text: 'N2 Moderada 41–80' },
    { color: '#FF9800', text: 'N3 Ruim 81–120' },
    { color: '#F44336', text: 'N4 Muito ruim 121–200' },
    { color: '#7B1FA2', text: 'N5 Péssima >200' },
];
function AqiLegend() {
    const [collapsed, setCollapsed] = useState(false);
    return (
        <div className={`umap-legend ${collapsed ? 'collapsed' : ''}`} aria-label="Legenda do IQAr">
            <button className="umap-legend-toggle" onClick={() => setCollapsed((value) => !value)}
                aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir legenda' : 'Recolher legenda'}>
                <FiLayers size={14} />
                <span>Qualidade do ar</span>
                {collapsed ? <FiChevronDown size={14} /> : <FiChevronUp size={14} />}
            </button>
            {!collapsed && (
                <div className="umap-legend-items">
                    {API_LEGEND.map((r) => (
                        <span className="umap-legend-row" key={r.color}>
                            <span className="umap-legend-dot" style={{ background: r.color }} />
                            <span className="umap-legend-lbl">{r.text}</span>
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

function Sheet({ d, onClose }) {
    const outside = useOutside(d);
    const [label, color] = aqiInfo(d.aqi);
    const fmt = (v, digits = 0) => (v == null ? '--' : Number(v).toFixed(digits));
    const rec = Array.isArray(d.recent) ? d.recent : [];
    const series = {
        t: rec.map((p) => p.t), h: rec.map((p) => p.h), c: rec.map((p) => p.c), v: rec.map((p) => p.v),
    };
    return (
        <div className="umap-sheet" role="dialog" aria-label={d.name}>
            <div className="umap-sheet-head">
                <div className="umap-aqi" style={{ background: color }}>
                    <span>{d.aqi ?? '–'}</span>
                    <small>AQI</small>
                </div>
                <div className="umap-sheet-title">
                    <h3>{d.name}{d.mine ? ' · seu' : ''}</h3>
                    <p>{label} · {d.online ? 'online' : 'offline'} · {ago(d.last_seen)}
                        {d.distance_km != null ? ` · ${d.distance_km < 1 ? `${Math.round(d.distance_km * 1000)} m` : `${d.distance_km} km`}` : ''}</p>
                </div>
                <button className="umap-close" onClick={onClose} aria-label="Fechar">✕</button>
            </div>
            <div className="umap-metrics">
                <div className="umap-metric">
                    <b style={{ color: tempColor(d.temperature) }}>{fmt(d.temperature, 1)}°</b>
                    <span>Temperatura</span>
                    <Spark values={series.t} color={tempColor(d.temperature)} />
                </div>
                <div className="umap-metric">
                    <b style={{ color: humColor(d.humidity) }}>{fmt(d.humidity)}%</b>
                    <span>Umidade</span>
                    <Spark values={series.h} color={humColor(d.humidity)} />
                </div>
                <div className="umap-metric">
                    <b style={{ color: GREY }}>{fmt(d.eco2)}</b>
                    <span>eCO₂ ppm</span>
                    <Spark values={series.c} color={GREY} />
                </div>
                <div className="umap-metric">
                    <b style={{ color: GREY }}>{fmt(d.tvoc)}</b>
                    <span>TVOC ppb</span>
                    <Spark values={series.v} color={GREY} />
                </div>
            </div>
            <div className="umap-out">
                <div className="umap-out-title">Ao ar livre (Open-Meteo)</div>
                {outside === null && <p className="umap-foot">Carregando clima e poluentes…</p>}
                {outside && outside.error && <p className="umap-foot">Clima indisponível agora.</p>}
                {outside && !outside.error && (
                    <div className="umap-metrics">
                        <div className="umap-metric"><b style={{ color: tempColor(outside.temperature) }}>{fmt(outside.temperature, 1)}°</b><span>Temp. ar</span></div>
                        <div className="umap-metric"><b style={{ color: humColor(outside.humidity) }}>{fmt(outside.humidity)}%</b><span>Umidade</span></div>
                        <div className="umap-metric"><b style={{ color: GREY }}>{fmt(outside.pm25, 1)}</b><span>PM2.5 µg/m³</span></div>
                        <div className="umap-metric"><b style={{ color: GREY }}>{fmt(outside.pm10, 1)}</b><span>PM10 µg/m³</span></div>
                        <div className="umap-metric"><b style={{ color: GREY }}>{fmt(outside.ozone, 0)}</b><span>Ozônio µg/m³</span></div>
                        <div className="umap-metric"><b style={{ color: GREY }}>{fmt(outside.euAqi, 0)}</b><span>AQI europeu</span></div>
                    </div>
                )}
            </div>
            <p className="umap-foot">Sensor do protótipo ({d.space === 'indoor' ? 'espaço fechado · raio 10 m' : 'espaço aberto · raio 50 m'}) · somente visualização</p>
        </div>
    );
}

export default function MapPage() {
    const navigate = useNavigate();
    const [devices, setDevices] = useState([]);
    const [mineIds, setMineIds] = useState(new Set());
    const [center, setCenter] = useState(null);
    const [me, setMe] = useState(null);
    const [flyTarget, setFlyTarget] = useState(null);
    const [selId, setSelId] = useState(null);
    const [onlyOnline, setOnlyOnline] = useState(false);
    const [error, setError] = useState('');
    const [pickedCell, setPickedCell] = useState(null);
    const firstFit = useRef(false);

    useEffect(() => {
        const authTime = localStorage.getItem('authTime');
        if (!authTime || Date.now() - parseInt(authTime, 10) > 3 * 60 * 60 * 1000) navigate('/');
    }, [navigate]);

    // Meus dispositivos (só para destacar com borda dourada)
    useEffect(() => {
        const uid = localStorage.getItem('uid');
        if (!uid) return undefined;
        let unsub = () => {};
        import('../components/firebase/firebase.jsx').then(({ db }) => {
            unsub = db.collection('devices').where('uids', 'array-contains', uid)
                .onSnapshot((snap) => setMineIds(new Set(snap.docs.map((d) => d.data().code || d.id))));
        });
        return () => unsub();
    }, []);

    // Posição do usuário (ponto azul) e centro inicial
    useEffect(() => {
        if (!navigator.geolocation) { setCenter(DEFAULT_CENTER); return; }
        navigator.geolocation.getCurrentPosition(
            (p) => { const pos = [p.coords.latitude, p.coords.longitude]; setMe({ pos, acc: p.coords.accuracy }); setCenter(pos); setFlyTarget({ pos, zoom: 14 }); },
            () => setCenter(DEFAULT_CENTER),
            { enableHighAccuracy: true, timeout: 8000 },
        );
    }, []);

    // Protótipos públicos da região (recarrega a cada 30 s e ao mover o mapa).
    // 1º a API (filtra por região); se ela ainda não estiver publicada, lê a
    // coleção pública direto do Firestore e calcula a distância aqui.
    useEffect(() => {
        if (!center) return undefined;
        let stop = false;
        const fromFirestore = async () => {
            const { db } = await import('../components/firebase/firebase.jsx');
            const snap = await db.collection('public_devices').limit(500).get();
            const hasCenter = center !== DEFAULT_CENTER;
            return snap.docs.map((doc) => {
                const d = { id: doc.id, ...doc.data() };
                d.online = !!d.last_seen && Date.now() - new Date(d.last_seen).getTime() < 10 * 60 * 1000;
                if (hasCenter) d.distance_km = Math.round(kmBetween(center, [d.lat, d.lng]) * 10) / 10;
                return d;
            }).filter((d) => Number.isFinite(d.lat) && Number.isFinite(d.lng) && (!hasCenter || d.distance_km <= 50));
        };
        const load = async () => {
            let list = null;
            try {
                const q = center === DEFAULT_CENTER ? '' : `?lat=${center[0]}&lng=${center[1]}&radius_km=50`;
                const r = await fetch(`${API_URL}/publicDevices${q}`);
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                list = (await r.json()).devices || [];
            } catch (e) { /* API indisponível: tenta o Firestore */ }
            if (list === null) {
                try { list = await fromFirestore(); } catch (e) { list = null; }
            }
            if (stop) return;
            if (list === null) setError('Não foi possível carregar os protótipos agora. Tentando de novo em 30 s.');
            else { setDevices(list); setError(''); }
        };
        load();
        const t = setInterval(load, REFRESH_MS);
        return () => { stop = true; clearInterval(t); };
    }, [center]);

    const list = useMemo(() => devices
        .map((d) => ({ ...d, mine: mineIds.has(d.id) }))
        .filter((d) => !onlyOnline || d.online), [devices, mineIds, onlyOnline]);
    const sel = list.find((d) => d.id === selId) || null;

    // Sem a posição do usuário: enquadra os protótipos na primeira carga
    useEffect(() => {
        if (firstFit.current || me || !list.length) return;
        firstFit.current = true;
        setFlyTarget({ pos: [list[0].lat, list[0].lng], zoom: 13 });
    }, [list, me]);

    const onlineCount = list.filter((d) => d.online).length;

    return (
        <div className="umap">
            <MapContainer center={DEFAULT_CENTER} zoom={4} zoomControl={false} attributionControl={false} style={{ width: '100%', height: '100%' }}>
                <TileLayer
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FlyTo target={flyTarget} />
                <TrackCenter onMove={(c) => setCenter(c)} />
                <AirGridLayer selected={pickedCell} onPick={(c) => { setPickedCell(c); setSelId(null); }} />
                {me && (<>
                    <Circle center={me.pos} radius={Math.min(me.acc || 0, 300)} pathOptions={{ color: '#2979FF', weight: 1, fillOpacity: 0.08 }} />
                    <Marker position={me.pos} icon={meIcon} interactive={false} />
                </>)}
                {list.map((d) => (
                    <Circle key={`r-${d.id}`} center={[d.lat, d.lng]}
                        radius={d.space === 'indoor' ? 10 : 50}
                        pathOptions={{ color: aqiInfo(d.aqi)[1], weight: 2, fillColor: aqiInfo(d.aqi)[1], fillOpacity: d.id === selId ? 0.55 : 0.38 }}
                        eventHandlers={{ click: () => { setSelId(d.id); setFlyTarget({ pos: [d.lat, d.lng] }); } }} />
                ))}
                {list.map((d) => (
                    <Marker key={d.id} position={[d.lat, d.lng]} icon={pinIcon(d, d.id === selId)}
                        eventHandlers={{ click: () => { setSelId(d.id); setFlyTarget({ pos: [d.lat, d.lng] }); } }} />
                ))}
            </MapContainer>

            <AqiLegend />
            <div className="umap-top">
                <div className="umap-row">
                    <div className="umap-search">
                        <span className="dot" />
                        <span><b>{list.length}</b> protótipo{list.length === 1 ? '' : 's'} · {onlineCount} online</span>
                    </div>
                    <button className={`umap-chip ${onlyOnline ? 'on' : ''}`} onClick={() => setOnlyOnline((v) => !v)}>Só online</button>
                    <button className="umap-round" aria-label="Minha localização"
                        onClick={() => me ? setFlyTarget({ pos: me.pos, zoom: 15 }) : navigator.geolocation?.getCurrentPosition(
                            (p) => { const pos = [p.coords.latitude, p.coords.longitude]; setMe({ pos, acc: p.coords.accuracy }); setFlyTarget({ pos, zoom: 15 }); },
                            () => setError('Permita a localização no navegador para centralizar o mapa.'))}>
                        <FiCrosshair size={20} />
                    </button>
                </div>
                {sel && <Sheet d={sel} onClose={() => setSelId(null)} />}
                {!sel && pickedCell && <GridSheet c={pickedCell} onClose={() => setPickedCell(null)} />}
                {!sel && (error || list.length === 0) && (
                    <div className="umap-empty">
                        {error || 'Nenhum protótipo público nesta região no momento.'}
                    </div>
                )}
            </div>
        </div>
    );
}
