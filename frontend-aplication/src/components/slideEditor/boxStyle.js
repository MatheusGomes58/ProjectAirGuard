// Estilo por elemento do slide. Fica em slide.styles[caminho], por exemplo:
//   "title":      { x: 40, y: -10, fontFamily: "Poppins", fontSize: 54, color: "#fff" }
//   "media":      { x: 0, y: 0, w: 640, h: 360 }
//   "items.2":    { x: 12, y: 0 }
// x/y são deslocamentos em px a partir da posição original do layout; w/h em px.

export const FONT_OPTIONS = [
  { label: 'Padrão do slide', value: '' },
  { label: 'Inter', value: "'Inter', system-ui, sans-serif" },
  { label: 'Poppins', value: "'Poppins', sans-serif" },
  { label: 'Montserrat', value: "'Montserrat', sans-serif" },
  { label: 'Roboto', value: "'Roboto', sans-serif" },
  { label: 'Playfair Display (serifa)', value: "'Playfair Display', serif" },
  { label: 'Lora (serifa)', value: "'Lora', serif" },
  { label: 'Oswald (condensada)', value: "'Oswald', sans-serif" },
  { label: 'Space Mono (mono)', value: "'Space Mono', monospace" },
  { label: 'Pacifico (manuscrita)', value: "'Pacifico', cursive" },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Arial', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Courier', value: "'Courier New', monospace" },
];

const GOOGLE_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900'
  + '&family=Poppins:wght@400;600;700;800&family=Montserrat:wght@400;600;700;800'
  + '&family=Roboto:wght@400;500;700&family=Playfair+Display:wght@400;700;800'
  + '&family=Lora:wght@400;600;700&family=Oswald:wght@400;600;700'
  + '&family=Space+Mono:wght@400;700&family=Pacifico&display=swap';

let fontsLoaded = false;
// Carrega as fontes do Google só quando o editor é aberto (ou um slide usa fonte própria).
export const ensureFonts = () => {
  if (fontsLoaded || typeof document === 'undefined') return;
  fontsLoaded = true;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = GOOGLE_FONTS_HREF;
  document.head.appendChild(link);
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

// Converte slide.styles[path] em CSS inline.
export const boxCss = (st) => {
  if (!st) return undefined;
  const css = {};
  const x = num(st.x) || 0;
  const y = num(st.y) || 0;
  if (x || y) css.transform = `translate(${x}px, ${y}px)`;
  if (num(st.w)) { css.width = `${st.w}px`; css.maxWidth = 'none'; css.flex = '0 0 auto'; }
  if (num(st.h)) { css.height = `${st.h}px`; css.maxHeight = 'none'; }
  if (st.fontFamily) css.fontFamily = st.fontFamily;
  if (num(st.fontSize)) css.fontSize = `${st.fontSize}px`;
  if (st.fontWeight) css.fontWeight = st.fontWeight;
  if (st.fontStyle) css.fontStyle = st.fontStyle;
  if (st.color) { css.color = st.color; css.WebkitTextFillColor = st.color; }
  if (st.align) css.textAlign = st.align;
  return Object.keys(css).length ? css : undefined;
};

export const usesCustomFont = (slide) =>
  Object.values(slide?.styles || {}).some((s) => s && s.fontFamily);
