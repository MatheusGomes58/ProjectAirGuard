import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { db, auth, realTimeDB } from '../components/firebase/firebase.jsx';
import { MdArrowBack } from 'react-icons/md';
import { TXT } from '../utils/protoText.js';
import { drawGauge, drawChart } from '../utils/protoDraw.js';
import '../css/prototype.css';

// Mesma interface do protótipo (web/index.html). Os dados vêm do Firestore,
// que a placa atualiza a cada envio; os comandos e configs passam pela API.
const API_URL = 'https://us-central1-projectairguard.cloudfunctions.net';
const AQ_LABELS = { pt: ['Excelente', 'Boa', 'Moderada', 'Ruim', 'Péssima'], en: [], es: [] };

export default function DevicePage() {
    const { deviceId } = useParams();
    const navigate = useNavigate();
    const docRef = db.collection('devices').doc(deviceId);

    const [data, setData] = useState({});
    const [tab, setTab] = useState('c');
    const [lang, setLang] = useState(() => data.device_prefs?.language || 'pt');
    const [showCh, setShowCh] = useState(false);
    const [history, setHistory] = useState([]);
    const [clOpen, setClOpen] = useState(false);
    const [clInterval, setClInterval] = useState(10);
    const [msg, setMsg] = useState('');
    const [wifiNets, setWifiNets] = useState([]);
    const [wifiSel, setWifiSel] = useState(null);
    const [pwOpen, setPwOpen] = useState(false);
    const [pw, setPw] = useState('');
    const [energyOpen, setEnergyOpen] = useState(false);
    const aqGauge = useRef(null);
    const chart = useRef(null);

    const T = TXT[lang] || TXT.pt;
    const cfg = data.device_config || {};
    const prefs = data.device_prefs || {};
    const theme = cfg.theme || prefs.theme || 'dark';
    const energy = cfg.energy_saver ?? prefs.energy_saver ?? false;
    const display = cfg.display_enabled ?? prefs.display_enabled ?? true;
    const brightness = cfg.eco_brightness ?? prefs.eco_brightness ?? 30;
    const refresh = cfg.eco_refresh_s ?? prefs.eco_refresh_s ?? 5;
    const sleep = cfg.eco_sleep_s ?? prefs.eco_sleep_s ?? 15;
    const sensorS = cfg.eco_sensor_s ?? prefs.eco_sensor_s ?? 2;
    const apOnly = cfg.eco_ap_only ?? prefs.eco_ap_only ?? false;
    const simple = cfg.eco_simple ?? prefs.eco_simple ?? false;
    const net = data.device_network || {};
    const netMode = net.mode || (data.sta_connected ? 'wifi' : 'ap');
    const online = data.last_seen && Date.now() - new Date(data.last_seen).getTime() < 5 * 60 * 1000;

    useEffect(() => { setLang(cfg.language || prefs.language || 'pt'); }, [cfg.language, prefs.language]);

    // Firestore: configurações, nome, lista de redes, comandos (muda pouco)
    useEffect(() => {
        if (!deviceId) return undefined;
        return docRef.onSnapshot((doc) => { if (doc.exists) setData(doc.data()); });
    }, [deviceId]);

    // Realtime Database: último estado (valores atuais) em tempo real. Sobrepõe o
    // Firestore só nos campos ao vivo, para o painel atualizar na hora.
    const [live, setLive] = useState(null);
    useEffect(() => {
        if (!deviceId) return undefined;
        const ref = realTimeDB.ref(`devices/${deviceId}/live`);
        const cb = (snap) => setLive(snap.val());
        const onError = (error) => console.error('[Realtime Database] listener:', error);
        ref.on('value', cb, onError);
        return () => ref.off('value', cb);
    }, [deviceId]);
    const ldata = live ? {
        ...data,
        ...live,
        aqi: live.aqi ?? data.aqi,
        temperature: live.t ?? data.temperature,
        humidity: live.h ?? data.humidity,
        battery_pct: live.bat ?? data.battery_pct,
        last_seen: live.at ?? data.last_seen,
    } : data;

    // histórico (últimas leituras)
    useEffect(() => {
        if (!deviceId || !showCh) return undefined;
        return docRef.collection('readings').orderBy('timestamp', 'desc').limit(30)
            .onSnapshot((snap) => { const r = []; snap.forEach((d) => r.push(d.data())); setHistory(r.reverse()); });
    }, [deviceId, showCh]);

    // gauge do AQI igual ao protótipo
    useEffect(() => {
        if (!aqGauge.current) return;
        const aqi = ldata.aqi;
        const score = aqi == null ? 0 : Math.round(((5 - aqi) / 4) * 100);
        drawGauge(aqGauge.current, score, null);
    }, [ldata.aqi]);

    useEffect(() => { if (showCh && chart.current && history.length > 1) drawChart(chart.current, history); }, [history, showCh]);

    async function api(path, body) {
        const user = auth.currentUser;
        if (!user) throw new Error('login');
        const token = await user.getIdToken();
        const r = await fetch(`${API_URL}/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ device_id: deviceId, ...body }),
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
        return out;
    }

    // mudança de configuração: a placa aplica no próximo envio
    async function setCfg(patch) {
        setMsg(T.sending || '…');
        try { await api('deviceConfig', patch); setMsg(T.saved || ''); }
        catch (e) { setMsg(`${T.error || 'Erro'}: ${e.message}`); }
    }

    async function command(body, ok) {
        setMsg(T.sending || '…');
        try { await api('deviceCommand', body); setMsg(ok); }
        catch (e) { setMsg(`${T.error || 'Erro'}: ${e.message}`); }
    }

    const scan = () => command({ type: 'wifi_scan' }, T.scanRequested || '');
    const disconnect = () => { if (window.confirm(T.confirmDisconnect || '')) command({ type: 'wifi_disconnect' }, T.disconnectSent || ''); };
    const connectTo = () => {
        if (!wifiSel) return;
        command({ type: 'wifi_connect', ssid: wifiSel, password: pw }, T.connectSent || '');
        setPw(''); setPwOpen(false);
    };

    const aqiN = ldata.aqi;
    const aqLabel = aqiN ? (AQ_LABELS[lang] && AQ_LABELS[lang][aqiN - 1]) || (T.lv && T.lv[aqiN - 1]) : '--';
    const nets = data.wifi_list || wifiNets;
    const cls = (on) => (on ? 'sw on' : 'sw');
    const seg = (key, value, opts) => (
        <div className="segmented">
            {opts.map(([v, l]) => (
                <button key={v} className={`seg-btn ${value == v ? 'active' : ''}`} onClick={() => setCfg({ [key]: v })}>{l}</button>
            ))}
        </div>
    );

    return (
        <div className={`proto ${theme === 'light' ? 'light' : ''}`} data-theme={theme}>
            <div className="app">
                <div className="hd">
                    <MdArrowBack size={22} onClick={() => navigate('/home')} style={{ cursor: 'pointer' }} />
                    <div>
                        <h1>{T.brand}</h1>
                        <p>{T.version}</p>
                    </div>
                    <div className="badge"><span className="dot" /><span>{online ? (netMode === 'wifi' ? 'WiFi' : 'AP') : T.off}</span></div>
                </div>

                <div className="tabs">
                    <div className={`tab ${tab === 'c' ? 'a' : ''}`} onClick={() => setTab('c')}>{T.monitor}</div>
                    <div className={`tab ${tab === 'w' ? 'a' : ''}`} onClick={() => setTab('w')}>{T.wifi}</div>
                    <div className={`tab ${tab === 's' ? 'a' : ''}`} onClick={() => setTab('s')}>{T.config}</div>
                </div>

                {tab === 'c' && (
                    <div className="pg a" id="pc">
                        <div className="cd"><div className="ct">{T.airQuality}</div>
                            <div className="gauge-wrap">
                                <canvas ref={aqGauge} width="220" height="130" />
                                <div className="gauge-info"><span className="gauge-val">{aqiN ? `AQI ${aqiN}` : '--'}</span><span className="gauge-label">{aqLabel}</span></div>
                            </div>
                        </div>
                        <div className="cd"><div className="ct">{T.climate}</div>
                            <div className="rd">
                                <div className="rb t"><div className="rv">{ldata.temperature != null ? `${Number(ldata.temperature).toFixed(1)}°C` : '--'}</div><div className="rl">{T.temperature}</div></div>
                                <div className="rb h"><div className="rv">{ldata.humidity != null ? `${Number(ldata.humidity).toFixed(1)}%` : '--'}</div><div className="rl">{T.humidity}</div></div>
                            </div>
                        </div>
                        <div className="cd"><div className="ct">{T.pollutants}</div>
                            <div className="rd3">
                                <div className="rb v"><div className="rv sm">{aqiN ?? '--'}</div><div className="rl">AQI</div></div>
                                <div className="rb v"><div className="rv sm">{ldata.tvoc ?? '--'}</div><div className="rl">TVOC (ppb)</div></div>
                                <div className="rb v eco"><div className="rv sm">{ldata.eco2 ?? '--'}</div><div className="rl">eCO2 (ppm)</div></div>
                            </div>
                        </div>
                        <div className="cd"><div className="ct">{T.battery}</div>
                            <div className="rd">
                                <div className="rb"><div className="rv">{ldata.battery_volt != null ? `${Number(ldata.battery_volt).toFixed(2)}V` : '--'}</div><div className="rl">{T.voltage}</div></div>
                                <div className="rb"><div className="rv">{ldata.battery_pct != null ? `${ldata.battery_pct}%` : '--'}</div><div className="rl">{T.charge}</div></div>
                            </div>
                        </div>
                        <div className="cd">
                            <div className={`col-hd ${showCh ? 'open' : ''}`} onClick={() => setShowCh(!showCh)}>
                                <div className="ct" style={{ marginBottom: 0 }}>Historico</div><span className="arrow">&#9660;</span>
                            </div>
                            <div className={`col-body ${showCh ? 'open' : ''}`}><div className="chart-wrap"><canvas ref={chart} /></div></div>
                        </div>
                    </div>
                )}

                {tab === 'w' && (
                    <div className="pg a" id="pw">
                        <div className="cd"><div className="ct">{T.wifiConnection}</div>
                            <div className="wi">
                                <div className="wr"><span className="wrl">{T.status}</span><span className="wrv">{netMode === 'wifi' ? (net.internet ? T.wifiInternet : T.wifiNoInternet) : T.apMode}</span></div>
                                <div className="wr"><span className="wrl">SSID</span><span className="wrv">{net.ssid || '--'}</span></div>
                                <div className="wr"><span className="wrl">{T.ipWifi}</span><span className="wrv">{net.ip || '--'}</span></div>
                                <div className="wr"><span className="wrl">{T.ipAp}</span><span className="wrv">192.168.4.1</span></div>
                            </div>
                            {netMode === 'wifi' && <div className="dcb" onClick={disconnect}>{T.disconnect}</div>}
                        </div>
                        <div className="cd"><div className="ct">{T.networks}</div>
                            <div className="scb" onClick={scan}>{T.scanWifi}</div>
                            <div id="nl">
                                {nets.length
                                    ? nets.map((n) => (
                                        <div className="wn" key={n.ssid} onClick={() => { setWifiSel(n.ssid); setPwOpen(true); }}>
                                            <div className="wnl"><div className="wns">{n.ssid}</div><div className="wnx">{n.rssi} dBm</div></div>
                                            <div className="wnb">{T.connect || 'Conectar'}</div>
                                        </div>))
                                    : <div className="ld">{T.scanHint}</div>}
                            </div>
                        </div>
                    </div>
                )}

                {tab === 's' && (
                    <div className="pg a" id="pst">
                        <div className="cd pref-card"><div className="ct">{T.appearance}</div>
                            <div className="pref-row">
                                <div className="pref-copy"><strong>{T.theme}</strong><span>{T.themeHint}</span></div>
                                <div className="segmented">
                                    <button className={`seg-btn ${theme === 'dark' ? 'active' : ''}`} onClick={() => setCfg({ theme: 'dark' })}>{T.darkMode}</button>
                                    <button className={`seg-btn ${theme === 'light' ? 'active' : ''}`} onClick={() => setCfg({ theme: 'light' })}>{T.lightMode}</button>
                                </div>
                            </div>
                            <div className="pref-row">
                                <div className="pref-copy"><strong>{T.language}</strong><span>{T.languageHint}</span></div>
                                <div className="segmented language-control">
                                    {['pt', 'en', 'es'].map((l) => (
                                        <button key={l} className={`seg-btn ${lang === l ? 'active' : ''}`} onClick={() => setCfg({ language: l })}>{l.toUpperCase()}</button>
                                    ))}
                                </div>
                            </div>
                            <div className="pref-row energy-toggle" onClick={() => setEnergyOpen(!energyOpen)}>
                                <div className="pref-copy"><strong>{T.energySaver}</strong><span>{T.energyHint}</span></div>
                                <div className="energy-actions">
                                    <span className="energy-arrow">&#9660;</span>
                                    <div className={cls(energy)} onClick={(e) => { e.stopPropagation(); setCfg({ energy_saver: !energy }); }} />
                                </div>
                            </div>
                            <div className={`energy-panel ${energyOpen || energy ? 'open' : ''}`} style={{ display: energy ? 'block' : 'none' }}>
                                <div className="energy-panel-title">{T.energyOptions}</div>
                                <div className="pref-row"><div className="pref-copy"><strong>{T.displayEnabled}</strong><span>{T.displayHint}</span></div>
                                    <div className={cls(display)} onClick={() => setCfg({ display_enabled: !display })} /></div>
                                <div className="pref-row"><div className="pref-copy"><strong>{T.ecoBrightness}</strong><span>{T.ecoBrightnessHint}</span></div>
                                    {seg('eco_brightness', brightness, [[10, '10%'], [30, '30%'], [60, '60%']])}</div>
                                <div className="pref-row"><div className="pref-copy"><strong>{T.ecoRefresh}</strong><span>{T.ecoRefreshHint}</span></div>
                                    {seg('eco_refresh_s', refresh, [[5, '5 s'], [15, '15 s'], [30, '30 s']])}</div>
                                <div className="pref-row"><div className="pref-copy"><strong>{T.ecoSleep}</strong><span>{T.ecoSleepHint}</span></div>
                                    {seg('eco_sleep_s', sleep, [[15, '15 s'], [30, '30 s'], [60, '1 min']])}</div>
                                <div className="pref-row"><div className="pref-copy"><strong>Sensor (s)</strong><span>Ciclo de leitura do sensor</span></div>
                                    {seg('eco_sensor_s', sensorS, [[2, '2 s'], [10, '10 s'], [30, '30 s']])}</div>
                                <div className="pref-row"><div className="pref-copy"><strong>Só AP</strong><span>Desliga o Wi-Fi e fica só no AP</span></div>
                                    <div className={cls(apOnly)} onClick={() => setCfg({ eco_ap_only: !apOnly })} /></div>
                                <div className="pref-row"><div className="pref-copy"><strong>Interface simples</strong><span>Só AQI, temperatura e umidade</span></div>
                                    <div className={cls(simple)} onClick={() => setCfg({ eco_simple: !simple })} /></div>
                            </div>
                        </div>
                        <div className="cd"><div className="ct">{T.cloudTitle}</div>
                            <div className="sw-c"><span>{T.cloudSendHint}</span><div className={cls(true)} /></div>
                            <div className="cfg-row" style={{ cursor: 'pointer' }} onClick={() => setClOpen(true)}>
                                <label>{T.interval}</label><span className="cfg-val">{cfg.interval || 10} s</span>
                            </div>
                        </div>
                        <div className="cd">
                            <div className="ct">{T.cloudTitle}</div>
                            <div className="wi">
                                <div className="wr"><span className="wrl">{T.publicMap || 'Mapa público'}</span>
                                    <div className={cls(data.public !== false)} onClick={() => setCfg({ public: data.public === false })} /></div>
                            </div>
                        </div>
                    </div>
                )}

                <div className="ft">EcoBreath Merged v2.0 — ENS160 + AHT21</div>
                {msg && <div className="ld">{msg}</div>}
            </div>

            {pwOpen && (
                <div className="modal show">
                    <div className="mc">
                        <div className="mt">{wifiSel}</div>
                        <input className="mi" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={T.password || 'Senha da rede'} />
                        <div className="mbs">
                            <div className="mbb x" onClick={() => setPwOpen(false)}>{T.cancel || 'Cancelar'}</div>
                            <div className="mbb ok" onClick={connectTo}>{T.connect || 'Conectar'}</div>
                        </div>
                    </div>
                </div>
            )}

            {clOpen && (
                <div className="modal show">
                    <div className="mc">
                        <div className="mt">Cloud Sync</div>
                        <input className="mi" type="number" min="10" max="600" value={clInterval} onChange={(e) => setClInterval(e.target.value)} placeholder="Intervalo (s)" />
                        <div className="mbs">
                            <div className="mbb x" onClick={() => setClOpen(false)}>{T.cancel || 'Cancelar'}</div>
                            <div className="mbb ok" onClick={() => { setCfg({ interval: parseInt(clInterval, 10) || 10 }); setClOpen(false); }}>Salvar</div>
                        </div>
                    </div>
                </div>
            )}

            <div className="dp-footer-remove">
                <button className="dcb" onClick={() => { if (window.confirm('Remover este protótipo da sua conta?')) { docRef.update({ uids: [], usersData: [] }).then(() => navigate('/home')); } }}>Remover da conta</button>
            </div>
        </div>
    );
}
