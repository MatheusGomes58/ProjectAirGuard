import React, { useEffect, useMemo, useState } from 'react';
import { auth, db, API_BASE } from '../firebase';
import '../styles/app.css';

// ── Faixas iguais às da telinha do protótipo (display_core.py) ──────────────
const LV = ['Ótimo', 'Bom', 'Moderado', 'Ruim', 'Péssimo'];
const LV_COLOR = ['#00C853', '#66BB6A', '#FFD740', '#FFA726', '#FF5252'];
const level = (v, cuts) => 1 + cuts.filter((c) => v >= c).length;
const AQI_NAMES = ['Excelente', 'Bom', 'Moderado', 'Ruim', 'Péssimo'];

const METRICS = [
  { key: 'aqi', label: 'Qualidade do ar', unit: 'AQI', lvl: (v) => v, name: (l) => AQI_NAMES[l - 1] },
  { key: 'eco2', label: 'eCO₂', unit: 'ppm', lvl: (v) => level(v, [600, 800, 1000, 1500]), name: (l) => LV[l - 1] },
  { key: 'tvoc', label: 'TVOC', unit: 'ppb', lvl: (v) => level(v, [65, 220, 660, 2200]), name: (l) => LV[l - 1] },
  {
    key: 'temperature', label: 'Temperatura', unit: '°C', fmt: (v) => v.toFixed(1),
    lvl: (v) => [3, 4, 5, 4, 2][level(v, [16, 20, 26, 30]) - 1],
    name: (_, v) => ['Frio', 'Fresco', 'Confortável', 'Quente', 'Muito quente'][level(v, [16, 20, 26, 30]) - 1],
    color: (v) => ['#42A5F5', '#66BB6A', '#00C853', '#FFA726', '#FF5252'][level(v, [16, 20, 26, 30]) - 1],
  },
  {
    key: 'humidity', label: 'Umidade', unit: '%', fmt: (v) => Math.round(v),
    lvl: (v) => [2, 4, 5, 4, 2][level(v, [30, 40, 60, 70]) - 1],
    name: (_, v) => ['Muito seco', 'Seco', 'Ideal', 'Úmido', 'Muito úmido'][level(v, [30, 40, 60, 70]) - 1],
    color: (v) => ['#FFA726', '#FFD740', '#00C853', '#42A5F5', '#42A5F5'][level(v, [30, 40, 60, 70]) - 1],
  },
  {
    key: 'battery_pct', label: 'Bateria', unit: '%',
    lvl: (v) => (v <= 0 ? 0 : 1 + Math.min(4, Math.floor(v / 20))),
    name: (l) => ['Crítica', 'Baixa', 'Média', 'Boa', 'Cheia'][Math.max(0, l - 1)],
    color: (v) => (v <= 20 ? '#FF5252' : v < 50 ? '#FFA726' : '#00C853'),
  },
];

// Anel de 5 segmentos, como na telinha redonda do protótipo
function Gauge({ m, value }) {
  const has = value !== null && value !== undefined;
  const lvl = has ? m.lvl(value) : 0;
  const color = has ? (m.color ? m.color(value) : LV_COLOR[Math.max(1, lvl) - 1]) : 'var(--muted)';
  const segs = [];
  const r = 52, cx = 60, cy = 60, seg = 50, gap = 6, start = 145;
  for (let i = 0; i < 5; i++) {
    const a0 = ((start + i * seg + gap / 2) * Math.PI) / 180;
    const a1 = ((start + i * seg + seg - gap / 2) * Math.PI) / 180;
    const p = (a) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
    segs.push(
      <path key={i} d={`M ${p(a0)} A ${r} ${r} 0 0 1 ${p(a1)}`}
        stroke={i < lvl ? color : 'var(--ring)'} strokeWidth="9" fill="none" strokeLinecap="round" />,
    );
  }
  return (
    <div className="gauge">
      <svg viewBox="0 0 120 120" aria-hidden="true">{segs}</svg>
      <div className="gauge-center">
        <span className="gauge-value" style={{ color }}>{has ? (m.fmt ? m.fmt(value) : value) : '--'}</span>
        <span className="gauge-unit">{m.unit}</span>
      </div>
      <div className="gauge-label">{m.label}</div>
      <div className="gauge-status" style={{ color }}>{has ? m.name(lvl, value) : 'Sem dados'}</div>
    </div>
  );
}

const ago = (iso) => {
  if (!iso) return 'nunca';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `há ${s} s`;
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  return new Date(iso).toLocaleString();
};

function Login() {
  const [email, setEmail] = useState('');
  const [pwd, setPwd] = useState('');
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    try { await auth.signInWithEmailAndPassword(email, pwd); } catch (x) { setErr('E-mail ou senha inválidos.'); }
  };
  return (
    <form className="card login" onSubmit={submit}>
      <h2>Entrar</h2>
      <p className="muted">Use a mesma conta do app EcoBreath para ver e configurar seus dispositivos.</p>
      <input type="email" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" placeholder="Senha" value={pwd} onChange={(e) => setPwd(e.target.value)} required />
      {err && <p className="error">{err}</p>}
      <button className="btn primary" type="submit">Entrar</button>
    </form>
  );
}

// ── Configuração remota (app → protótipo) ────────────────────────────────────
function DeviceConfig({ device, user }) {
  const cfg = device.device_config || {};
  const prefs = device.device_prefs || {};
  const [saving, setSaving] = useState('');
  const send = async (patch) => {
    setSaving('Enviando…');
    try {
      const token = await user.getIdToken();
      const r = await fetch(`${API_BASE}/deviceConfig`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ device_id: device.code, ...patch }),
      });
      const out = await r.json().catch(() => ({}));
      setSaving(r.ok ? 'Salvo. O protótipo aplica no próximo envio.' : `Erro: ${out.error || r.status}`);
    } catch (e) { setSaving(`Erro de rede: ${e.message}`); }
  };
  const want = (k, d) => (cfg[k] !== undefined ? cfg[k] : prefs[k] !== undefined ? prefs[k] : d);
  const pending = ['theme', 'language', 'energy_saver', 'display_enabled']
    .some((k) => cfg[k] !== undefined && prefs[k] !== undefined && cfg[k] !== prefs[k]);

  return (
    <section className="card">
      <h3 className="card-title">Telinha do protótipo</h3>
      <div className="seg-row">
        <span>Tema</span>
        <div className="seg">
          {[['dark', 'Escuro'], ['light', 'Claro']].map(([v, l]) => (
            <button key={v} className={want('theme', 'dark') === v ? 'on' : ''} onClick={() => send({ theme: v })}>{l}</button>
          ))}
        </div>
      </div>
      <div className="seg-row">
        <span>Idioma</span>
        <div className="seg">
          {[['pt', 'PT'], ['en', 'EN'], ['es', 'ES']].map(([v, l]) => (
            <button key={v} className={want('language', 'pt') === v ? 'on' : ''} onClick={() => send({ language: v })}>{l}</button>
          ))}
        </div>
      </div>
      <label className="switch-row">
        <span>Economia de energia<small>Fundo preto, sem cores, brilho baixo e tela apaga após 15 s</small></span>
        <input type="checkbox" checked={!!want('energy_saver', false)} onChange={(e) => send({ energy_saver: e.target.checked })} />
      </label>
      <label className="switch-row">
        <span>Tela ligada<small>Desligada, o botão HOME acende</small></span>
        <input type="checkbox" checked={!!want('display_enabled', true)} onChange={(e) => send({ display_enabled: e.target.checked })} />
      </label>
      <div className="seg-row">
        <span>Envio para a nuvem</span>
        <select value={cfg.interval || 60} onChange={(e) => send({ interval: Number(e.target.value) })}>
          {[30, 60, 120, 300, 600].map((s) => <option key={s} value={s}>a cada {s < 60 ? `${s} s` : `${s / 60} min`}</option>)}
        </select>
      </div>
      <p className="muted small">
        {pending ? '⏳ Aguardando o protótipo aplicar a mudança.' : prefs.reported_at ? `✓ Protótipo sincronizado (${ago(prefs.reported_at)}).` : 'O protótipo ainda não informou as preferências.'}
        {saving && <><br />{saving}</>}
      </p>
    </section>
  );
}

// ── Rede do protótipo + desconectar Wi-Fi (app → protótipo) ─────────────────
const MODE_LABEL = {
  wifi: ['Só Wi-Fi', 'Internet OK, Access Point desligado'],
  hybrid: ['Wi-Fi + AP', 'Conectado; o AP desliga quando a internet responder'],
  ap: ['Modo AP', 'Rede EcoBreath-AP ligada (192.168.4.1)'],
  offline: ['Sem rede', 'Sem Wi-Fi e sem AP'],
};

function DeviceNetwork({ device, user }) {
  const net = device.device_network;
  const cmd = device.device_command;
  const [msg, setMsg] = useState('');
  const pending = cmd && cmd.type === 'wifi_disconnect' && !cmd.done_at;
  const disconnect = async () => {
    if (!window.confirm('Desconectar o protótipo do Wi-Fi?\n\nEle esquece a rede e volta a criar a rede "EcoBreath-AP". Para reconectar, entre nessa rede e abra http://192.168.4.1.')) return;
    setMsg('Enviando…');
    try {
      const token = await user.getIdToken();
      const r = await fetch(`${API_BASE}/deviceCommand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ device_id: device.code, type: 'wifi_disconnect' }),
      });
      const out = await r.json().catch(() => ({}));
      setMsg(r.ok ? 'Pedido enviado. O protótipo desconecta no próximo envio para a nuvem.' : `Erro: ${out.error || r.status}`);
    } catch (e) { setMsg(`Erro de rede: ${e.message}`); }
  };
  const [title, desc] = MODE_LABEL[net?.mode] || ['—', 'O protótipo ainda não informou a rede.'];
  return (
    <section className="card">
      <h3 className="card-title">Rede do protótipo</h3>
      <div className="net-row">
        <span className={`badge ${net?.mode === 'wifi' ? 'ok' : net?.mode === 'hybrid' ? 'warn' : 'off'}`}>{title}</span>
        <span className="muted small">{desc}</span>
      </div>
      {net?.ssid && (
        <p className="small">
          Wi-Fi <b>{net.ssid}</b>{net.ip ? ` · ${net.ip}` : ''}{net.rssi != null ? ` · ${net.rssi} dBm` : ''}
          {' · '}internet {net.internet ? '✓' : '✗'}
        </p>
      )}
      <button className="btn danger" onClick={disconnect} disabled={pending || net?.mode === 'ap'}>
        {pending ? 'Desconexão pendente…' : 'Desconectar Wi-Fi'}
      </button>
      <p className="muted small">
        {pending && `Pedido de ${ago(cmd.created_at)}; aguardando o protótipo.`}
        {cmd?.done_at && !pending && `Última desconexão concluída ${ago(cmd.done_at)}.`}
        {msg && <><br />{msg}</>}
      </p>
    </section>
  );
}

// ── Documentação da API ──────────────────────────────────────────────────────
function Docs({ code }) {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const [res, setRes] = useState('');
  const tryIt = async () => {
    setRes('…');
    const r = await fetch(`${API_BASE}/deviceData?device_id=${encodeURIComponent(code)}&limit=3`);
    setRes(JSON.stringify(await r.json(), null, 2));
  };
  return (
    <section className="card">
      <h3 className="card-title">API REST</h3>
      <div className="endpoint"><span className="method get">GET</span>
        <div><code>{origin}{API_BASE}/deviceData?device_id={code}&amp;limit=50</code>
          <p className="muted small">Última leitura, histórico, config enviada, preferências e rede da placa, último comando. Público.</p></div></div>
      <div className="endpoint"><span className="method post">POST</span>
        <div><code>{origin}{API_BASE}/ingest</code>
          <p className="muted small">Usado pelo protótipo. Header <code>X-Device-Key</code>. Corpo: device_id, temperature, humidity, aqi, tvoc, eco2, battery_volt, battery_pct, fw, prefs. Responde com a config do app.</p></div></div>
      <div className="endpoint"><span className="method post">POST</span>
        <div><code>{origin}{API_BASE}/deviceConfig</code>
          <p className="muted small">Usuário logado (<code>Authorization: Bearer &lt;ID token&gt;</code>). Corpo: device_id + theme, language, energy_saver, display_enabled, interval.</p></div></div>
      <div className="endpoint"><span className="method post">POST</span>
        <div><code>{origin}{API_BASE}/deviceCommand</code>
          <p className="muted small">Usuário logado. Corpo: <code>{'{"device_id":"' + code + '","type":"wifi_disconnect"}'}</code>. A placa desconecta, esquece a rede e liga o AP no próximo envio; a confirmação aparece em <code>command.done_at</code>.</p></div></div>
      <button className="btn" onClick={tryIt}>Testar GET deviceData</button>
      {res && <pre className="result">{res}</pre>}
    </section>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [devices, setDevices] = useState([]);
  const [sel, setSel] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => auth.onAuthStateChanged(setUser), []);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 10000); return () => clearInterval(t); }, []);

  // dispositivos do usuário em tempo real (mesma consulta do app)
  useEffect(() => {
    if (!user) { setDevices([]); return undefined; }
    return db.collection('devices').where('uids', 'array-contains', user.uid).onSnapshot((snap) => {
      const list = snap.docs.map((d) => {
        const x = d.data();
        const mine = (x.usersData || []).find((u) => u.uid === user.uid);
        return { id: d.id, ...x, label: mine?.name || x.name || x.code || d.id };
      });
      setDevices(list);
      setSel((s) => s || list.find((d) => d.last_seen)?.id || list[0]?.id || '');
    });
  }, [user]);

  const device = useMemo(() => devices.find((d) => d.id === sel), [devices, sel]);
  const online = device?.last_seen && Date.now() - new Date(device.last_seen).getTime() < 5 * 60 * 1000;

  return (
    <div className="page">
      <header className="top">
        <div className="brand"><span className="dot" />EcoBreath <b>API</b></div>
        {user && <button className="btn ghost" onClick={() => auth.signOut()}>Sair</button>}
      </header>

      {user === undefined && <p className="muted center">Carregando…</p>}
      {user === null && <Login />}

      {user && (
        <>
          <div className="device-bar">
            <select value={sel} onChange={(e) => setSel(e.target.value)}>
              {devices.length === 0 && <option value="">Nenhum dispositivo cadastrado</option>}
              {devices.map((d) => <option key={d.id} value={d.id}>{d.label} · {d.code}</option>)}
            </select>
            {device && (
              <span className={`badge ${online ? 'ok' : 'off'}`} title={device.last_seen || ''}>
                {online ? 'Online' : 'Offline'} · {ago(device.last_seen)}{tick ? '' : ''}
              </span>
            )}
          </div>

          {device && (
            <>
              <section className="gauges">
                {METRICS.map((m) => <Gauge key={m.key} m={m} value={device[m.key] ?? null} />)}
              </section>
              <p className="muted small center">
                Firmware {device.fw || '—'} · bateria {device.battery_volt != null ? `${device.battery_volt.toFixed(2)} V` : '—'}
              </p>
              <div className="cols">
                <div className="stack">
                  <DeviceConfig device={device} user={user} />
                  <DeviceNetwork device={device} user={user} />
                </div>
                <Docs code={device.code} />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
