import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { db, auth } from '../components/firebase/firebase.jsx';
import { useLocale, LANGUAGES } from '../context/LocaleContext.jsx';
import slidePt from '../data/strings/slides/pt.json';
import slideEn from '../data/strings/slides/en.json';
import slideEs from '../data/strings/slides/es.json';
import { LAYOUTS, EditCtx, StylesCtx, T, getIn, setIn } from '../components/slideEditor/slideLayouts.jsx';
import { EditToolbar, Filmstrip, PropsPanel, StylePanel } from '../components/slideEditor/SlideEditor.jsx';
import IconPicker from '../components/slideEditor/IconPicker.jsx';
import MediaPicker from '../components/slideEditor/MediaPicker.jsx';
import { ensureFonts, usesCustomFont } from '../components/slideEditor/boxStyle.js';
import '../css/slideshow.css';

const SlideBullets = LAYOUTS.bullets;
const slideDicts = { pt: slidePt, en: slideEn, es: slideEs };
const FS = { col: 'slides', doc: 'current' };
// Senha do apresentador e da edição. Fica no código do front-end: serve como trava
// de uso, não como segurança (quem abrir o bundle consegue ler).
const PRESENTER_PASSWORD = 'eco2024';
const LOCALES = ['pt', 'en', 'es'];
// Propriedades visuais copiadas para o slide de mesmo id nos outros idiomas. Os textos não são copiados.
const SHARED_KEYS = ['layout', 'styles', 'background', 'media', 'icon', 'photos', 'hidden'];
const newSlideId = () => `slide-${Date.now().toString(36)}`;



// ─────────────────────────────────────────────────────────────
// WHITEBOARD (LOUSA) — Desenho livre + texto, salvo no Firebase
// ─────────────────────────────────────────────────────────────
const Whiteboard = ({ visible, onClose, isPresenter }) => {
  const canvasRef = useRef(null);
  const [drawing, setDrawing] = useState(false);
  const [tool, setTool] = useState('pen'); // pen | line | eraser | text
  const [color, setColor] = useState('#10b981');
  const [lineWidth, setLineWidth] = useState(3);
  const [fontSize, setFontSize] = useState(24);
  const [textInput, setTextInput] = useState('');
  const [textPos, setTextPos] = useState(null);
  const textInputRef = useRef(null);
  const startPos = useRef(null);
  const snapshot = useRef(null);

  useEffect(() => {
    if (!visible || !canvasRef.current) return;
    const canvas = canvasRef.current;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    // Load initial image
    db.collection('whiteboard').doc('canvas').get().then(snap => {
      if (snap.exists && snap.data().image) {
        const img = new Image();
        img.onload = () => canvas.getContext('2d').drawImage(img, 0, 0);
        img.src = snap.data().image;
      }
    });
    // Screen mode: listen for realtime updates
    if (!isPresenter) {
      const unsub = db.collection('whiteboard').doc('canvas').onSnapshot(snap => {
        if (snap.exists && snap.data().image) {
          const img = new Image();
          img.onload = () => {
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
          };
          img.src = snap.data().image;
        }
      });
      return () => unsub();
    }
  }, [visible, isPresenter]);

  const saveToFirebase = useCallback(() => {
    if (!canvasRef.current) return;
    const image = canvasRef.current.toDataURL('image/png');
    db.collection('whiteboard').doc('canvas').set({ image, updatedAt: Date.now() });
  }, []);

  const getPos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const touch = e.touches ? e.touches[0] : e;
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  };

  const commitText = useCallback(() => {
    if (!textInput || !textPos || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    ctx.font = `${fontSize}px Inter, sans-serif`;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';
    ctx.fillText(textInput, textPos.x, textPos.y);
    setTextInput('');
    setTextPos(null);
    saveToFirebase();
  }, [textInput, textPos, fontSize, color, saveToFirebase]);

  const startDraw = (e) => {
    if (tool === 'text') {
      if (textPos) commitText();
      const pos = getPos(e);
      setTextPos(pos);
      setTextInput('');
      setTimeout(() => textInputRef.current?.focus(), 50);
      return;
    }
    const ctx = canvasRef.current.getContext('2d');
    const pos = getPos(e);
    setDrawing(true);
    startPos.current = pos;
    if (tool === 'line') {
      snapshot.current = ctx.getImageData(0, 0, canvasRef.current.width, canvasRef.current.height);
    } else {
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
    }
  };

  const draw = (e) => {
    if (!drawing) return;
    const ctx = canvasRef.current.getContext('2d');
    const pos = getPos(e);
    ctx.strokeStyle = tool === 'eraser' ? '#000000' : color;
    ctx.lineWidth = tool === 'eraser' ? 20 : lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (tool === 'line') {
      ctx.putImageData(snapshot.current, 0, 0);
      ctx.beginPath();
      ctx.moveTo(startPos.current.x, startPos.current.y);
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
    } else {
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
    }
  };

  const endDraw = () => {
    if (!drawing) return;
    setDrawing(false);
    saveToFirebase();
  };

  const clearCanvas = () => {
    const ctx = canvasRef.current.getContext('2d');
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    saveToFirebase();
  };

  const handleTextKeyDown = (e) => {
    if (e.key === 'Enter') { commitText(); }
    if (e.key === 'Escape') { setTextInput(''); setTextPos(null); }
  };

  if (!visible) return null;

  return (
    <div className="sl-whiteboard-overlay">
      {isPresenter && (
        <div className="sl-wb-toolbar">
          <button className={`sl-wb-btn ${tool === 'pen' ? 'active' : ''}`} onClick={() => setTool('pen')} title="Caneta"><i className="fas fa-pen" /></button>
          <button className={`sl-wb-btn ${tool === 'line' ? 'active' : ''}`} onClick={() => setTool('line')} title="Linha reta"><i className="fas fa-minus" /></button>
          <button className={`sl-wb-btn ${tool === 'text' ? 'active' : ''}`} onClick={() => setTool('text')} title="Texto"><i className="fas fa-font" /></button>
          <button className={`sl-wb-btn ${tool === 'eraser' ? 'active' : ''}`} onClick={() => setTool('eraser')} title="Borracha"><i className="fas fa-eraser" /></button>
          <div className="sl-wb-separator" />
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="sl-wb-color" title="Cor" />
          {tool !== 'text' && <input type="range" min="1" max="12" value={lineWidth} onChange={(e) => setLineWidth(+e.target.value)} className="sl-wb-size" title="Espessura" />}
          {tool === 'text' && <input type="range" min="12" max="72" value={fontSize} onChange={(e) => setFontSize(+e.target.value)} className="sl-wb-size" title="Tamanho da fonte" />}
          {tool === 'text' && <span className="sl-wb-font-label">{fontSize}px</span>}
          <div className="sl-wb-separator" />
          <button className="sl-wb-btn" onClick={clearCanvas} title="Limpar tudo"><i className="fas fa-trash" /></button>
          <button className="sl-wb-btn sl-wb-close" onClick={() => { if (textPos) commitText(); onClose(); }} title="Fechar"><i className="fas fa-xmark" /></button>
        </div>
      )}
      <div className="sl-wb-canvas-wrap">
        <canvas
          ref={canvasRef}
          className="sl-wb-canvas"
          {...(isPresenter ? { onMouseDown: startDraw, onMouseMove: draw, onMouseUp: endDraw, onMouseLeave: endDraw, onTouchStart: startDraw, onTouchMove: draw, onTouchEnd: endDraw } : {})}
          style={isPresenter ? { cursor: 'crosshair' } : { cursor: 'default' }}
        />
        {textPos && (
          <input
            ref={textInputRef}
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            onKeyDown={handleTextKeyDown}
            onBlur={commitText}
            className="sl-wb-text-input"
            style={{
              left: textPos.x,
              top: textPos.y,
              fontSize: `${fontSize}px`,
              color: color,
            }}
            placeholder="Digite..."
          />
        )}
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────
// ANNOTATION OVERLAY — Desenhar sobre os slides (sync via Firebase)
// ─────────────────────────────────────────────────────────────
const AnnotationOverlay = ({ visible, isPresenter, slideIndex }) => {
  const canvasRef = useRef(null);
  const [drawing, setDrawing] = useState(false);
  const [tool, setTool] = useState('pen'); // pen | eraser
  const [color, setColor] = useState('#ef4444');
  const penWidth = 3;
  const eraserWidth = 24;

  useEffect(() => {
    if (!canvasRef.current) return;
    const canvas = canvasRef.current;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    db.collection('annotations').doc(`slide-${slideIndex}`).get().then(snap => {
      if (snap.exists && snap.data().image) {
        const img = new Image();
        img.onload = () => canvas.getContext('2d').drawImage(img, 0, 0);
        img.src = snap.data().image;
      }
    });
    if (!isPresenter) {
      const unsub = db.collection('annotations').doc(`slide-${slideIndex}`).onSnapshot(snap => {
        if (snap.exists && snap.data().image) {
          const img = new Image();
          img.onload = () => {
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
          };
          img.src = snap.data().image;
        } else {
          canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
        }
      });
      return () => unsub();
    }
  }, [visible, slideIndex, isPresenter]);

  const saveAnnotation = useCallback(() => {
    if (!canvasRef.current || !isPresenter) return;
    const image = canvasRef.current.toDataURL('image/png');
    db.collection('annotations').doc(`slide-${slideIndex}`).set({ image, updatedAt: Date.now() });
  }, [slideIndex, isPresenter]);

  const clearAnnotation = () => {
    if (!canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    db.collection('annotations').doc(`slide-${slideIndex}`).delete();
  };

  const getPos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const touch = e.touches ? e.touches[0] : e;
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  };

  const startDraw = (e) => {
    if (!isPresenter) return;
    setDrawing(true);
    const ctx = canvasRef.current.getContext('2d');
    const pos = getPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  };

  const draw = (e) => {
    if (!drawing || !isPresenter) return;
    const ctx = canvasRef.current.getContext('2d');
    const pos = getPos(e);
    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = eraserWidth;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = color;
      ctx.lineWidth = penWidth;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  };

  const endDraw = () => {
    if (!drawing) return;
    setDrawing(false);
    if (canvasRef.current) canvasRef.current.getContext('2d').globalCompositeOperation = 'source-over';
    saveAnnotation();
  };

  if (!visible) return null;

  return (
    <>
      <canvas
        ref={canvasRef}
        className="sl-annotation-canvas"
        {...(isPresenter ? { onMouseDown: startDraw, onMouseMove: draw, onMouseUp: endDraw, onMouseLeave: endDraw, onTouchStart: startDraw, onTouchMove: draw, onTouchEnd: endDraw } : {})}
        style={{ cursor: isPresenter ? (tool === 'eraser' ? 'cell' : 'crosshair') : 'default', pointerEvents: isPresenter ? 'auto' : 'none' }}
      />
      {isPresenter && (
        <div className="sl-annot-toolbar">
          <button className={`sl-wb-btn ${tool === 'pen' ? 'active' : ''}`} onClick={() => setTool('pen')} title="Caneta"><i className="fas fa-pen" /></button>
          <button className={`sl-wb-btn ${tool === 'eraser' ? 'active' : ''}`} onClick={() => setTool('eraser')} title="Borracha"><i className="fas fa-eraser" /></button>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="sl-wb-color" title="Cor" />
          <button className="sl-wb-btn" onClick={clearAnnotation} title="Apagar tudo"><i className="fas fa-trash" /></button>
        </div>
      )}
    </>
  );
};

// ─────────────────────────────────────────────────────────────
// MODAL DE ROLE (Tela vs Apresentador)
// ─────────────────────────────────────────────────────────────
const RoleModal = ({ onSelect, onClose, passwordOnly = false, title = 'Senha do Apresentador' }) => {
  const [mode, setMode] = useState(passwordOnly ? 'password' : null); // null | 'password'
  const [pwd, setPwd] = useState('');
  const [error, setError] = useState(false);

  const handlePresenter = () => {
    if (pwd === PRESENTER_PASSWORD) { onSelect('presenter'); }
    else { setError(true); setTimeout(() => setError(false), 1500); }
  };

  return (
    <div className="sl-modal-overlay">
      <div className="sl-modal">
        {!mode ? (
          <>
            <h3>Como deseja participar?</h3>
            <div className="sl-modal-options">
              <button onClick={() => onSelect('screen')} className="sl-modal-opt">
                <i className="fas fa-tv" />
                <span>Tela</span>
                <small>Apenas acompanha</small>
              </button>
              <button onClick={() => setMode('password')} className="sl-modal-opt">
                <i className="fas fa-wand-magic-sparkles" />
                <span>Apresentador</span>
                <small>Controla os slides</small>
              </button>
            </div>
            <button className="sl-modal-cancel" onClick={onClose}>Cancelar</button>
          </>
        ) : (
          <>
            <h3>{title}</h3>
            <input
              type="password"
              value={pwd}
              onChange={(e) => setPwd(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handlePresenter()}
              placeholder="Digite a senha..."
              className={`sl-modal-input ${error ? 'error' : ''}`}
              autoFocus
            />
            <div className="sl-modal-actions">
              <button onClick={() => (passwordOnly ? onClose() : setMode(null))} className="sl-modal-cancel">{passwordOnly ? 'Cancelar' : 'Voltar'}</button>
              <button onClick={handlePresenter} className="sl-modal-confirm">Entrar</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

// Grava `next` no idioma de origem e copia as propriedades visuais do slide editado
// para o slide de mesmo id nos outros idiomas.
// Só espelha se o slide de destino tem o mesmo id e o mesmo layout que o original antes da edição.
const mirrorInto = (map, srcLocale, slideObj, next, prevLayout = slideObj.layout) => {
  const out = { ...map, [srcLocale]: next };
  LOCALES.forEach((l) => {
    if (l === srcLocale) return;
    const base = map[l] || slideDicts[l];
    const i = base.findIndex((x) => x.id === slideObj.id && x.layout === prevLayout);
    if (i < 0) return;
    const t = { ...base[i] };
    SHARED_KEYS.forEach((k) => { if (slideObj[k] === undefined) delete t[k]; else t[k] = slideObj[k]; });
    out[l] = base.map((x, j) => (j === i ? t : x));
  });
  return out;
};

// ─────────────────────────────────────────────────────────────
// COMPONENTE PRINCIPAL
// ─────────────────────────────────────────────────────────────
const Slideshow = () => {
  const { locale, setLocale } = useLocale();
  const navigate = useNavigate();

  // Cópia editável por idioma (parte dos JSONs importados; Salvar grava no arquivo)
  const [edited, setEdited] = useState({});
  const [dirty, setDirty] = useState({});
  const [editing, setEditing] = useState(false);
  const [editUnlocked, setEditUnlocked] = useState(false);
  const [showEditAuth, setShowEditAuth] = useState(false);
  const [showProps, setShowProps] = useState(false);
  const [mediaTarget, setMediaTarget] = useState(null); // { path, kind, value } da foto/mídia sendo trocada
  const [iconTarget, setIconTarget] = useState(null); // { path, value } do ícone sendo trocado no slide
  const [selected, setSelected] = useState(null); // elemento selecionado no slide (para estilo/posição)
  const [editStatus, setEditStatus] = useState('');
  const [history, setHistory] = useState([]); // pilha de desfazer: { locale, slides }
  const slides = edited[locale] || slideDicts[locale] || slidePt;
  const canEdit = import.meta.env.DEV;

  const allSlides = { pt: edited.pt || slidePt, en: edited.en || slideEn, es: edited.es || slideEs };

  // `mirror` = { slide, prevLayout }: quando informado, copia as propriedades visuais para os outros idiomas
  const updateSlides = useCallback((next, mirror) => {
    setHistory((h) => [...h.slice(-49), allSlides]);
    setEdited((e) => (mirror ? mirrorInto({ ...allSlides, ...e }, locale, mirror.slide, next, mirror.prevLayout) : { ...e, [locale]: next }));
    setDirty((d) => (mirror ? { pt: true, en: true, es: true } : { ...d, [locale]: true }));
    setEditStatus('');
  }, [locale, allSlides]);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (!h.length) return h;
      setEdited(h[h.length - 1]);
      setDirty({ pt: true, en: true, es: true });
      return h.slice(0, -1);
    });
  }, []);

  const saveSlides = useCallback(async () => {
    const targets = LOCALES.filter((l) => dirty[l] || l === locale);
    try {
      for (const l of targets) {
        const res = await fetch(`/__slides/save/${l}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(allSlides[l]),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      }
      setDirty({ pt: false, en: false, es: false });
      setEditStatus(`Salvo em ${targets.map((l) => `${l}.json`).join(', ')}`);
    } catch (err) {
      setEditStatus(`Erro ao salvar: ${err.message}. O salvamento só funciona com "npm run dev".`);
    }
  }, [locale, dirty, allSlides]);

  const [current, setCurrent] = useState(0);
  const [isAuth, setIsAuth] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [sync, setSync] = useState(false);
  const [role, setRole] = useState(null); // null | 'screen' | 'presenter'
  const [showRoleModal, setShowRoleModal] = useState(false);
  const [blackout, setBlackout] = useState(false);
  const [showWhiteboard, setShowWhiteboard] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [hiddenSlides, setHiddenSlides] = useState(new Set());
  const [showPreview, setShowPreview] = useState(true);
  const [animDir, setAnimDir] = useState('next');
  const [animKey, setAnimKey] = useState(0);
  const [langOpen, setLangOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [printing, setPrinting] = useState(false);

  // Exportar PDF: renderiza todos os slides do idioma atual em páginas 16:9 e abre a impressão
  // do navegador (escolha "Salvar como PDF"). Ocultos pelo apresentador também entram.
  useEffect(() => {
    if (!printing) return undefined;
    const done = () => { document.body.classList.remove('sl-printing'); setPrinting(false); };
    document.body.classList.add('sl-printing');
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 800); // tempo para imagens carregarem
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); document.body.classList.remove('sl-printing'); };
  }, [printing]);

  const syncRef = useRef(sync);
  const localeRef = useRef(locale);
  const roleRef = useRef(role);

  useEffect(() => { syncRef.current = sync; }, [sync]);
  useEffect(() => { localeRef.current = locale; }, [locale]);
  useEffect(() => { roleRef.current = role; }, [role]);

  const canControl = !sync || role === 'presenter';

  useEffect(() => auth.onAuthStateChanged((u) => setIsAuth(!!u)), []);

  // Firebase sync listener
  useEffect(() => {
    const ref = db.collection(FS.col).doc(FS.doc);
    return ref.onSnapshot((snap) => {
      if (snap.exists) {
        const data = snap.data();
        if (syncRef.current) {
          if (typeof data.index === 'number') setCurrent(data.index);
          if (data.locale && data.locale !== localeRef.current) setLocale(data.locale);
          if (data.blackout !== undefined) setBlackout(data.blackout);
          if (data.whiteboardOpen !== undefined && roleRef.current === 'screen') setShowWhiteboard(data.whiteboardOpen);
          if (data.annotating !== undefined && roleRef.current === 'screen') setAnnotating(data.annotating);
        }
      }
    });
  }, [setLocale]);

  const pushState = useCallback((updates) => {
    if (!sync || role !== 'presenter') return;
    db.collection(FS.col).doc(FS.doc).update(updates).catch(() => {
      db.collection(FS.col).doc(FS.doc).set({ index: current, locale: localeRef.current, blackout: false, ...updates }, { merge: true });
    });
  }, [sync, role, current]);

  useEffect(() => {
    if (!sync || role !== 'presenter') return;
    db.collection(FS.col).doc(FS.doc).update({ locale });
  }, [locale, sync, role]);

  // Sync whiteboard & annotation state to Firebase (presenter pushes)
  useEffect(() => {
    if (!sync || role !== 'presenter') return;
    db.collection(FS.col).doc(FS.doc).update({ whiteboardOpen: showWhiteboard }).catch(() => {});
  }, [showWhiteboard, sync, role]);

  useEffect(() => {
    if (!sync || role !== 'presenter') return;
    db.collection(FS.col).doc(FS.doc).update({ annotating }).catch(() => {});
  }, [annotating, sync, role]);

  // Encontra o próximo slide visível (pula ocultos)
  const getNextVisible = useCallback((from, dir) => {
    let idx = from + dir;
    // Na apresentação pula slides ocultos (pelo apresentador ou marcados como ocultos na edição); editando, navega por todos
    const skip = (i) => !editing && (hiddenSlides.has(i) || slides[i]?.hidden);
    while (idx >= 0 && idx < slides.length && skip(idx)) { idx += dir; }
    return (idx >= 0 && idx < slides.length) ? idx : from;
  }, [slides, hiddenSlides, editing]);

  const goTo = useCallback((next, dir) => {
    if (!canControl) return;
    setAnimDir(dir); setAnimKey((k) => k + 1); setCurrent(next);
    pushState({ index: next });
  }, [canControl, pushState]);

  const prev = useCallback(() => { const n = getNextVisible(current, -1); if (n !== current) goTo(n, 'prev'); }, [current, goTo, getNextVisible]);
  const next = useCallback(() => { const n = getNextVisible(current, 1); if (n !== current) goTo(n, 'next'); }, [current, goTo, getNextVisible]);

  useEffect(() => {
    const h = (e) => {
      if (!canControl) return;
      // Não dispara atalhos enquanto o usuário digita (edição de texto, senha, JSON…)
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === 'ArrowLeft') prev();
      if (e.key === 'ArrowRight') next();
      if (e.key === 'b' || e.key === 'B') toggleBlackout();
      if (e.key === 'w' || e.key === 'W') setShowWhiteboard(v => !v);
      if (e.key === 'a' || e.key === 'A') setAnnotating(v => !v);
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [prev, next, canControl]);

  const toggleFs = () => {
    if (editing) { // na edição só alterna a tela cheia do navegador; a interface de edição continua visível
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else document.documentElement.requestFullscreen?.().catch(() => {});
      return;
    }
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
      document.documentElement.setAttribute('data-fullscreen', 'true');
      setFullscreen(true);
    } else {
      document.exitFullscreen();
      document.documentElement.removeAttribute('data-fullscreen');
      setFullscreen(false);
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      if (!document.fullscreenElement) {
        document.documentElement.removeAttribute('data-fullscreen');
        setFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => { document.removeEventListener('fullscreenchange', handleFsChange); document.documentElement.removeAttribute('data-fullscreen'); };
  }, []);

  const toggleBlackout = useCallback(() => {
    if (!canControl) return;
    const next = !blackout;
    setBlackout(next);
    pushState({ blackout: next });
  }, [blackout, canControl, pushState]);

  const handleSyncToggle = () => {
    if (sync) {
      setSync(false); syncRef.current = false; setRole(null);
    } else {
      setShowRoleModal(true);
    }
  };

  const handleRoleSelect = (selectedRole) => {
    setRole(selectedRole); setSync(true); syncRef.current = true; setShowRoleModal(false);
    if (selectedRole === 'presenter') {
      db.collection(FS.col).doc(FS.doc).set({ index: current, locale, blackout }, { merge: true });
    }
  };

  // ── Edição visual ──
  const replaceSlide = (obj) => updateSlides(
    slides.map((s, i) => (i === current ? obj : s)),
    { slide: obj, prevLayout: slides[current].layout },
  );
  const patchSlide = (p) => replaceSlide({ ...slides[current], ...p });
  const setField = (path, val) => replaceSlide(setIn(slides[current], path, val));
  const addItem = (path, blank) => {
    const arr = getIn(slides[current], path);
    replaceSlide(setIn(slides[current], path, [...(Array.isArray(arr) ? arr : []), blank]));
  };
  const removeItem = (path, i) => {
    const arr = getIn(slides[current], path);
    if (!Array.isArray(arr)) return;
    replaceSlide(setIn(slides[current], path, arr.filter((_, k) => k !== i)));
  };

  const toggleSlideHidden = () => patchSlide({ hidden: slides[current].hidden ? undefined : true });
  const goEdit = (i) => { setAnimDir(i >= current ? 'next' : 'prev'); setAnimKey((k) => k + 1); setCurrent(i); };
  const addSlide = () => {
    const fresh = { id: newSlideId(), layout: 'highlight', title: 'Novo slide', subtitle: 'Clique para editar', background: { type: 'color', value: '#0a1a12' } };
    const next = [...slides];
    next.splice(current + 1, 0, fresh);
    updateSlides(next);
    goEdit(current + 1);
  };
  const duplicateSlide = () => {
    const next = [...slides];
    next.splice(current + 1, 0, { ...JSON.parse(JSON.stringify(slides[current])), id: newSlideId() });
    updateSlides(next);
    goEdit(current + 1);
  };
  const deleteSlide = () => {
    if (slides.length <= 1 || !window.confirm(`Excluir o slide ${current + 1}?`)) return;
    updateSlides(slides.filter((_, i) => i !== current));
    goEdit(Math.min(current, slides.length - 2));
  };
  const reorderSlides = (from, to) => {
    if (to < 0 || to >= slides.length || from === to) return;
    const next = [...slides];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    updateSlides(next);
    goEdit(to);
  };

  // Estilo por elemento (posição, tamanho, fonte). "live" = durante arrasto/redimensionamento:
  // atualiza a tela sem empilhar histórico a cada movimento; commitStyle() fecha um único passo de desfazer.
  const dragBase = useRef(null);
  const setStyle = (path, patch, opts = {}) => {
    const cur = slides[current];
    const next = { ...cur, styles: { ...(cur.styles || {}), [path]: { ...(cur.styles?.[path] || {}), ...patch } } };
    // remove chaves undefined para o JSON ficar limpo
    Object.keys(next.styles[path]).forEach((k) => next.styles[path][k] === undefined && delete next.styles[path][k]);
    if (opts.live) {
      if (!dragBase.current) dragBase.current = allSlides;
      setEdited((e) => mirrorInto({ ...allSlides, ...e }, locale, next, slides.map((s, i) => (i === current ? next : s)), cur.layout));
      setDirty({ pt: true, en: true, es: true });
    } else {
      replaceSlide(next);
    }
  };
  const commitStyle = () => {
    if (dragBase.current) {
      const base = dragBase.current;
      dragBase.current = null;
      setHistory((h) => [...h.slice(-49), base]);
    }
  };
  const resetStyle = (path) => {
    const cur = slides[current];
    const styles = { ...(cur.styles || {}) };
    delete styles[path];
    const next = { ...cur };
    if (Object.keys(styles).length) next.styles = styles; else delete next.styles;
    replaceSlide(next);
  };

  const editApi = {
    setField, addItem, removeItem,
    selected,
    select: (p) => setSelected(p),
    setStyle, commitStyle,
    openProps: () => setShowProps(true),
    pickIcon: (path, value) => setIconTarget({ path, value }),
    pickMedia: (path, kind, value) => setMediaTarget({ path, kind, value }),
  };

  // Edição ocupa a tela toda (tela cheia do navegador), mantendo toolbar e painéis de edição visíveis
  const enterEditFullscreen = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const startEditing = () => {
    if (editUnlocked) { setEditing(true); enterEditFullscreen(); }
    else setShowEditAuth(true);
  };
  const stopEditing = () => {
    if (Object.values(dirty).some(Boolean) && !window.confirm('Há alterações não salvas. Sair da edição mesmo assim?')) return;
    // Ao sair da edição, se o slide atual está oculto, vai para o visível mais próximo
    if (slides[current]?.hidden) {
      const ok = (i) => !slides[i].hidden;
      let j = current; while (j < slides.length && !ok(j)) j++;
      if (j >= slides.length) { j = current; while (j >= 0 && !ok(j)) j--; }
      if (j >= 0) setCurrent(j);
    }
    setEditing(false);
    setShowProps(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };

  const toggleHideSlide = (idx) => {
    setHiddenSlides(prev => {
      const n = new Set(prev);
      if (n.has(idx)) n.delete(idx); else n.add(idx);
      return n;
    });
  };

  const slide = slides[Math.min(current, slides.length - 1)];
  const Layout = LAYOUTS[slide.layout] || SlideBullets;

  // Carrega fontes do Google ao editar ou quando algum slide usa fonte própria
  useEffect(() => {
    if (editing || slides.some(usesCustomFont)) ensureFonts();
  }, [editing, slides]);
  // Ao trocar de slide, não mantém seleção de um elemento que pode não existir no outro
  useEffect(() => { setSelected(null); }, [current, locale]);
  const nextSlideIdx = getNextVisible(current, 1);
  const nextSlide = nextSlideIdx !== current ? slides[nextSlideIdx] : null;
  const NextLayout = nextSlide ? (LAYOUTS[nextSlide.layout] || SlideBullets) : null;

  const [previewPos, setPreviewPos] = useState({ x: 20, y: 70 });
  const dragRef = useRef(null);

  const onPreviewDragStart = (e) => {
    const el = e.currentTarget.closest('.sl-preview-panel');
    const rect = el.getBoundingClientRect();
    dragRef.current = { offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top };
    const onMove = (ev) => {
      setPreviewPos({ x: ev.clientX - dragRef.current.offsetX, y: ev.clientY - dragRef.current.offsetY });
    };
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  return (
    <div className={`slideshow ${blackout ? 'sl-blackout-mode' : ''} ${editing ? 'se-editing' : ''}`}>
      {/* Progress bar */}
      {!fullscreen && (
        <div className="sl-progress">
          <div className="sl-progress-fill" style={{ width: `${((current + 1) / slides.length) * 100}%` }} />
        </div>
      )}

      {/* Toolbar — esconde em fullscreen */}
      {!fullscreen && (
        <div className="sl-toolbar">
          <div className="sl-toolbar-l">
            <button className="sl-tbtn" onClick={() => navigate('/home')}><i className="fas fa-house" /></button>
            <span className="sl-counter">{current + 1} / {slides.length}</span>
          </div>
          <div className="sl-toolbar-r">
            {/* ── Controles exclusivos do Apresentador ── */}
            {role === 'presenter' && (
              <>
                <button className={`sl-tbtn ${showPreview ? 'sl-tbtn-active' : ''}`} onClick={() => setShowPreview(!showPreview)} title="Preview (V)"><i className="fas fa-eye" /></button>
                <button className="sl-tbtn" onClick={() => setShowWhiteboard(true)} title="Lousa (W)"><i className="fas fa-chalkboard" /></button>
                <button className={`sl-tbtn ${annotating ? 'sl-tbtn-active' : ''}`} onClick={() => setAnnotating(!annotating)} title="Anotar no slide (A)"><i className="fas fa-pen-fancy" /></button>
                <button className={`sl-tbtn ${blackout ? 'sl-tbtn-active' : ''}`} onClick={toggleBlackout} title="Tela preta (B)"><i className="fas fa-moon" /></button>
                <div className="sl-lang-wrap">
                  <button className="sl-tbtn" onClick={() => { setThemeOpen(!themeOpen); setLangOpen(false); }} title="Tema"><i className="fas fa-circle-half-stroke" /></button>
                  {themeOpen && (
                    <div className="sl-lang-dropdown">
                      {[{ id: 'auto', label: 'Auto', icon: 'fa-desktop' }, { id: 'light', label: 'Claro', icon: 'fa-sun' }, { id: 'dark', label: 'Escuro', icon: 'fa-moon' }].map(t => (
                        <button key={t.id} className={`sl-lang-opt ${(localStorage.getItem('themePref') || 'auto') === t.id ? 'active' : ''}`} onClick={() => {
                          localStorage.setItem('themePref', t.id);
                          if (t.id === 'auto') {
                            const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
                            document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
                          } else {
                            document.documentElement.setAttribute('data-theme', t.id);
                          }
                          setThemeOpen(false);
                        }}><i className={`fas ${t.icon}`} style={{ width: 16 }} /> {t.label}</button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="sl-lang-wrap">
                  <button className="sl-tbtn" onClick={() => { setLangOpen(!langOpen); setThemeOpen(false); }} title="Idioma"><i className="fas fa-globe" /></button>
                  {langOpen && (
                    <div className="sl-lang-dropdown">
                      {LANGUAGES.map(l => <button key={l.code} className={`sl-lang-opt ${l.code === locale ? 'active' : ''}`} onClick={() => { setLocale(l.code); setLangOpen(false); }}>{l.label}</button>)}
                    </div>
                  )}
                </div>
              </>
            )}
            {/* ── Sempre visíveis ── */}
            <button className="sl-tbtn" onClick={() => setPrinting(true)} title="Exportar tudo como PDF"><i className="fas fa-file-pdf" /></button>
            {canEdit && canControl && (
              <button className={`sl-tbtn ${editing ? 'sl-tbtn-active' : ''}`} onClick={() => (editing ? stopEditing() : startEditing())} title="Editar slides"><i className="fas fa-pen-to-square" /></button>
            )}
            <button className={`sl-tbtn ${sync ? 'sl-tbtn-active' : ''}`} onClick={handleSyncToggle} title={sync ? (role === 'presenter' ? 'Presenter' : 'Tela') : 'Modo Live (offline)'}>
              <i className={sync ? 'fas fa-wifi' : 'fas fa-wifi sl-icon-slashed'} />
            </button>
            <button className="sl-tbtn" onClick={toggleFs} title="Tela Cheia"><i className={`fas fa-${fullscreen ? 'compress' : 'expand'}`} /></button>
          </div>
        </div>
      )}

      {/* Slide content */}
      {!blackout && (
        <div className={`sl-wrapper sl-anim-${animDir}`} key={animKey}>
          <StylesCtx.Provider value={slide.styles || {}}>
            <EditCtx.Provider value={editing ? editApi : null}>
              <Layout slide={slide} />
              <T as="p" className="sl-slide-caption" path="caption" value={slide.caption} placeholder="Legenda do slide (opcional)" />
            </EditCtx.Provider>
          </StylesCtx.Provider>
        </div>
      )}

      {/* Nav — esconde em fullscreen */}
      {!fullscreen && (
        <div className="sl-nav">
          <button className="sl-nav-btn" onClick={prev} disabled={!canControl || current === 0}><i className="fas fa-arrow-left" /></button>
          <div className="sl-nav-dots">
            {slides.map((s, i) => (
              <span key={i} className={`sl-dot ${i === current ? 'on' : ''} ${hiddenSlides.has(i) || s.hidden ? 'hidden-dot' : ''}`} onClick={() => canControl && goTo(i, i > current ? 'next' : 'prev')} />
            ))}
          </div>
          <button className="sl-nav-btn" onClick={next} disabled={!canControl || current === slides.length - 1}><i className="fas fa-arrow-right" /></button>
        </div>
      )}

      {/* Presenter preview panel — draggable */}
      {role === 'presenter' && showPreview && !fullscreen && (
        <div className="sl-preview-panel" style={{ left: previewPos.x, top: previewPos.y, right: 'auto', bottom: 'auto' }}>
          <div className="sl-preview-header" onMouseDown={onPreviewDragStart}>
            <span>{nextSlide ? 'Próximo' : 'Último slide'}</span>
            <div className="sl-preview-actions">
              {nextSlide && (
                <button onClick={() => toggleHideSlide(nextSlideIdx)} title="Ocultar/mostrar próximo slide">
                  <i className={`fas fa-${hiddenSlides.has(nextSlideIdx) ? 'eye-slash' : 'eye'}`} />
                </button>
              )}
              {hiddenSlides.size > 0 && (
                <button onClick={() => setHiddenSlides(new Set())} title="Desocultar todos">
                  <i className="fas fa-rotate-left" />
                </button>
              )}
              <button onClick={() => setShowPreview(false)} title="Fechar preview">
                <i className="fas fa-xmark" />
              </button>
            </div>
          </div>
          <div className="sl-preview-content">
            {nextSlide
              ? <StylesCtx.Provider value={nextSlide.styles || {}}><NextLayout slide={nextSlide} /></StylesCtx.Provider>
              : <div className="sl-preview-empty">Fim</div>}
          </div>
        </div>
      )}

      {printing && createPortal(
        <div className="sl-print-root">
          {slides.filter((sl) => !sl.hidden).map((sl, i) => {
            const L = LAYOUTS[sl.layout] || SlideBullets;
            return (
              <div className="slideshow sl-print-page" key={`${sl.id}-${i}`}>
                <StylesCtx.Provider value={sl.styles || {}}>
                  <EditCtx.Provider value={null}><L slide={sl} /><T as="p" className="sl-slide-caption" path="caption" value={sl.caption} /></EditCtx.Provider>
                </StylesCtx.Provider>
              </div>
            );
          })}
        </div>,
        document.body,
      )}

      {/* Whiteboard — presenter draws, screen sees */}
      <Whiteboard visible={showWhiteboard} onClose={() => setShowWhiteboard(false)} isPresenter={role === 'presenter'} />

      {/* Annotation overlay on slides — presenter draws, screen always shows if data exists */}
      <AnnotationOverlay visible={annotating || role === 'screen'} isPresenter={role === 'presenter'} slideIndex={current} />

      {/* Edição visual (somente em dev, após senha) */}
      {canEdit && editing && (
        <>
          <EditToolbar
            layouts={Object.keys(LAYOUTS)}
            layout={slide.layout}
            dirty={Boolean(dirty[locale])}
            status={editStatus}
            canUndo={history.length > 0}
            canLeft={current > 0}
            canRight={current < slides.length - 1}
            propsOpen={showProps}
            hidden={Boolean(slide.hidden)}
            onToggleHidden={toggleSlideHidden}
            onLayout={(l) => patchSlide({ layout: l })}
            onUndo={undo}
            onAdd={addSlide}
            onDuplicate={duplicateSlide}
            onDelete={deleteSlide}
            onMove={(d) => reorderSlides(current, current + d)}
            onToggleProps={() => setShowProps((v) => !v)}
            onSave={saveSlides}
            onExit={stopEditing}
          />
          <Filmstrip slides={slides} current={current} onSelect={goEdit} onReorder={reorderSlides} onAdd={addSlide} />
          {showProps && <PropsPanel slide={slide} onPatch={patchSlide} onReplace={replaceSlide} onClose={() => setShowProps(false)} />}
          {selected && (
            <StylePanel
              path={selected}
              style={slide.styles?.[selected]}
              onChange={(p) => setStyle(selected, p)}
              onReset={() => resetStyle(selected)}
              onClose={() => setSelected(null)}
            />
          )}
        </>
      )}

      {/* Seletor de ícones aberto a partir de um ícone dentro do slide */}
      {canEdit && editing && iconTarget && (
        <IconPicker
          value={iconTarget.value}
          onPick={(name) => setField(iconTarget.path, name)}
          onClose={() => setIconTarget(null)}
        />
      )}

      {/* Seletor de foto/vídeo aberto a partir de uma mídia dentro do slide */}
      {canEdit && editing && mediaTarget && (
        <MediaPicker
          value={mediaTarget.value}
          kind={mediaTarget.kind}
          title={mediaTarget.kind === 'video' ? 'Trocar vídeo' : 'Trocar foto'}
          onPick={(url, kind) => {
            if (mediaTarget.path === 'media') {
              const m = slides[current].media || {};
              setField('media', { ...m, type: kind || m.type || 'image', url });
            } else setField(mediaTarget.path, url);
          }}
          onClose={() => setMediaTarget(null)}
        />
      )}

      {/* Senha para liberar a edição */}
      {showEditAuth && (
        <RoleModal
          passwordOnly
          title="Senha para editar"
          onSelect={() => { setEditUnlocked(true); setShowEditAuth(false); setEditing(true); enterEditFullscreen(); }}
          onClose={() => setShowEditAuth(false)}
        />
      )}

      {/* Role selection modal */}
      {showRoleModal && <RoleModal onSelect={handleRoleSelect} onClose={() => setShowRoleModal(false)} />}
    </div>
  );
};

export default Slideshow;
