import React, { useCallback, useEffect, useRef, useState } from 'react';
import { auth, db } from '../firebase/firebase.jsx';
import { t } from '../../utils/i18n';
import { ACTION, RULE_ACTIONS, isTriggered } from '../../utils/sceneRules';
import { FiBell, FiAlertTriangle, FiX } from 'react-icons/fi';
import './sceneMonitor.css';

const MAX_ALERTS = 5;
const NOTIFICATION_MS = 8000;
const API_URL = 'https://us-central1-projectairguard.cloudfunctions.net';

// Manda o comando "alert" para a placa. Ela pisca em vermelho até o usuário apertar HOME.
async function sendDeviceAlert(deviceId) {
  const user = auth.currentUser;
  if (!user) throw new Error('login');
  const token = await user.getIdToken();
  const r = await fetch(`${API_URL}/deviceCommand`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ device_id: deviceId, type: 'alert' }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

// Faz um GET no webhook com os dados da condition na query string.
function callWebhook(fn, value, deviceName) {
  let url;
  try {
    url = new URL(fn.webhookUrl);
  } catch (err) {
    console.error('URL de webhook inválida:', err);
    return;
  }
  url.searchParams.set('function', fn.name || '');
  url.searchParams.set('device', deviceName || '');
  url.searchParams.set('aqi', String(value));
  url.searchParams.set('operator', fn.operator || '');
  url.searchParams.set('threshold', String(fn.threshold ?? ''));
  url.searchParams.set('time', new Date().toISOString());
  // no-cors: o GET sai sem depender de CORS. A resposta do destino não é lida.
  fetch(url.toString(), { method: 'GET', mode: 'no-cors' })
    .catch(err => console.error('Falha ao chamar webhook:', err));
}

function defaultMessage(value, threshold) {
  const relation = value > threshold ? t('aqiAbove') : value < threshold ? t('aqiBelow') : t('aqiEqual');
  return `${t('aqiPrefix')} ${relation} ${threshold}`;
}

// Escuta os dispositivos do usuário logado e dispara as cenas quando a condição ocorre.
// Roda em todas as páginas protegidas, enquanto o app estiver aberto.
export default function SceneMonitor() {
  const [uid, setUid] = useState(null);
  const [devices, setDevices] = useState({});
  const [functions, setFunctions] = useState([]);
  const [alerts, setAlerts] = useState([]);
  // true enquanto a condição de uma cena estiver verdadeira (evita disparo repetido)
  const armed = useRef({});

  useEffect(() => auth.onAuthStateChanged(u => setUid(u ? u.uid : null)), []);

  useEffect(() => {
    if (!uid) { setDevices({}); return undefined; }
    return db.collection('devices')
      .where('uids', 'array-contains', uid)
      .onSnapshot(snapshot => {
        const map = {};
        snapshot.docs.forEach(doc => {
          const data = doc.data();
          const me = (data.usersData || []).find(u => u.uid === uid);
          if (me) map[doc.id] = { name: me.name, aqi: data.aqi ?? null };
        });
        setDevices(map);
      });
  }, [uid]);

  const deviceKey = Object.keys(devices).sort().join(',');

  useEffect(() => {
    const ids = deviceKey ? deviceKey.split(',') : [];
    if (ids.length === 0) { setFunctions([]); return undefined; }
    return db.collection('functions')
      .where('device', 'in', ids.slice(0, 10))
      .onSnapshot(snapshot => {
        setFunctions(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      });
  }, [deviceKey]);

  useEffect(() => {
    const pushAlert = (item) => setAlerts(prev => [item, ...prev].slice(0, MAX_ALERTS));

    const notify = (fn, device, value) => {
      const deviceName = device?.name || fn.device;
      if (fn.action === ACTION.WEBHOOK) {
        if (fn.webhookUrl) callWebhook(fn, value, deviceName);
        return;
      }
      const isAlert = fn.action === ACTION.ALERT;
      if (isAlert) {
        sendDeviceAlert(fn.device).catch(err => console.error('Falha ao enviar alerta para a placa:', err));
      }
      pushAlert({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        kind: isAlert ? 'alert' : 'notification',
        title: isAlert ? t('alertEmergencyTitle') : t('notificationTitle'),
        body: fn.message || defaultMessage(value, fn.threshold),
        time: new Date().toLocaleTimeString(),
      });
    };

    functions.forEach(fn => {
      if (!fn.state || !RULE_ACTIONS.includes(fn.action)) {
        armed.current[fn.id] = false;
        return;
      }
      const device = devices[fn.device];
      const value = device?.aqi ?? null;
      if (!isTriggered(value, fn.operator, fn.threshold)) {
        armed.current[fn.id] = false;
        return;
      }
      if (armed.current[fn.id]) return;
      armed.current[fn.id] = true;
      notify(fn, device, value);
    });
  }, [functions, devices]);

  const dismiss = useCallback(id => setAlerts(prev => prev.filter(a => a.id !== id)), []);

  if (alerts.length === 0) return null;

  return (
    <div className="sceneAlerts" aria-live="assertive">
      {alerts.map(a => (
        <AlertItem key={a.id} alert={a} onClose={dismiss} />
      ))}
    </div>
  );
}

function AlertItem({ alert, onClose }) {
  useEffect(() => {
    if (alert.kind !== 'notification') return undefined;
    const timer = setTimeout(() => onClose(alert.id), NOTIFICATION_MS);
    return () => clearTimeout(timer);
  }, [alert.id, alert.kind, onClose]);

  const Icon = alert.kind === 'alert' ? FiAlertTriangle : FiBell;

  return (
    <div className={`sceneAlert sceneAlert--${alert.kind}`} role="alert">
      <Icon className="sceneAlertIcon" size={22} />
      <div className="sceneAlertBody">
        <strong>{alert.title}</strong>
        <span>{alert.body}</span>
        <small>{alert.time}</small>
      </div>
      <button className="sceneAlertClose" onClick={() => onClose(alert.id)} aria-label={t('close')}>
        <FiX size={18} />
      </button>
    </div>
  );
}
