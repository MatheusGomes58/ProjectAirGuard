// Ícones Font Awesome 6 (Free, estilo "fas") usados no seletor do editor de slides.
// O projeto carrega o FA 6.5.0 pelo index.html. Para incluir outro ícone, basta
// adicionar o nome aqui; qualquer nome também pode ser digitado manualmente no seletor.
export const ICON_GROUPS = [
  {
    label: 'Ar e ambiente',
    icons: ['fa-wind', 'fa-leaf', 'fa-seedling', 'fa-tree', 'fa-earth-americas', 'fa-globe', 'fa-cloud', 'fa-cloud-sun',
      'fa-smog', 'fa-temperature-half', 'fa-temperature-high', 'fa-temperature-low', 'fa-droplet', 'fa-fire', 'fa-sun',
      'fa-moon', 'fa-snowflake', 'fa-recycle', 'fa-lungs', 'fa-mask-face', 'fa-industry', 'fa-house-chimney'],
  },
  {
    label: 'Alertas e saúde',
    icons: ['fa-triangle-exclamation', 'fa-circle-exclamation', 'fa-skull-crossbones', 'fa-skull', 'fa-bell', 'fa-shield-halved',
      'fa-heart-pulse', 'fa-heart', 'fa-hand-holding-heart', 'fa-stethoscope', 'fa-user-doctor', 'fa-kit-medical',
      'fa-biohazard', 'fa-radiation', 'fa-ban', 'fa-lock'],
  },
  {
    label: 'Tecnologia',
    icons: ['fa-microchip', 'fa-wifi', 'fa-network-wired', 'fa-sitemap', 'fa-server', 'fa-database', 'fa-cloud-arrow-up',
      'fa-code', 'fa-terminal', 'fa-laptop-code', 'fa-mobile-screen', 'fa-display', 'fa-tv', 'fa-robot', 'fa-brain',
      'fa-bolt', 'fa-plug', 'fa-battery-full', 'fa-gauge-high', 'fa-sliders', 'fa-gear', 'fa-toolbox', 'fa-screwdriver-wrench',
      'fa-tower-broadcast', 'fa-satellite-dish', 'fa-memory', 'fa-camera'],
  },
  {
    label: 'Interface',
    icons: ['fa-house', 'fa-user', 'fa-users', 'fa-user-group', 'fa-id-card', 'fa-envelope', 'fa-phone', 'fa-link',
      'fa-magnifying-glass', 'fa-eye', 'fa-star', 'fa-flag', 'fa-bookmark', 'fa-thumbs-up', 'fa-lightbulb', 'fa-key',
      'fa-calendar', 'fa-clock', 'fa-location-dot', 'fa-map', 'fa-compass'],
  },
  {
    label: 'Gráficos e dados',
    icons: ['fa-chart-line', 'fa-chart-bar', 'fa-chart-pie', 'fa-chart-simple', 'fa-gauge', 'fa-table', 'fa-list-check',
      'fa-clipboard-list', 'fa-file-lines', 'fa-book-open', 'fa-graduation-cap', 'fa-flask', 'fa-microscope', 'fa-dna', 'fa-atom'],
  },
  {
    label: 'Ações e símbolos',
    icons: ['fa-circle-check', 'fa-check', 'fa-check-double', 'fa-xmark', 'fa-plus', 'fa-minus', 'fa-arrow-right',
      'fa-arrow-left', 'fa-arrow-up', 'fa-arrow-down', 'fa-rotate', 'fa-play', 'fa-pause', 'fa-bullseye', 'fa-rocket',
      'fa-puzzle-piece', 'fa-handshake', 'fa-trophy', 'fa-medal', 'fa-circle-dot', 'fa-circle-info', 'fa-question'],
  },
];

export const ALL_ICONS = ICON_GROUPS.flatMap((g) => g.icons);

// Normaliza o que o usuário digitou: "fas fa-wind", "fa-solid fa-wind", "wind" -> "fa-wind"
export const normalizeIcon = (raw) => {
  const token = String(raw || '').trim().split(/\s+/).filter((t) => t.startsWith('fa-') && !/^fa-(solid|regular|brands|fw)$/.test(t)).pop();
  if (token) return token;
  const bare = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  return bare ? `fa-${bare.replace(/^fa-/, '')}` : '';
};
