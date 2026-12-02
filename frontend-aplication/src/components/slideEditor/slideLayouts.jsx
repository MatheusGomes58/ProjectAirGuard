import { createContext, useContext, useRef } from 'react';
import logo from '../../img/logo.png';
import { boxCss } from './boxStyle.js';
import './slideEditor.css';

// ─── ARQUIVOS (VITE) ─────────────────────────────────────────
const slideImages = import.meta.glob(['../../img/slides/*.{png,jpg,jpeg,svg,PNG,JPG,JPEG}', '../../img/slides/prototipo/*.{png,jpg,jpeg,svg,PNG,JPG,JPEG}'], { eager: true });
const teamImages = import.meta.glob('../../img/team/*.{png,jpg,jpeg,svg,PNG,JPG,JPEG}', { eager: true });
const slideVideos = import.meta.glob(['../../video/*.{mp4,webm,MP4,WEBM}', '../../img/slides/*.{mp4,webm,MP4,WEBM}'], { eager: true });

export const getImage = (pathOrName) => {
  if (!pathOrName) return null;
  const fileName = pathOrName.split('/').pop().toLowerCase();
  const slideEntry = Object.entries(slideImages).find(([k]) => k.toLowerCase().includes(fileName));
  if (slideEntry) return slideEntry[1].default;
  const teamEntry = Object.entries(teamImages).find(([k]) => k.toLowerCase().includes(fileName));
  if (teamEntry) return teamEntry[1].default;
  return pathOrName;
};

export const getVideo = (pathOrName) => {
  if (!pathOrName) return null;
  const fileName = pathOrName.split('/').pop().toLowerCase();
  const entry = Object.entries(slideVideos).find(([k]) => k.toLowerCase().includes(fileName));
  return entry ? entry[1].default : pathOrName;
};

const toAssets = (entries, kind) => Object.entries(entries).map(([key, mod]) => ({
  name: key.split('/').pop(),
  url: mod.default,
  path: key.replace(/^\.\.\/\.\.\//, '../'),
  kind,
}));

export const SLIDE_ASSETS = [
  ...toAssets(slideImages, 'image'),
  ...toAssets(teamImages, 'image'),
  ...toAssets(slideVideos, 'video'),
];

// ─── CONTEXTOS ───────────────────────────────────────────────
// EditCtx = null  → modo apresentação (só leitura)
// EditCtx = {...} → modo edição (texto editável, arrastar, redimensionar, trocar ícone)
export const EditCtx = createContext(null);
// Estilos por elemento do slide atual: slide.styles
export const StylesCtx = createContext({});

export const getIn = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

export const setIn = (obj, path, val) => {
  const [k, ...rest] = path.split('.');
  const clone = Array.isArray(obj) ? [...obj] : { ...(obj || {}) };
  clone[k] = rest.length ? setIn(obj?.[k], rest.join('.'), val) : val;
  return clone;
};

const asText = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

// ─── BOX: posição, tamanho e estilo de cada elemento ─────────
// Em modo edição: clique seleciona, arrastar move, alças nos cantos redimensionam.
// "resize" liga as alças (use em mídia/iframe e blocos); "as" escolhe a tag.
export const Box = ({ path, as: Tag = 'div', className = '', resize = true, children, style, ...rest }) => {
  const ed = useContext(EditCtx);
  const styles = useContext(StylesCtx);
  const st = styles?.[path];
  const ref = useRef(null);
  const css = { ...(boxCss(st) || {}), ...(style || {}) };

  if (!ed) return <Tag ref={ref} className={className} style={css} {...rest}>{children}</Tag>;

  const selected = ed.selected === path;

  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    // Não começa arrasto sobre campos de texto, botões, iframes ou alças
    if (target.closest('[contenteditable="true"], button, input, textarea, select, .se-handle')) return;
    e.stopPropagation();
    ed.select(path);
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = st?.x || 0;
    const baseY = st?.y || 0;
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      moved = true;
      ed.setStyle(path, { x: Math.round(baseX + dx), y: Math.round(baseY + dy) }, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) ed.commitStyle();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (corner) => (e) => {
    e.stopPropagation();
    e.preventDefault();
    ed.select(path);
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseW = st?.w || rect.width;
    const baseH = st?.h || rect.height;
    const baseX = st?.x || 0;
    const baseY = st?.y || 0;
    // corner: 't' | 'b' | 'l' | 'r' (bordas) ou 'tl' | 'tr' | 'bl' | 'br' (cantos)
    const fromLeft = corner.includes('l');
    const fromTop = corner.includes('t');
    const horiz = corner.includes('l') || corner.includes('r');
    const vert = corner.includes('t') || corner.includes('b');
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const patch = {};
      if (horiz) {
        const w = Math.max(40, Math.round(baseW + (fromLeft ? -dx : dx)));
        patch.w = w;
        if (fromLeft) patch.x = Math.round(baseX + (baseW - w));
      }
      if (vert) {
        const h = Math.max(30, Math.round(baseH + (fromTop ? -dy : dy)));
        patch.h = h;
        if (fromTop) patch.y = Math.round(baseY + (baseH - h));
      }
      ed.setStyle(path, patch, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      ed.commitStyle();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <Tag
      ref={ref}
      className={`${className} se-box${selected ? ' se-selected' : ''}`}
      style={css}
      onPointerDown={onPointerDown}
      {...rest}
    >
      {children}
      {selected && resize && ['t', 'b', 'l', 'r', 'tl', 'tr', 'bl', 'br'].map((c) => (
        <span key={c} className={`se-handle se-handle-${c}`} onPointerDown={startResize(c)} />
      ))}
    </Tag>
  );
};

// Texto do slide. Em modo edição vira contentEditable e grava ao sair do campo (Enter confirma, Esc cancela).
export const T = ({ as: Tag = 'span', path, value, className, placeholder = 'Clique para editar', box }) => {
  const ed = useContext(EditCtx);
  const text = asText(value);
  const boxPath = box || path;
  if (!ed) return text ? <Box as={Tag} path={boxPath} className={className}>{text}</Box> : null;
  return (
    <Box as={Tag} path={boxPath} className={className}>
      <span
        className="se-inline"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        data-placeholder={placeholder}
        onFocus={() => ed.select(boxPath)}
        onBlur={(e) => {
          const next = e.currentTarget.innerText.replace(/\s*\n\s*/g, ' ').trim();
          if (next !== text) ed.setField(path, next);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          else if (e.key === 'Escape') { e.currentTarget.innerText = text; e.currentTarget.blur(); }
        }}
        onPaste={(e) => {
          e.preventDefault();
          const pasted = e.clipboardData.getData('text/plain').replace(/\s*\n\s*/g, ' ');
          document.execCommand('insertText', false, pasted);
        }}
      >
        {text}
      </span>
    </Box>
  );
};

// Ícone. Em modo edição fica clicável e abre o seletor de ícones.
// "path" é o campo do JSON que guarda o nome (ex.: "icon", "items.2.icon", "cols.0.icon").
export const Ic = ({ path, value, fallback = 'fa-circle', className = '' }) => {
  const ed = useContext(EditCtx);
  const name = value || fallback;
  if (!ed) return <i className={`fas ${name} ${className}`} />;
  return (
    <button
      type="button"
      className={`se-icon-edit ${className}`}
      title="Trocar ícone"
      onClick={(e) => { e.stopPropagation(); ed.pickIcon(path, value); }}
    >
      <i className={`fas ${name}`} />
    </button>
  );
};

// Botão "Trocar foto" sobre uma imagem (só em modo edição). path = campo do JSON com a URL.
const PhotoPill = ({ path, value, label = 'Trocar foto' }) => {
  const ed = useContext(EditCtx);
  if (!ed) return null;
  return (
    <button type="button" className="se-media-pill se-pill-sm" onClick={(e) => { e.stopPropagation(); ed.pickMedia(path, 'image', value); }}>
      <i className="fas fa-image" /> {label}
    </button>
  );
};

// Botão × para remover um item de uma lista (aparece ao passar o mouse, só em modo edição)
export const Rm = ({ path, i }) => {
  const ed = useContext(EditCtx);
  if (!ed) return null;
  return (
    <button type="button" className="se-rm" title="Remover" onClick={(e) => { e.stopPropagation(); ed.removeItem(path, i); }}>×</button>
  );
};

// Botão "+ item" ao final de uma lista (só em modo edição)
export const Add = ({ path, blank, label = 'Item' }) => {
  const ed = useContext(EditCtx);
  if (!ed) return null;
  return (
    <button type="button" className="se-add" onClick={() => ed.addItem(path, blank)}>+ {label}</button>
  );
};

// ─── MÍDIA ───────────────────────────────────────────────────
const SlideBackground = ({ background }) => {
  if (!background) return null;
  if (background.type === 'color') return <div className="sl-bg-layer" style={{ backgroundColor: background.value }} />;
  if (background.type === 'image') {
    const imgUrl = getImage(background.url);
    return <div className="sl-bg-layer sl-bg-img" style={{ backgroundImage: `url(${imgUrl})` }} />;
  }
  if (background.type === 'video') {
    const videoUrl = getVideo(background.url);
    return (
      <div className="sl-bg-layer sl-bg-video">
        <video src={videoUrl} autoPlay loop={background.loop !== false} muted={background.muted !== false} playsInline />
      </div>
    );
  }
  return null;
};

// Só aceita http(s) em iframes (bloqueia javascript:, data: etc.)
const safeIframeUrl = (url) => {
  try {
    const u = new URL(url, window.location.href);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
};

// Moldura transparente quando a mídia é uma imagem PNG
const isPng = (media) => media?.type === 'image' && /\.png$/i.test((media.url || '').split(/[?#]/)[0]);
const frameClass = (base, media) => (isPng(media) ? `${base} sl-frame-clear` : base);

// Mídia (imagem, vídeo ou iframe). Em edição o iframe fica protegido por uma camada
// transparente, senão ele engole o clique e não dá para arrastar nem redimensionar.
const SlideMediaElement = ({ media, className = 'sl-media-content' }) => {
  const ed = useContext(EditCtx);
  const pill = ed ? (
    <button type="button" className="se-media-pill" onClick={(e) => { e.stopPropagation(); ed.pickMedia('media', 'any', media?.url); }}>
      <i className="fas fa-image" /> {media ? 'Trocar mídia' : 'Adicionar mídia'}
    </button>
  ) : null;
  if (!media) return pill;

  let el = null;
  if (media.type === 'image') {
    el = <img src={getImage(media.url)} alt="Conteúdo" className={className} draggable={false} />;
  } else if (media.type === 'video') {
    el = <video src={getVideo(media.url)} controls={!ed} autoPlay={media.autoplay} muted={Boolean(ed)} playsInline className={className} />;
  } else if (media.type === 'iframe') {
    const src = safeIframeUrl(media.url);
    el = src ? (
      <iframe
        src={src}
        title={media.title || 'Conteúdo incorporado'}
        className={`sl-iframe ${className}`}
        loading="lazy"
        allow="fullscreen; autoplay; clipboard-write"
        referrerPolicy="no-referrer"
      />
    ) : <div className="sl-iframe-empty">URL do iframe inválida ou vazia</div>;
  }
  return <>{el}{ed && media.type === 'iframe' ? <div className="se-iframe-shield" /> : null}{pill}</>;
};

// Moldura da mídia: aceita arrastar/redimensionar. O tamanho vem de styles["media"].
const MediaFrame = ({ base, media, className }) => (
  <Box path="media" className={frameClass(base, media)} resize>
    <SlideMediaElement media={media} className={className} />
  </Box>
);

// ─── LAYOUTS ─────────────────────────────────────────────────
const toolIcon = (t) => ({ 'vs code': 'fa-code', firebase: 'fa-database', 'arduino ide': 'fa-microchip' }[String(t).toLowerCase()] || 'fa-toolbox');

// Selo de ícone do título. Em modo edição aparece mesmo sem ícone, para permitir adicionar um.
const Badge = ({ icon }) => {
  const ed = useContext(EditCtx);
  if (!icon && !ed) return null;
  return <Box path="icon" className="sl-icon-badge"><Ic path="icon" value={icon} fallback="fa-plus" /></Box>;
};

const SlideCover = ({ slide }) => (
  <div className="sl sl-cover">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Box path="logo" className="sl-cover-ring"><img src={logo} alt="EcoBreath" className="sl-cover-logo" draggable={false} /></Box>
      <T as="h1" className="sl-cover-title" path="title" value={slide.title} />
      <T as="p" className="sl-cover-sub" path="subtitle" value={slide.subtitle} placeholder="Subtítulo" />
      <div className="sl-cover-bar" />
    </div>
  </div>
);

const SlideTeam = ({ slide }) => (
  <div className="sl sl-team">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-team-grid">
        {slide.members?.map((m, i) => {
          const av = getImage(m.avatar);
          return (
            <Box key={i} path={`members.${i}`} className="sl-team-card">
              <div className="sl-team-avatar">{av ? <img src={av} alt={m.name} draggable={false} /> : <Ic path={`members.${i}.icon`} value={m.icon} fallback="fa-user" />}<PhotoPill path={`members.${i}.avatar`} value={m.avatar} /></div>
              <T className="sl-team-name" path={`members.${i}.name`} value={m.name} />
              <Rm path="members" i={i} />
            </Box>
          );
        })}
      </div>
      <Add path="members" blank={{ name: 'Nome', icon: 'fa-user' }} label="Membro" />
    </div>
  </div>
);

const SlideBullets = ({ slide }) => (
  <div className="sl sl-bullets">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <ul className="sl-bullet-list">
        {slide.bullets?.map((b, i) => (
          <Box as="li" key={i} path={`bullets.${i}`}>
            <Ic path={`bulletIcons.${i}`} value={slide.bulletIcons?.[i]} fallback="fa-circle" className="sl-bullet-ic" />
            <T path={`bullets.${i}`} value={b} />
            <Rm path="bullets" i={i} />
          </Box>
        ))}
      </ul>
      <Add path="bullets" blank="Novo item" label="Item" />
      {slide.ods && (
        <div className="sl-ods-container">
          {slide.ods.map((o, i) => <Box as="span" key={i} path={`ods.${i}`} className="sl-ods-badge"><T path={`ods.${i}`} value={o} /><Rm path="ods" i={i} /></Box>)}
        </div>
      )}
    </div>
  </div>
);

const SlideObjectives = ({ slide }) => (
  <div className="sl sl-objectives">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-obj-items">
        {slide.items?.map((item, i) => (
          <Box key={i} path={`items.${i}`} className="sl-obj-row">
            <span className="sl-obj-arrow"><Ic path={`itemIcons.${i}`} value={slide.itemIcons?.[i]} fallback="fa-arrow-right" /></span>
            <p><T path={`items.${i}`} value={item} /></p>
            <Rm path="items" i={i} />
          </Box>
        ))}
      </div>
      <Add path="items" blank="Novo objetivo" label="Objetivo" />
    </div>
  </div>
);

const SlideTools = ({ slide }) => (
  <div className="sl sl-tools">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-tools-row">
        {slide.tools?.map((t, i) => (
          <Box key={i} path={`tools.${i}`} className="sl-tool-card">
            <Ic path={`toolIcons.${i}`} value={slide.toolIcons?.[i]} fallback={toolIcon(t)} />
            <T path={`tools.${i}`} value={t} />
            <Rm path="tools" i={i} />
          </Box>
        ))}
      </div>
      <Add path="tools" blank="Ferramenta" label="Ferramenta" />
      <T as="p" className="sl-tools-desc" path="description" value={slide.description} placeholder="Descrição" />
    </div>
  </div>
);

const SlideDiagram = ({ slide }) => (
  <div className="sl sl-diagram">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      {slide.media ? (
        <MediaFrame base="sl-diagram-media-wrapper" media={slide.media} className="sl-diagram-img" />
      ) : (
        <>
          <div className="sl-diagram-body">
            <div className="sl-diagram-nodes">
              {slide.components?.map((c, i) => <Box key={i} path={`components.${i}`} className="sl-diagram-node"><T path={`components.${i}`} value={c} /><Rm path="components" i={i} /></Box>)}
            </div>
          </div>
          <Add path="components" blank="Novo nó" label="Nó" />
        </>
      )}
    </div>
  </div>
);

const SlideMockup = ({ slide }) => (
  <div className="sl sl-mockup">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container sl-mockup-split">
      <div className="sl-mockup-info">
        <Box path="chip" className="sl-photo-chip"><Ic path="icon" value={slide.icon} fallback="fa-display" /> <T path="title" value={slide.title} /></Box>
        <T as="h3" className="sl-mockup-subtitle" path="subtitle" value={slide.subtitle} placeholder="Subtítulo" />
        <ul className="sl-mockup-fields">
          {slide.fields?.map((f, i) => (
            <Box as="li" key={i} path={`fields.${i}`}>
              <Ic path={`fieldIcons.${i}`} value={slide.fieldIcons?.[i]} fallback="fa-check-circle" /> <T path={`fields.${i}`} value={f} /><Rm path="fields" i={i} />
            </Box>
          ))}
        </ul>
        <Add path="fields" blank="Novo item" label="Item" />
      </div>
      <MediaFrame base="sl-mockup-preview" media={slide.media} className="sl-mockup-media" />
    </div>
  </div>
);

const SlideHardware = ({ slide }) => {
  const ed = useContext(EditCtx);
  const listKey = slide.components ? 'components' : 'items';
  const list = Array.isArray(slide[listKey]) ? slide[listKey] : [];
  return (
    <div className="sl sl-hardware">
      <SlideBackground background={slide.background} />
      <div className="sl-content-container sl-hw-split">
        <div className="sl-hw-info">
          <T as="h2" className="sl-h2" path="title" value={slide.title} />
          <T as="p" className="sl-hw-sub" path="subtitle" value={slide.subtitle} placeholder="Subtítulo" />
          <div className="sl-hw-grid">
            {list.map((item, i) => {
              const isStr = typeof item === 'string';
              return (
                <Box key={i} path={`${listKey}.${i}`} className="sl-hw-card">
                  <Ic path={`${listKey}Icons.${i}`} value={slide[`${listKey}Icons`]?.[i]} fallback="fa-microchip" />
                  <T path={isStr ? `${listKey}.${i}` : `${listKey}.${i}.label`} value={isStr ? item : item?.label} />
                  <Rm path={listKey} i={i} />
                </Box>
              );
            })}
          </div>
          <Add path={listKey} blank="Novo componente" label="Componente" />
        </div>
        {(slide.media || ed) && <MediaFrame base="sl-hw-preview" media={slide.media} className="sl-hw-media" />}
      </div>
    </div>
  );
};

const SlideThreeCols = ({ slide }) => (
  <div className="sl sl-three-cols">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-cols-divider" />
      <div className="sl-cols-row">
        {slide.cols?.map((col, i) => (
          <Box key={i} path={`cols.${i}`} className="sl-col-card">
            <div className="sl-col-icon"><Ic path={`cols.${i}.icon`} value={col.icon} fallback="fa-circle-check" /></div>
            <T as="h3" path={`cols.${i}.heading`} value={col.heading} />
            <ul>
              {col.items?.map((item, j) => (
                <li key={j}><Ic path={`cols.${i}.itemIcons.${j}`} value={col.itemIcons?.[j]} fallback="fa-circle-dot" className="sl-col-li-ic" /> <T path={`cols.${i}.items.${j}`} value={item} /><Rm path={`cols.${i}.items`} i={j} /></li>
              ))}
            </ul>
            <Add path={`cols.${i}.items`} blank="Novo item" label="Item" />
          </Box>
        ))}
      </div>
    </div>
  </div>
);

const SlideCenterWord = ({ slide }) => (
  <div className="sl sl-center-word">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container"><T as="h1" className="sl-cw-title" path="title" value={slide.title} /></div>
  </div>
);

// Escala de qualidade do ar: cards por classe (padrão do slide "stats"), cada um
// com a cor da classe e a faixa de cada poluente na tabela do CONAMA 506/2024.
const SlideAqiScale = ({ slide }) => (
  <div className="sl sl-aqi-scale">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-aqi-grid">
        {slide.scale?.map((r, i) => (
          <Box key={i} path={`scale.${i}`} className="sl-aqi-card" style={{ '--aqi-color': r.color }}>
            <span className="sl-aqi-card-bar" />
            <T className="sl-aqi-card-name" path={`scale.${i}.name`} value={r.name} placeholder="Classe" />
            <T className="sl-aqi-card-range" path={`scale.${i}.range`} value={r.range} placeholder="Índice" />
            <dl className="sl-aqi-card-values">
              {(r.values || []).map((v, j) => (
                <div key={j}>
                  <dt>{v.k}</dt>
                  <dd><T path={`scale.${i}.values.${j}.v`} value={v.v} placeholder="--" /></dd>
                </div>
              ))}
            </dl>
            <Rm path="scale" i={i} />
          </Box>
        ))}
      </div>
      <Add path="scale" blank={{ name: 'Classe', range: '0–0', color: '#00C853', values: [] }} label="Classe" />
      <T as="p" className="sl-stat-footnote" path="footnote" value={slide.footnote} placeholder="Nota de rodapé" />
    </div>
  </div>
);

const SlideStats = ({ slide }) => (
  <div className="sl sl-stats">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-stats-grid">
        {slide.stats?.map((s, i) => (
          <Box key={i} path={`stats.${i}`} className="sl-stat-card">
            <T className="sl-stat-number" path={`stats.${i}.value`} value={s.value} placeholder="0" />
            <T className="sl-stat-label" path={`stats.${i}.label`} value={s.label} placeholder="Descrição" />
            <Rm path="stats" i={i} />
          </Box>
        ))}
      </div>
      <Add path="stats" blank={{ value: '0', label: 'Descrição' }} label="Estatística" />
      <T as="p" className="sl-stat-footnote" path="footnote" value={slide.footnote} placeholder="Nota de rodapé" />
    </div>
  </div>
);

const SlideIconList = ({ slide }) => (
  <div className="sl sl-icon-list">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-h2" path="title" value={slide.title} />
      <div className="sl-ilist-grid">
        {slide.items?.map((item, i) => (
          <Box key={i} path={`items.${i}`} className="sl-ilist-card">
            <div className="sl-ilist-icon"><Ic path={`items.${i}.icon`} value={item?.icon} fallback="fa-check" /></div>
            <div className="sl-ilist-text">
              <T as="strong" path={`items.${i}.heading`} value={item?.heading} />
              <T as="p" path={`items.${i}.desc`} value={item?.desc} placeholder="Descrição" />
            </div>
            <Rm path="items" i={i} />
          </Box>
        ))}
      </div>
      <Add path="items" blank={{ icon: 'fa-check', heading: 'Novo item', desc: '' }} label="Item" />
    </div>
  </div>
);

const SlideHighlight = ({ slide }) => (
  <div className="sl sl-highlight">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-hl-title" path="title" value={slide.title} />
      <T as="p" className="sl-hl-sub" path="subtitle" value={slide.subtitle} placeholder="Subtítulo" />
      {slide.ods && (
        <div className="sl-ods-container">
          {slide.ods.map((o, i) => <Box as="span" key={i} path={`ods.${i}`} className="sl-ods-badge"><T path={`ods.${i}`} value={o} /><Rm path="ods" i={i} /></Box>)}
        </div>
      )}
    </div>
  </div>
);

// Galeria de fotos (sem legenda). Cada foto vem de slide.photos[{url}]; em edição dá para trocar, remover e adicionar.
const SlideGallery = ({ slide }) => (
  <div className="sl sl-gallery">
    <SlideBackground background={slide.background} />
    <div className="sl-content-container">
      <Badge icon={slide.icon} />
      <T as="h2" className="sl-hl-title" path="title" value={slide.title} />
      <T as="p" className="sl-hl-sub" path="subtitle" value={slide.subtitle} placeholder="Subtítulo" />
      {slide.alert && (
        <Box path="alert" className="sl-gal-alert"><i className="fas fa-triangle-exclamation" /> <T path="alert" value={slide.alert} /></Box>
      )}
      <div className="sl-gal-grid">
        {slide.photos?.map((ph, i) => {
          const src = getImage(ph.url);
          return (
            <Box key={i} path={`photos.${i}`} className="sl-gal-item">
              {src ? <img src={src} alt="" draggable={false} /> : <div className="sl-iframe-empty">Sem foto</div>}
              <PhotoPill path={`photos.${i}.url`} value={ph.url} />
              <Rm path="photos" i={i} />
            </Box>
          );
        })}
      </div>
      <Add path="photos" blank={{ url: '' }} label="Foto" />
    </div>
  </div>
);

const SlideBlackout = () => (<div className="sl sl-blackout" />);

// Slide só com a mídia (imagem, vídeo ou iframe). Sem tamanho definido ocupa a tela toda;
// ao redimensionar/arrastar passa a usar o tamanho e a posição escolhidos.
const SlideMedia = ({ slide }) => {
  const styles = useContext(StylesCtx);
  const sized = Boolean(styles?.media?.w || styles?.media?.h);
  return (
    <div className="sl sl-media">
      <SlideBackground background={slide.background} />
      <div className="sl-media-full">
        {slide.media
          ? (
            <Box path="media" className={`${frameClass('sl-media-frame', slide.media)}${sized ? '' : ' sl-media-auto'}`} resize>
              <SlideMediaElement media={slide.media} className="sl-media-fit" />
            </Box>
          )
          : <><SlideMediaElement media={null} /><div className="sl-iframe-empty">Slide sem mídia</div></>}
      </div>
      <T className="sl-media-caption" path="title" value={slide.title} placeholder="Legenda" />
    </div>
  );
};

// Layout "iframe": igual ao de mídia, mas se não houver media usa a URL do campo "url"
const SlideIframe = ({ slide }) => (
  <SlideMedia slide={slide.media ? slide : { ...slide, media: slide.url ? { type: 'iframe', url: slide.url } : undefined }} />
);

export const LAYOUTS = {
  'aqi-scale': SlideAqiScale,
  cover: SlideCover, team: SlideTeam, bullets: SlideBullets, objectives: SlideObjectives,
  tools: SlideTools, diagram: SlideDiagram, mockup: SlideMockup, hardware: SlideHardware,
  'hardware-spec': SlideHardware, 'three-cols': SlideThreeCols, 'center-word': SlideCenterWord,
  stats: SlideStats, 'icon-list': SlideIconList, highlight: SlideHighlight, blackout: SlideBlackout,
  media: SlideMedia, iframe: SlideIframe, gallery: SlideGallery,
};
