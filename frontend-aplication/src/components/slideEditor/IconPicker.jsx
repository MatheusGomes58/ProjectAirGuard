import { useState, useMemo, useEffect, useRef } from 'react';
import { ICON_GROUPS, ALL_ICONS, normalizeIcon } from './iconList.js';

// Seletor de ícones: busca, grade por categoria e campo para digitar qualquer nome FA.
export default function IconPicker({ value, title = 'Escolher ícone', onPick, onClose }) {
  const [query, setQuery] = useState('');
  const [custom, setCustom] = useState('');
  const searchRef = useRef(null);

  useEffect(() => { searchRef.current?.focus(); }, []);

  const q = query.trim().toLowerCase().replace(/^fa-/, '');
  const filtered = useMemo(() => {
    if (!q) return null;
    return ALL_ICONS.filter((n) => n.replace(/^fa-/, '').includes(q));
  }, [q]);

  const pick = (name) => { onPick(name || undefined); onClose(); };
  const customName = normalizeIcon(custom);

  const Cell = ({ name }) => (
    <button
      type="button"
      className={`se-icon-cell ${value === name ? 'on' : ''}`}
      onClick={() => pick(name)}
      title={name}
    >
      <i className={`fas ${name}`} />
    </button>
  );

  return (
    <div className="se-icon-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="se-icon-modal" role="dialog" aria-label={title} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}>
        <header className="se-icon-head">
          <strong>{title}</strong>
          <button type="button" className="se-ic" onClick={onClose} title="Fechar"><i className="fas fa-xmark" /></button>
        </header>

        <div className="se-icon-search">
          <i className="fas fa-magnifying-glass" />
          <input ref={searchRef} type="text" placeholder="Buscar (ex.: wind, bell, chart)" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>

        <div className="se-icon-body">
          {filtered ? (
            filtered.length
              ? <div className="se-icon-grid">{filtered.map((n) => <Cell key={n} name={n} />)}</div>
              : <p className="se-hint">Nenhum ícone com “{query}”. Use o campo abaixo para digitar o nome exato.</p>
          ) : (
            ICON_GROUPS.map((g) => (
              <section key={g.label}>
                <h5>{g.label}</h5>
                <div className="se-icon-grid">{g.icons.map((n) => <Cell key={n} name={n} />)}</div>
              </section>
            ))
          )}
        </div>

        <footer className="se-icon-foot">
          <div className="se-icon-custom">
            <span className="se-icon-preview">{customName ? <i className={`fas ${customName}`} /> : <i className="fas fa-question" />}</span>
            <input
              type="text"
              placeholder="Outro nome (ex.: fa-bolt)"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && customName) pick(customName); }}
            />
            <button type="button" className="se-ic se-ic-wide" disabled={!customName} onClick={() => pick(customName)}>Usar</button>
          </div>
          <button type="button" className="se-ic se-ic-wide" onClick={() => pick('')} disabled={!value}>Sem ícone</button>
        </footer>
      </div>
    </div>
  );
}
