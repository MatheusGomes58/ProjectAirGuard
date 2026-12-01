import { useState } from 'react';
import { SLIDE_ASSETS } from './slideLayouts.jsx';

const fileOf = (p) => String(p || '').split(/[?#]/)[0].split('/').pop().toLowerCase();

// Seletor de foto/vídeo: grade com os arquivos do projeto (src/img/slides, prototipo, team, src/video)
// e campo para colar uma URL. kind: 'image' | 'video' | 'any'.
export default function MediaPicker({ value, kind = 'image', title = 'Trocar mídia', onPick, onClose }) {
  const [url, setUrl] = useState('');
  const [urlType, setUrlType] = useState('image');
  const items = SLIDE_ASSETS.filter((a) => kind === 'any' || a.kind === kind);

  return (
    <div className="se-icon-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="se-icon-modal" role="dialog" aria-label={title} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}>
        <header className="se-icon-head">
          <strong>{title}</strong>
          <button type="button" className="se-ic" onClick={onClose} title="Fechar"><i className="fas fa-xmark" /></button>
        </header>

        <div className="se-icon-body">
          {items.length ? (
            <div className="se-assets se-assets-lg">
              {items.map((a) => (
                <button
                  type="button"
                  key={a.path}
                  className={`se-asset ${fileOf(value) === a.name.toLowerCase() ? 'on' : ''}`}
                  title={a.name}
                  onClick={() => { onPick(a.path, a.kind); onClose(); }}
                >
                  {a.kind === 'image' ? <img src={a.url} alt="" loading="lazy" /> : <i className="fas fa-film" />}
                  <span>{a.name}</span>
                </button>
              ))}
            </div>
          ) : <p className="se-hint">Nenhum arquivo encontrado. Cole uma URL abaixo.</p>}
        </div>

        <footer className="se-icon-foot">
          <div className="se-icon-custom">
            {kind === 'any' && (
              <select className="se-sel" value={urlType} onChange={(e) => setUrlType(e.target.value)} title="Tipo da URL">
                <option value="image">Imagem</option>
                <option value="video">Vídeo</option>
                <option value="iframe">Iframe</option>
              </select>
            )}
            <input
              type="text"
              placeholder="Ou cole uma URL (https://…)"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) { onPick(url.trim(), kind === 'any' ? urlType : kind); onClose(); } }}
            />
            <button type="button" className="se-ic se-ic-wide" disabled={!url.trim()} onClick={() => { onPick(url.trim(), kind === 'any' ? urlType : kind); onClose(); }}>Usar</button>
          </div>
        </footer>
      </div>
    </div>
  );
}
