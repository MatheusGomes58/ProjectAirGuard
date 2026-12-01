import { useState, useEffect } from 'react';
import { SLIDE_ASSETS, getImage } from './slideLayouts.jsx';
import IconPicker from './IconPicker.jsx';
import { FONT_OPTIONS } from './boxStyle.js';
import './slideEditor.css';

const BG_TYPES = [['', 'Nenhum'], ['color', 'Cor'], ['image', 'Imagem'], ['video', 'Vídeo']];
const MEDIA_TYPES = [['', 'Nenhuma'], ['image', 'Imagem'], ['video', 'Vídeo'], ['iframe', 'Iframe (URL)']];

const fileOf = (p) => String(p || '').split(/[?#]/)[0].split('/').pop().toLowerCase();

const thumbStyle = (bg) => {
  if (!bg) return { backgroundColor: '#0c1318' };
  if (bg.type === 'color') return { backgroundColor: bg.value };
  if (bg.type === 'image') {
    const u = getImage(bg.url);
    return u ? { backgroundImage: `url("${u}")` } : { backgroundColor: '#0c1318' };
  }
  return { backgroundColor: '#10201a' };
};

// Grade visual dos arquivos disponíveis em src/img/slides, src/img/team e src/video
function AssetGrid({ kind, value, onPick }) {
  const items = SLIDE_ASSETS.filter((a) => a.kind === kind);
  if (!items.length) return <p className="se-hint">Nenhum arquivo encontrado. Cole uma URL no campo acima.</p>;
  return (
    <div className="se-assets">
      {items.map((a) => (
        <button
          type="button"
          key={a.path}
          className={`se-asset ${fileOf(value) === a.name.toLowerCase() ? 'on' : ''}`}
          onClick={() => onPick(a.path)}
          title={a.name}
        >
          {kind === 'image' ? <img src={a.url} alt="" loading="lazy" /> : <i className="fas fa-film" />}
          <span>{a.name}</span>
        </button>
      ))}
    </div>
  );
}

// ─── Barra de edição (topo) ──────────────────────────────────
export function EditToolbar({
  layouts, layout, dirty, status, canUndo, canLeft, canRight, propsOpen, hidden,
  onLayout, onToggleHidden, onUndo, onAdd, onDuplicate, onDelete, onMove, onToggleProps, onSave, onExit,
}) {
  return (
    <div className="se-bar" role="toolbar" aria-label="Edição de slides">
      <button className="se-ic" onClick={onUndo} disabled={!canUndo} title="Desfazer"><i className="fas fa-rotate-left" /></button>
      <select className="se-sel" value={layout} onChange={(e) => onLayout(e.target.value)} title="Layout do slide">
        {!layouts.includes(layout) && <option value={layout}>{layout}</option>}
        {layouts.map((l) => <option key={l} value={l}>{l}</option>)}
      </select>
      <span className="se-sep" />
      <button className="se-ic" onClick={() => onMove(-1)} disabled={!canLeft} title="Mover para trás"><i className="fas fa-arrow-left" /></button>
      <button className="se-ic" onClick={() => onMove(1)} disabled={!canRight} title="Mover para frente"><i className="fas fa-arrow-right" /></button>
      <button className="se-ic" onClick={onAdd} title="Novo slide"><i className="fas fa-plus" /></button>
      <button className="se-ic" onClick={onDuplicate} title="Duplicar"><i className="fas fa-clone" /></button>
      <button className={`se-ic ${hidden ? 'on' : ''}`} onClick={onToggleHidden} title={hidden ? 'Slide oculto: clique para mostrar' : 'Ocultar slide na apresentação'}><i className={`fas ${hidden ? 'fa-eye-slash' : 'fa-eye'}`} /></button>
      <button className="se-ic se-danger" onClick={onDelete} title="Excluir"><i className="fas fa-trash" /></button>
      <span className="se-sep" />
      <button className={`se-ic ${propsOpen ? 'on' : ''}`} onClick={onToggleProps} title="Fundo, mídia e ícone"><i className="fas fa-sliders" /></button>
      <button className="se-save" onClick={onSave} disabled={!dirty}>{dirty ? 'Salvar' : 'Salvo'}</button>
      <button className="se-ic" onClick={onExit} title="Sair da edição"><i className="fas fa-xmark" /></button>
      {status && <span className="se-status">{status}</span>}
    </div>
  );
}

// ─── Faixa de miniaturas (embaixo): clique seleciona, arrastar reordena ──
export function Filmstrip({ slides, current, onSelect, onReorder, onAdd }) {
  const [dragFrom, setDragFrom] = useState(null);
  const [over, setOver] = useState(null);
  const end = () => { setDragFrom(null); setOver(null); };

  return (
    <div className="se-film">
      {slides.map((s, i) => (
        <button
          type="button"
          key={`${i}-${s.id}`}
          draggable
          className={`se-thumb ${i === current ? 'on' : ''} ${over === i && dragFrom !== null && dragFrom !== i ? 'over' : ''} ${s.hidden ? 'hid' : ''}`}
          style={thumbStyle(s.background)}
          onClick={() => onSelect(i)}
          onDragStart={(e) => { setDragFrom(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
          onDragOver={(e) => { e.preventDefault(); setOver(i); }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => { e.preventDefault(); if (dragFrom !== null && dragFrom !== i) onReorder(dragFrom, i); end(); }}
          onDragEnd={end}
        >
          <span className="se-thumb-n">{i + 1}{s.hidden && <i className="fas fa-eye-slash" style={{ marginLeft: 6 }} />}</span>
          <span className="se-thumb-t">{s.title || s.layout}</span>
        </button>
      ))}
      <button type="button" className="se-thumb se-thumb-add" onClick={onAdd} title="Novo slide"><i className="fas fa-plus" /></button>
    </div>
  );
}

const labelOf = (path) => {
  if (!path) return '';
  const names = { title: 'Título', subtitle: 'Subtítulo', media: 'Mídia', icon: 'Ícone do título', logo: 'Logo', chip: 'Etiqueta', description: 'Descrição', footnote: 'Rodapé' };
  if (names[path]) return names[path];
  const m = path.match(/^([a-zA-Z]+)\.(\d+)/);
  return m ? `${m[1]} ${Number(m[2]) + 1}` : path;
};

// ─── Painel do elemento selecionado: fonte, tamanho, cor, alinhamento, posição ──
export function StylePanel({ path, style, onChange, onReset, onClose }) {
  const st = style || {};
  const isMedia = path === 'media';
  const set = (p) => onChange(p);
  const toggle = (key, on, off) => set({ [key]: st[key] === on ? off : on });

  return (
    <aside className="se-style" aria-label="Estilo do elemento">
      <header className="se-props-head">
        <strong>Estilo · {labelOf(path)}</strong>
        <button className="se-ic" onClick={onClose} title="Fechar"><i className="fas fa-xmark" /></button>
      </header>
      <div className="se-props-body">
        {!isMedia && (
          <>
            <section>
              <h4>Fonte</h4>
              <select value={st.fontFamily || ''} onChange={(e) => set({ fontFamily: e.target.value || undefined })} style={{ fontFamily: st.fontFamily || 'inherit' }}>
                {FONT_OPTIONS.map((f) => <option key={f.label} value={f.value} style={{ fontFamily: f.value || 'inherit' }}>{f.label}</option>)}
              </select>
            </section>
            <section>
              <h4>Tamanho e cor</h4>
              <div className="se-pair">
                <input
                  type="number"
                  min="8"
                  max="200"
                  placeholder="auto"
                  value={st.fontSize ?? ''}
                  onChange={(e) => set({ fontSize: e.target.value === '' ? undefined : Math.max(8, Math.min(200, Number(e.target.value))) })}
                />
                <span className="se-unit">px</span>
                <input type="color" value={st.color || '#ffffff'} onChange={(e) => set({ color: e.target.value })} title="Cor do texto" />
                <button className="se-ic" onClick={() => set({ color: undefined })} title="Cor padrão"><i className="fas fa-droplet-slash" /></button>
              </div>
            </section>
            <section>
              <h4>Estilo</h4>
              <div className="se-row">
                <button className={`se-ic ${st.fontWeight === '800' ? 'on' : ''}`} onClick={() => toggle('fontWeight', '800', undefined)} title="Negrito"><i className="fas fa-bold" /></button>
                <button className={`se-ic ${st.fontStyle === 'italic' ? 'on' : ''}`} onClick={() => toggle('fontStyle', 'italic', undefined)} title="Itálico"><i className="fas fa-italic" /></button>
                <span className="se-sep" />
                {[['left', 'fa-align-left'], ['center', 'fa-align-center'], ['right', 'fa-align-right']].map(([v, ic]) => (
                  <button key={v} className={`se-ic ${st.align === v ? 'on' : ''}`} onClick={() => toggle('align', v, undefined)} title={`Alinhar ${v}`}><i className={`fas ${ic}`} /></button>
                ))}
              </div>
            </section>
          </>
        )}
        <section>
          <h4>Posição</h4>
          <div className="se-grid2">
            <label>X <input type="number" value={st.x ?? 0} onChange={(e) => set({ x: Number(e.target.value) || 0 })} /></label>
            <label>Y <input type="number" value={st.y ?? 0} onChange={(e) => set({ y: Number(e.target.value) || 0 })} /></label>
          </div>
          <p className="se-hint">Arraste o elemento no slide para mover. Arraste as bordas ou os cantos para redimensionar.</p>
        </section>
        <section>
          <button className="se-btn-reset" onClick={onReset}><i className="fas fa-rotate-left" /> Restaurar este elemento</button>
        </section>
      </div>
    </aside>
  );
}

// ─── Painel de propriedades: ícone, fundo, mídia/iframe e JSON ──
export function PropsPanel({ slide, onPatch, onReplace, onClose }) {
  const bg = slide.background;
  const media = slide.media;
  const [raw, setRaw] = useState('');
  const [rawError, setRawError] = useState('');
  const [pickIcon, setPickIcon] = useState(false);

  useEffect(() => {
    setRaw(JSON.stringify(slide, null, 2));
    setRawError('');
  }, [slide]);

  const setBgType = (type) => {
    if (!type) return onPatch({ background: undefined });
    if (type === 'color') return onPatch({ background: { type, value: '#0a1a12' } });
    if (type === 'video') return onPatch({ background: { type, url: '', loop: true, muted: true } });
    return onPatch({ background: { type, url: '' } });
  };
  const setBgValue = (v) => onPatch({ background: bg.type === 'color' ? { ...bg, value: v } : { ...bg, url: v } });

  const setMediaType = (type) => onPatch({ media: type ? { ...(media || {}), type, url: media?.url || '' } : undefined });
  const setMediaUrl = (url) => onPatch({ media: { ...(media || { type: 'image' }), url } });

  const applyRaw = () => {
    try {
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.layout !== 'string') {
        throw new Error('O slide precisa ser um objeto com o campo "layout".');
      }
      setRawError('');
      if (JSON.stringify(obj) !== JSON.stringify(slide)) onReplace(obj);
    } catch (err) {
      setRawError(err.message);
    }
  };

  return (
    <aside className="se-props" aria-label="Propriedades do slide">
      <header className="se-props-head">
        <strong>Propriedades</strong>
        <button className="se-ic" onClick={onClose} title="Fechar"><i className="fas fa-xmark" /></button>
      </header>

      <div className="se-props-body">
        <section>
          <h4>Ícone do slide</h4>
          <button type="button" className="se-icon-btn" onClick={() => setPickIcon(true)}>
            <span className="se-icon-btn-prev">{slide.icon ? <i className={`fas ${slide.icon}`} /> : <i className="fas fa-plus" />}</span>
            <span>{slide.icon || 'Escolher ícone'}</span>
          </button>
          {pickIcon && (
            <IconPicker
              value={slide.icon}
              title="Ícone do slide"
              onPick={(name) => onPatch({ icon: name })}
              onClose={() => setPickIcon(false)}
            />
          )}
        </section>

        <section>
          <h4>Fundo</h4>
          <div className="se-pair">
            <select value={bg?.type || ''} onChange={(e) => setBgType(e.target.value)}>
              {BG_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {bg?.type === 'color' && <input type="color" value={bg.value || '#000000'} onChange={(e) => setBgValue(e.target.value)} />}
            {(bg?.type === 'image' || bg?.type === 'video') && (
              <input type="text" placeholder="URL ou escolha abaixo" value={bg.url || ''} onChange={(e) => setBgValue(e.target.value)} />
            )}
          </div>
          {(bg?.type === 'image' || bg?.type === 'video') && <AssetGrid kind={bg.type} value={bg.url} onPick={setBgValue} />}
        </section>

        <section>
          <h4>Mídia / Iframe</h4>
          <div className="se-pair">
            <select value={media?.type || ''} onChange={(e) => setMediaType(e.target.value)}>
              {MEDIA_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {media && (
              <input
                type="text"
                placeholder={media.type === 'iframe' ? 'https://…' : 'URL ou escolha abaixo'}
                value={media.url || ''}
                onChange={(e) => setMediaUrl(e.target.value)}
              />
            )}
          </div>
          {(media?.type === 'image' || media?.type === 'video') && <AssetGrid kind={media.type} value={media.url} onPick={setMediaUrl} />}
          <p className="se-hint">Para um slide só com a mídia, use o layout <code>media</code> ou <code>iframe</code>. Alguns sites bloqueiam iframe.</p>
        </section>

        <section>
          <h4>JSON do slide (avançado)</h4>
          <textarea className="se-raw" rows={10} spellCheck={false} value={raw} onChange={(e) => setRaw(e.target.value)} onBlur={applyRaw} />
          {rawError && <p className="se-error">{rawError}</p>}
        </section>
      </div>
    </aside>
  );
}
