import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { db, auth } from '../components/firebase/firebase.jsx';

// API EcoBreath (Cloud Functions). Mesmo projeto Firebase do app.
const API_URL = 'https://us-central1-projectairguard.cloudfunctions.net';
const NET_MODE = {
    wifi: ['Só Wi-Fi', 'Internet OK, Access Point desligado'],
    hybrid: ['Wi-Fi + AP', 'Conectado; o AP desliga quando a internet responder'],
    ap: ['Modo AP', 'Rede EcoBreath-AP ligada (192.168.4.1)'],
    offline: ['Sem rede', 'Sem Wi-Fi e sem Access Point'],
};
import { MdPowerSettingsNew, MdDelete, MdArrowBack } from 'react-icons/md';
import { WiHumidity, WiThermometer } from 'react-icons/wi';
import '../css/devicePage.css';

export default function DevicePage() {
    const { deviceId } = useParams();
    const navigate = useNavigate();
    const [data, setData] = useState({});
    const [history, setHistory] = useState([]);
    const [tab, setTab] = useState('control');
    const [spName, setSpName] = useState('');
    const [spSensor, setSpSensor] = useState('temp');
    const [spValue, setSpValue] = useState('');
    const [actName, setActName] = useState('');
    const [actRelay, setActRelay] = useState('1');
    const [actSP, setActSP] = useState('');
    const [actCond, setActCond] = useState('above');
    const [actPeriod, setActPeriod] = useState('10');
    const [r1Name, setR1Name] = useState('');
    const [r2Name, setR2Name] = useState('');
    const [showSP, setShowSP] = useState(false);
    const [showAct, setShowAct] = useState(false);
    const [showChart, setShowChart] = useState(false);
    const [netMsg, setNetMsg] = useState('');
    const [mapMsg, setMapMsg] = useState('');
    const gaugeRef = useRef(null);
    const chartRef = useRef(null);
    const relayChartRef = useRef(null);
    const chartSignatureRef = useRef('');

    const docRef = db.collection('devices').doc(deviceId);

    // Realtime
    useEffect(() => {
        if (!deviceId) return;
        const unsub = docRef.onSnapshot(doc => { if (doc.exists) setData(doc.data()); });
        return () => unsub();
    }, [deviceId]);

    // History
    useEffect(() => {
        if (!deviceId) return;
        const unsub = docRef.collection('readings').orderBy('timestamp', 'desc').limit(40)
            .onSnapshot(snap => { const r = []; snap.forEach(d => r.push(d.data())); setHistory(r.reverse()); });
        return () => unsub();
    }, [deviceId]);

    useEffect(() => { if (gaugeRef.current && data.temperature != null) drawGauge(gaugeRef.current, calcAQ(data.temperature, data.humidity)); }, [data.temperature, data.humidity]);
    useEffect(() => {
        if (!showChart) { chartSignatureRef.current = ''; return; }
        if (history.length <= 1) return;
        const signature = JSON.stringify(history);
        if (signature !== chartSignatureRef.current) {
            chartSignatureRef.current = signature;
            if (chartRef.current) drawSensorChart(chartRef.current, history);
            if (relayChartRef.current) drawRelayChart(relayChartRef.current, history);
        }
    }, [history, showChart]);

    // === Escreve direto no Firestore ===
    function updateDoc(fields) { docRef.set(fields, { merge: true }); }

    function handleMode(m) { updateDoc({ mode: m }); }
    function handleRelay(r) {
        const manual = { ...(data.manual || {}) };
        manual[String(r)] = !(manual[String(r)] || false);
        updateDoc({ manual });
    }
    function handleRelayName(r, name) {
        if (!name) return;
        const relay_names = { ...(data.relay_names || { '1': 'Relé 1', '2': 'Relé 2' }) };
        relay_names[String(r)] = name;
        updateDoc({ relay_names });
    }
    function handleAddSP() {
        if (!spName || !spValue) return;
        const sps = [...(data.setpoints || [])];
        const id = 'sp' + Date.now();
        sps.push({ id, name: spName, sensor: spSensor, value: parseFloat(spValue) });
        updateDoc({ setpoints: sps });
        setSpName(''); setSpValue('');
    }
    function handleUpdateSP(id, val) {
        const sps = (data.setpoints || []).map(sp => sp.id === id ? { ...sp, value: parseFloat(val) } : sp);
        updateDoc({ setpoints: sps });
    }
    function handleRemoveSP(id) {
        const sps = (data.setpoints || []).filter(sp => sp.id !== id);
        const acts = (data.actions || []).filter(a => a.setpoint_id !== id);
        updateDoc({ setpoints: sps, actions: acts });
    }
    function handleAddAct() {
        if (!actName || !actSP) return;
        const acts = [...(data.actions || [])];
        const id = 'a' + Date.now();
        acts.push({ id, name: actName, relay: parseInt(actRelay), setpoint_id: actSP, condition: actCond, period: parseInt(actPeriod) });
        updateDoc({ actions: acts });
        setActName('');
    }
    function handleRemoveAct(id) {
        const acts = (data.actions || []).filter(a => a.id !== id);
        updateDoc({ actions: acts });
    }

    // Configuração enviada ao protótipo pela API (só o dono consegue).
    async function sendConfig(patch) {
        const user = auth.currentUser;
        if (!user) throw new Error('Faça login novamente.');
        const token = await user.getIdToken();
        const r = await fetch(`${API_URL}/deviceConfig`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ device_id: deviceId, ...patch }),
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
        return out;
    }

    async function handlePublic(on) {
        if (on && !data.location) setMapMsg('Defina a localização para o protótipo aparecer no mapa.');
        try { await sendConfig({ public: on }); setMapMsg(on ? 'Visível no mapa público.' : 'Removido do mapa público.'); }
        catch (e) { setMapMsg(`Erro: ${e.message}`); }
    }

    // Posição exata pelo GPS do celular (o navegador pede permissão).
    function handleUseGps() {
        if (!navigator.geolocation) { setMapMsg('Este navegador não tem GPS.'); return; }
        setMapMsg('Obtendo o GPS… fique perto do protótipo.');
        navigator.geolocation.getCurrentPosition(async (p) => {
            try {
                await sendConfig({ location: { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), source: 'gps' } });
                setMapMsg(`Localização salva (±${Math.round(p.coords.accuracy)} m).`);
            } catch (e) { setMapMsg(`Erro: ${e.message}`); }
        }, (e) => setMapMsg(`Não foi possível obter o GPS: ${e.message}`), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    }

    // Pede ao protótipo para sair do Wi-Fi (ele esquece a rede e liga o AP).
    async function handleWifiDisconnect() {
        if (!window.confirm('Desconectar o protótipo do Wi-Fi?\n\nEle esquece a rede e volta a criar a rede "EcoBreath-AP". Para reconectar, entre nessa rede e abra http://192.168.4.1.')) return;
        setNetMsg('Enviando…');
        try {
            const user = auth.currentUser;
            if (!user) { setNetMsg('Faça login novamente.'); return; }
            const token = await user.getIdToken();
            const r = await fetch(`${API_URL}/deviceCommand`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ device_id: deviceId, type: 'wifi_disconnect' }),
            });
            const out = await r.json().catch(() => ({}));
            setNetMsg(r.ok ? 'Pedido enviado. O protótipo desconecta no próximo envio para a nuvem.' : `Erro: ${out.error || r.status}`);
        } catch (e) { setNetMsg(`Erro de rede: ${e.message}`); }
    }

    const temp = data.temperature ?? null;
    const hum = data.humidity ?? null;
    const r1 = data.relay1 || false;
    const r2 = data.relay2 || false;
    const mode = data.mode || 'manual';
    const setpoints = data.setpoints || [];
    const actions = data.actions || [];
    const relayNames = data.relay_names || { '1': 'Relé 1', '2': 'Relé 2' };
    const aq = (temp != null && hum != null) ? calcAQ(temp, hum) : 0;
    const { l: aqLabel, c: aqColor } = getAQLabel(aq);

    return (
        <div className="dp">
            <div className="dp-header">
                <MdArrowBack size={22} onClick={() => navigate('/home')} style={{ cursor: 'pointer' }} />
                <h1>EcoBreath Shield</h1>
                <div className="dp-badge">{data.last_seen ? 'Online' : 'Offline'}</div>
            </div>
            <div className="dp-tabs">
                <div className={`dp-tab ${tab === 'control' ? 'active' : ''}`} onClick={() => setTab('control')}>Controle</div>
                <div className={`dp-tab ${tab === 'config' ? 'active' : ''}`} onClick={() => setTab('config')}>Config</div>
            </div>

            {tab === 'control' && (
                <div className="dp-content">
                    <div className="dp-card">
                        <div className="dp-card-title">Qualidade do Ar</div>
                        <div className="dp-gauge-wrap">
                            <canvas ref={gaugeRef} width="220" height="130" />
                            <div className="dp-gauge-info">
                                <span className="dp-gauge-val">{aq}%</span>
                                <span className="dp-gauge-label" style={{ background: aqColor + '22', color: aqColor }}>{aqLabel}</span>
                            </div>
                        </div>
                    </div>
                    <div className="dp-card">
                            <div className="dp-card-title">Sensores</div>
                        <div className="dp-sensors">
                            <div className="dp-sensor temp"><WiThermometer size={32} /><div className="dp-sensor-val">{temp != null ? `${temp.toFixed(1)}°C` : '--'}</div><div className="dp-sensor-lbl">Temperatura</div></div>
                            <div className="dp-sensor hum"><WiHumidity size={32} /><div className="dp-sensor-val">{hum != null ? `${hum.toFixed(1)}%` : '--'}</div><div className="dp-sensor-lbl">Umidade</div></div>
                        </div>
                    </div>
                    <div className="dp-card">
                        <div className="dp-card-title">Relés</div>
                        <div className="dp-relays">
                            {[1, 2].map(r => {
                                const on = r === 1 ? r1 : r2;
                                return (<div key={r} className={`dp-relay ${on ? 'on' : ''} ${mode === 'manual' ? 'clickable' : ''}`} onClick={() => mode === 'manual' && handleRelay(r)}>
                                    <MdPowerSettingsNew size={22} /><div className="dp-relay-name">{relayNames[String(r)]}</div><div className="dp-relay-state">{on ? 'ON' : 'OFF'}</div>
                                </div>);
                            })}
                        </div>
                        <div className="dp-hint">{mode === 'manual' ? 'Toque nos relés para ligar/desligar' : 'Controle automático ativo'}</div>
                    </div>
                    <div className="dp-card">
                        <div className="dp-collapse-hd" onClick={() => setShowChart(!showChart)}><span className="dp-card-title" style={{ marginBottom: 0 }}>Gráficos</span><span className="dp-arrow">{showChart ? '▲' : '▼'}</span></div>
                        {showChart && (<div className="dp-collapse-body"><div className="dp-chart-label">Sensores</div><div className="dp-chart-wrap"><canvas ref={chartRef} /></div><div className="dp-chart-label">Atuadores</div><div className="dp-chart-wrap"><canvas ref={relayChartRef} /></div></div>)}
                    </div>
                    {mode === 'auto' && (<>
                        <div className="dp-card">
                            <div className="dp-collapse-hd" onClick={() => setShowSP(!showSP)}><span className="dp-card-title" style={{ marginBottom: 0 }}>Setpoints</span><span className="dp-arrow">{showSP ? '▲' : '▼'}</span></div>
                            {showSP && (<div className="dp-collapse-body">
                                {setpoints.map(sp => (<div key={sp.id} className="dp-sp-item"><div className="dp-sp-info"><span className="dp-sp-name">{sp.name}</span><span className="dp-sp-sensor">{sp.sensor === 'temp' ? 'Temperatura' : 'Umidade'}</span></div><input type="number" className="dp-sp-input" defaultValue={sp.value} onBlur={e => handleUpdateSP(sp.id, e.target.value)} /><button className="dp-rm" onClick={() => handleRemoveSP(sp.id)}>×</button></div>))}
                                <div className="dp-add-form">
                                    <input placeholder="Nome" value={spName} onChange={e => setSpName(e.target.value)} />
                                    <select value={spSensor} onChange={e => setSpSensor(e.target.value)}><option value="temp">Temp</option><option value="hum">Umid</option></select>
                                    <input type="number" placeholder="Valor" value={spValue} onChange={e => setSpValue(e.target.value)} />
                                    <button className="dp-add-btn" onClick={handleAddSP}>+</button>
                                </div>
                            </div>)}
                        </div>
                        <div className="dp-card">
                            <div className="dp-collapse-hd" onClick={() => setShowAct(!showAct)}><span className="dp-card-title" style={{ marginBottom: 0 }}>Atuadores</span><span className="dp-arrow">{showAct ? '▲' : '▼'}</span></div>
                            {showAct && (<div className="dp-collapse-body">
                                {actions.map(a => (<div key={a.id} className="dp-sp-item"><div className="dp-sp-info"><span className="dp-sp-name">{a.name}</span><span className="dp-sp-sensor">{relayNames[String(a.relay)]} | {a.condition === 'above' ? 'Acima' : 'Abaixo'} | {a.period}s</span></div><button className="dp-rm" onClick={() => handleRemoveAct(a.id)}>×</button></div>))}
                                <div className="dp-add-form">
                                    <input placeholder="Nome" value={actName} onChange={e => setActName(e.target.value)} />
                                    <select value={actRelay} onChange={e => setActRelay(e.target.value)}><option value="1">{relayNames['1']}</option><option value="2">{relayNames['2']}</option></select>
                                    <select value={actSP} onChange={e => setActSP(e.target.value)}>{setpoints.map(sp => <option key={sp.id} value={sp.id}>{sp.name}</option>)}</select>
                                    <select value={actCond} onChange={e => setActCond(e.target.value)}><option value="above">Acima</option><option value="below">Abaixo</option></select>
                                    <input type="number" placeholder="Seg" value={actPeriod} onChange={e => setActPeriod(e.target.value)} style={{ width: 50 }} />
                                    <button className="dp-add-btn" onClick={handleAddAct}>+</button>
                                </div>
                            </div>)}
                        </div>
                    </>)}
                </div>
            )}

            {tab === 'config' && (
                <div className="dp-content">
                    <div className="dp-card">
                        <div className="dp-card-title">Modo de Operação</div>
                        <div className="dp-mode-btns">
                            <button className={`dp-mode-btn ${mode === 'auto' ? 'active' : ''}`} onClick={() => handleMode('auto')}>Auto</button>
                            <button className={`dp-mode-btn ${mode === 'manual' ? 'active' : ''}`} onClick={() => handleMode('manual')}>Manual</button>
                        </div>
                        <div className="dp-hint">Auto = PID controla relés | Manual = você liga/desliga</div>
                    </div>
                    <div className="dp-card">
                        <div className="dp-card-title">Nomes dos Relés</div>
                        <div className="dp-cfg-row"><label>Relé 1</label><input defaultValue={relayNames['1']} onBlur={e => handleRelayName(1, e.target.value)} /></div>
                        <div className="dp-cfg-row"><label>Relé 2</label><input defaultValue={relayNames['2']} onBlur={e => handleRelayName(2, e.target.value)} /></div>
                    </div>
                    <div className="dp-card">
                        <div className="dp-card-title">Mapa público</div>
                        <div className="dp-info-row">
                            <span>Mostrar no mapa público</span>
                            <input type="checkbox" className="dp-check" checked={!!data.public} onChange={(e) => handlePublic(e.target.checked)} />
                        </div>
                        <div className="dp-hint" style={{ textAlign: 'left' }}>
                            Qualquer pessoa vê no mapa o nome, a localização e os dados do sensor. Ninguém consegue configurar o protótipo pelo mapa.
                        </div>
                        <div className="dp-info-row">
                            <span>Localização</span>
                            <span>{data.location ? `${data.location.lat.toFixed(6)}, ${data.location.lng.toFixed(6)}${data.location.accuracy != null ? ` (±${data.location.accuracy} m)` : ''}` : 'não definida'}</span>
                        </div>
                        <button className="dp-net-btn dp-gps-btn" onClick={handleUseGps}>Usar a localização deste celular</button>
                        {mapMsg && <div className="dp-hint">{mapMsg}</div>}
                    </div>
                    <div className="dp-card">
                        <div className="dp-card-title">Rede do protótipo</div>
                        {(() => {
                            const net = data.device_network;
                            const cmd = data.device_command;
                            const pending = cmd && cmd.type === 'wifi_disconnect' && !cmd.done_at;
                            const [title, desc] = NET_MODE[net?.mode] || ['—', 'O protótipo ainda não informou a rede.'];
                            return (<>
                                <div className="dp-info-row"><span>Modo</span><span className={`dp-net-badge ${net?.mode || ''}`}>{title}</span></div>
                                <div className="dp-hint" style={{ textAlign: 'left' }}>{desc}</div>
                                {net?.ssid && <div className="dp-info-row"><span>Wi-Fi</span><span>{net.ssid}{net.rssi != null ? ` · ${net.rssi} dBm` : ''}</span></div>}
                                {net?.ip && <div className="dp-info-row"><span>IP</span><span>{net.ip}</span></div>}
                                {net && <div className="dp-info-row"><span>Internet</span><span>{net.internet ? 'OK' : 'Sem acesso'}</span></div>}
                                <button className="dp-net-btn" onClick={handleWifiDisconnect} disabled={pending || net?.mode === 'ap'}>
                                    {pending ? 'Desconexão pendente…' : 'Desconectar Wi-Fi'}
                                </button>
                                {(netMsg || pending) && <div className="dp-hint">{pending ? 'Aguardando o protótipo executar.' : netMsg}</div>}
                            </>);
                        })()}
                    </div>
                    {data.last_seen && (<div className="dp-card">
                        <div className="dp-card-title">Informações</div>
                        <div className="dp-info-row"><span>Device ID</span><span>{deviceId}</span></div>
                        <div className="dp-info-row"><span>Última atualização</span><span>{new Date(data.last_seen).toLocaleString()}</span></div>
                    </div>)}
                </div>
            )}
        </div>
    );
}

function calcAQ(t, h) { let tS = 100, hS = 100; if (t >= 20 && t <= 25) tS = 100; else if (t < 20) tS = Math.max(0, 100 - (20 - t) * 10); else tS = Math.max(0, 100 - (t - 25) * 10); if (h >= 40 && h <= 60) hS = 100; else if (h < 40) hS = Math.max(0, 100 - (40 - h) * 3); else hS = Math.max(0, 100 - (h - 60) * 3); return Math.round(tS * 0.4 + hS * 0.6); }
function getAQLabel(s) { if (s >= 80) return { l: 'Ótimo', c: '#00C853' }; if (s >= 60) return { l: 'Bom', c: '#66BB6A' }; if (s >= 40) return { l: 'Regular', c: '#FFEE58' }; if (s >= 20) return { l: 'Ruim', c: '#FFA726' }; return { l: 'Péssimo', c: '#FF5252' }; }

function drawGauge(canvas, score) {
    const ctx = canvas.getContext('2d'); const dpr = window.devicePixelRatio || 1;
    const cssW = 220, cssH = 130; canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
    canvas.width = Math.floor(cssW * dpr); canvas.height = Math.floor(cssH * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr);
    const cx = cssW / 2, cy = cssH - 18, r = 80, sA = Math.PI;
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.beginPath(); ctx.arc(cx, cy, r, sA, 2 * Math.PI); ctx.lineWidth = 14; ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineCap = 'round'; ctx.stroke();
    const segs = [{ s: 0, e: .2, c: '#FF5252' }, { s: .2, e: .4, c: '#FFA726' }, { s: .4, e: .6, c: '#FFEE58' }, { s: .6, e: .8, c: '#66BB6A' }, { s: .8, e: 1, c: '#00C853' }];
    segs.forEach(seg => { ctx.beginPath(); ctx.arc(cx, cy, r, sA + seg.s * Math.PI, sA + seg.e * Math.PI); ctx.lineWidth = 14; ctx.strokeStyle = seg.c + '22'; ctx.lineCap = 'butt'; ctx.stroke(); });
    if (score > 0) { const g = ctx.createLinearGradient(cx - r, cy, cx + r, cy); g.addColorStop(0, '#FF5252'); g.addColorStop(.25, '#FFA726'); g.addColorStop(.5, '#FFEE58'); g.addColorStop(.75, '#66BB6A'); g.addColorStop(1, '#00C853'); ctx.beginPath(); ctx.arc(cx, cy, r, sA, sA + (score / 100) * Math.PI); ctx.lineWidth = 14; ctx.strokeStyle = g; ctx.lineCap = 'round'; ctx.stroke(); }
    for (let i = 0; i <= 20; i++) { const a = sA + (i / 20) * Math.PI; const m = (i % 4 === 0); const tl = m ? 10 : 5; const x1 = cx + Math.cos(a) * (r - 10), y1 = cy + Math.sin(a) * (r - 10); const x2 = cx + Math.cos(a) * (r - 10 - tl), y2 = cy + Math.sin(a) * (r - 10 - tl); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineWidth = m ? 2 : 1; ctx.strokeStyle = m ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.18)'; ctx.stroke(); }
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ['0', '25', '50', '75', '100'].forEach((lb, i) => { const a = sA + (i / 4) * Math.PI; ctx.fillText(lb, cx + Math.cos(a) * (r - 28), cy + Math.sin(a) * (r - 28)); });
    const na = sA + (score / 100) * Math.PI, nl = r - 5, nx = cx + Math.cos(na) * nl, ny = cy + Math.sin(na) * nl;
    const pa = na + Math.PI / 2, bw = 4;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(pa) * bw, cy + Math.sin(pa) * bw); ctx.lineTo(nx, ny); ctx.lineTo(cx - Math.cos(pa) * bw, cy - Math.sin(pa) * bw); ctx.closePath(); ctx.fillStyle = '#F0F4F2'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 8, 0, 2 * Math.PI); ctx.fillStyle = '#1e2823'; ctx.fill(); ctx.strokeStyle = '#F0F4F2'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, 3, 0, 2 * Math.PI); ctx.fillStyle = '#F0F4F2'; ctx.fill();
}

function drawSensorChart(canvas, data) {
    const ctx = canvas.getContext('2d'); const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.parentElement?.clientWidth || 340, cssH = 160;
    canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
    canvas.width = Math.floor(cssW * dpr); canvas.height = Math.floor(cssH * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH); if (data.length < 2) return;
    const temps = data.map(d => d.temperature).filter(v => v != null);
    const hums = data.map(d => d.humidity).filter(v => v != null);
    const eco2s = data.map(d => d.eco2 ?? d.co2).filter(v => v != null);
    if (!temps.length || !hums.length) return;
    const minT = Math.min(...temps) - 2, maxT = Math.max(...temps) + 2, minH = Math.min(...hums) - 5, maxH = Math.max(...hums) + 5;
    const minC = eco2s.length ? Math.max(0, Math.min(...eco2s) - 50) : 0, maxC = eco2s.length ? Math.max(...eco2s) + 50 : 2000;
    const pad = { l: 30, r: 30, t: 10, b: 15 }, gW = cssW - pad.l - pad.r, gH = cssH - pad.t - pad.b, n = data.length, dx = gW / (n - 1);
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(pad.l, pad.t, gW, gH);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) { const gy = pad.t + gH * (g / 4); ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(cssW - pad.r, gy); ctx.stroke(); }
    ctx.fillStyle = '#FF5252'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) ctx.fillText((maxT - (maxT - minT) * (g / 4)).toFixed(0) + '°', pad.l - 3, pad.t + gH * (g / 4));
    ctx.fillStyle = '#42A5F5'; ctx.textAlign = 'left';
    for (let g = 0; g <= 4; g++) ctx.fillText((maxH - (maxH - minH) * (g / 4)).toFixed(0) + '%', cssW - pad.r + 3, pad.t + gH * (g / 4));
    const mapT = v => pad.t + gH * (1 - (v - minT) / (maxT - minT));
    const mapH = v => pad.t + gH * (1 - (v - minH) / (maxH - minH));
    const mapC = v => pad.t + gH * (1 - (v - minC) / (maxC - minC));
    function drawL(arr, fn, col) { const pts = arr.map((v, i) => v != null ? { x: pad.l + i * dx, y: fn(v) } : null).filter(Boolean); if (pts.length < 2) return; const gr = ctx.createLinearGradient(0, pad.t, 0, pad.t + gH); gr.addColorStop(0, col + '40'); gr.addColorStop(1, col + '02'); ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(pts[0].x, pad.t + gH); for (let i = 0; i < pts.length; i++) { if (i === 0) ctx.lineTo(pts[i].x, pts[i].y); else { const xc = (pts[i].x + pts[i - 1].x) / 2; ctx.quadraticCurveTo(pts[i - 1].x, pts[i - 1].y, xc, (pts[i].y + pts[i - 1].y) / 2); } } ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y); ctx.lineTo(pts[pts.length - 1].x, pad.t + gH); ctx.closePath(); ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); for (let i = 1; i < pts.length; i++) { const xc = (pts[i].x + pts[i - 1].x) / 2; ctx.quadraticCurveTo(pts[i - 1].x, pts[i - 1].y, xc, (pts[i].y + pts[i - 1].y) / 2); } ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y); ctx.stroke(); const last = pts[pts.length - 1]; ctx.beginPath(); ctx.arc(last.x, last.y, 3, 0, 2 * Math.PI); ctx.fillStyle = col; ctx.fill(); }
    drawL(data.map(d => d.temperature), mapT, '#FF5252');
    drawL(data.map(d => d.humidity), mapH, '#42A5F5');
    drawL(data.map(d => d.eco2 ?? d.co2), mapC, '#FFA726');
}

function drawRelayChart(canvas, data) {
    const ctx = canvas.getContext('2d'); const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.parentElement?.clientWidth || 340, cssH = 80;
    canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
    canvas.width = Math.floor(cssW * dpr); canvas.height = Math.floor(cssH * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH); if (data.length < 2) return;
    const pad = { l: 35, r: 10, t: 8, b: 8 }, gW = cssW - pad.l - pad.r, gH = cssH - pad.t - pad.b, n = data.length, dx = gW / (n - 1);
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(pad.l, pad.t, gW, gH);
    const rowH = gH / 2 - 2;
    function bars(field, top, color, label) { ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.font = 'bold 8px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(label, pad.l - 3, top + rowH / 2); for (let i = 0; i < n; i++) { if (!data[i][field]) continue; const x = pad.l + i * dx, w = Math.max(dx - 1, 2); ctx.fillStyle = color; ctx.fillRect(x - w / 2, top, w, rowH); } }
    bars('relay1', pad.t, '#00C853', 'R1');
    bars('relay2', pad.t + rowH + 4, '#FFA726', 'R2');
}
