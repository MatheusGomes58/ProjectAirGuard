import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Circle, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '../css/mapPage.css';
import { FiCrosshair } from 'react-icons/fi';

// Mapa público estilo Uber: todos os protótipos públicos da região, de
// qualquer dono. Só leitura (nome, posição e leituras do sensor). Para
// configurar um protótipo, use a página dele em "Meus dispositivos".
const API_URL = 'https://us-central1-projectairguard.cloudfunctions.net';
const REFRESH_MS = 30000;
const DEFAULT_CENTER = [-14.235, -51.9253];   // Brasil

const AQI = {
    1: ['Excelente', '#00C853'], 2: ['Bom', '#66BB6A'], 3: ['Moderado', '#FBC02D'],
    4: ['Ruim', '#FB8C00'], 5: ['Péssimo', '#E53935'],
};
const aqiInfo = (v) => AQI[v] || ['Sem leitura', '#78909C'];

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

function Sheet({ d, onClose }) {
    const [label, color] = aqiInfo(d.aqi);
    const fmt = (v, digits = 0) => (v == null ? '--' : Number(v).toFixed(digits));
    return (
        <div className="umap-sheet" role="dialog" aria-label={d.name}>
            <div className="umap-grab" />
            <div className="umap-sheet-head">
                <div className="umap-aqi" style={{ background: color }}>{d.aqi ?? '–'}</div>
                <div className="umap-sheet-title">
                    <h3>{d.name}{d.mine ? ' · seu' : ''}</h3>
                    <p>{label} · {d.online ? 'online' : 'offline'} · {ago(d.last_seen)}
                        {d.distance_km != null ? ` · ${d.distance_km < 1 ? `${Math.round(d.distance_km * 1000)} m` : `${d.distance_km} km`}` : ''}</p>
                </div>
                <button className="umap-close" onClick={onClose} aria-label="Fechar">✕</button>
            </div>
            <div className="umap-metrics">
                <div className="umap-metric"><b>{fmt(d.temperature, 1)}°</b><span>Temp.</span></div>
                <div className="umap-metric"><b>{fmt(d.humidity)}%</b><span>Umidade</span></div>
                <div className="umap-metric"><b>{fmt(d.eco2)}</b><span>eCO₂ ppm</span></div>
                <div className="umap-metric"><b>{fmt(d.tvoc)}</b><span>TVOC ppb</span></div>
            </div>
            <p className="umap-foot">Dados públicos do sensor · somente visualização</p>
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

    // Protótipos públicos da região (recarrega a cada 30 s e ao mover o mapa)
    useEffect(() => {
        if (!center) return undefined;
        let stop = false;
        const load = async () => {
            try {
                const q = center === DEFAULT_CENTER ? '' : `?lat=${center[0]}&lng=${center[1]}&radius_km=50`;
                const r = await fetch(`${API_URL}/publicDevices${q}`);
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                const out = await r.json();
                if (!stop) { setDevices(out.devices || []); setError(''); }
            } catch (e) { if (!stop) setError('Não foi possível carregar o mapa agora.'); }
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
        <div className={`umap ${sel ? 'has-sheet' : ''}`}>
            <MapContainer center={DEFAULT_CENTER} zoom={4} zoomControl={false} style={{ width: '100%', height: '100%' }}>
                <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FlyTo target={flyTarget} />
                <TrackCenter onMove={(c) => setCenter(c)} />
                {me && (<>
                    <Circle center={me.pos} radius={Math.min(me.acc || 0, 300)} pathOptions={{ color: '#2979FF', weight: 1, fillOpacity: 0.08 }} />
                    <Marker position={me.pos} icon={meIcon} interactive={false} />
                </>)}
                {list.map((d) => (
                    <Marker key={d.id} position={[d.lat, d.lng]} icon={pinIcon(d, d.id === selId)}
                        eventHandlers={{ click: () => { setSelId(d.id); setFlyTarget({ pos: [d.lat, d.lng] }); } }} />
                ))}
            </MapContainer>

            <div className="umap-top">
                <div className="umap-search">
                    <span className="dot" />
                    <span><b>{list.length}</b> protótipo{list.length === 1 ? '' : 's'} na região · {onlineCount} online</span>
                </div>
                <button className={`umap-chip ${onlyOnline ? 'on' : ''}`} onClick={() => setOnlyOnline((v) => !v)}>Só online</button>
            </div>

            <button className="umap-locate" aria-label="Minha localização"
                onClick={() => me ? setFlyTarget({ pos: me.pos, zoom: 15 }) : navigator.geolocation?.getCurrentPosition(
                    (p) => { const pos = [p.coords.latitude, p.coords.longitude]; setMe({ pos, acc: p.coords.accuracy }); setFlyTarget({ pos, zoom: 15 }); },
                    () => setError('Permita a localização no navegador para centralizar o mapa.'))}>
                <FiCrosshair size={20} />
            </button>

            {sel && <Sheet d={sel} onClose={() => setSelId(null)} />}
            {!sel && (error || list.length === 0) && (
                <div className="umap-empty">
                    {error || 'Nenhum protótipo público nesta região. Para o seu aparecer, ative "Mostrar no mapa público" na página do dispositivo.'}
                </div>
            )}
        </div>
    );
}
