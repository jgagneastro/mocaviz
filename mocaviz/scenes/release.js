// Only the scientific articles opt into these controls. Other embeds
// (including report thumbnails) keep their own camera and language defaults.
export function isRelease(params) {
  return params.get('embed') === '1' && params.get('release') === '1';
}

const origins = ['https://mocadb.ca', 'https://www.mocadb.ca'];

export function connectRelease(host, switchSpace, setConfidence) {
  if (host.parent === host) return;
  host.addEventListener('message', ({ source, origin, data }) => {
    if (source !== host.parent || !origins.includes(origin) || data?.type !== 'mocadb:release-view') return;
    const { setting, value } = data;
    if (setting === 'space' && ['xyz', 'uvw'].includes(value)) switchSpace(value);
    if (setting === 'confidence' && ['high', 'strong', 'all'].includes(value)) setConfidence?.(value);
  });
  // The article deliberately suppresses the referrer. Never use a wildcard
  // target or exchange data, URLs or session state with the parent.
  const ancestor = host.location.ancestorOrigins?.[0];
  for (const origin of origins) {
    if (!ancestor || ancestor === origin) host.parent.postMessage('mocadb:release-ready', origin);
  }
}

export function prepareRelease(params, camera) {
  if (!isRelease(params)) return false;
  // Set the initial speed just once, before orbit() takes ownership.
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) camera.spinRate = .065;
  if (document.documentElement.lang !== 'fr') return false;
  translateControls();
  return true;
}

function translateControls() {
  const labels = {
    'Frame stage': 'Cadrer', 'Frame all staged groups': 'Cadrer toutes les associations',
    'Display settings': 'Options d’affichage', Display: 'Affichage',
    'Positions in parsecs': 'Positions en parsecs', 'Velocities in km/s': 'Vitesses en km/s',
    'Orbits on each side': 'Durée des trajectoires de part et d’autre', Off: 'Aucune',
    'Follow stage mean': 'Suivre le centre', 'Cloud detail': 'Résolution des nuages',
    Fast: 'Rapide', Balanced: 'Moyenne', High: 'Élevée', 'Member stars': 'Étoiles membres',
    Labels: 'Étiquettes', '68% & 95% contours': 'Contours à 68 et 95 %',
    'Galactic grid': 'Grille galactique', 'Milky Way': 'Voie lactée', 'Density opacity': 'Opacité de la densité',
    'Play backward': 'Reculer', 'Pause time': 'Suspendre le défilement', 'Play forward': 'Avancer',
    'Playback speed': 'Vitesse de lecture', 'Time range': 'Intervalle', 'Time controls': 'Temps',
    'Return to the present': 'Revenir au présent', Now: 'Présent', 'Present day': 'Présent',
    'Time relative to today in Myr': 'Temps par rapport au présent en Ma',
    'Loading BANYAN Σ…': 'Chargement de BANYAN Σ…', 'Loading association models…': 'Chargement des modèles…',
    'Start rotation': 'Démarrer la rotation', 'Zoom out': 'Zoom arrière', 'Zoom in': 'Zoom avant',
    Camera: 'Caméra', 'Center Sun': 'Centrer le Soleil', 'Center on the Sun': 'Centrer le Soleil',
    'Center on the Sun at current zoom': 'Centrer le Soleil au niveau de zoom actuel',
    'Near Sun': 'Voisinage solaire', 'Fit all matching groups': 'Cadrer toutes les associations', 'Fit all': 'Tout cadrer',
    'Reset camera': 'Réinitialiser la caméra', 'Restore initial view': 'Rétablir la vue initiale',
    'Staged Galactic associations. Drag to rotate, scroll to zoom, Shift-drag to pan.':
      'Associations galactiques. Glisser pour pivoter, utiliser la molette pour zoomer et Maj + glisser pour déplacer la vue.',
  };
  function translate(text) {
    const key = text.trim().replace(/ \((R|Space|Enter)\)$/, '');
    if (Object.hasOwn(labels, key)) {
      return text.replace(key, labels[key]).replace('(Space)', '(Espace)').replace('(Enter)', '(Entrée)');
    }
    return /^[±\d.]+ (Myr|Gyr)(\/s)?$/.test(key) ? text.replace('Myr', 'Ma').replace('Gyr', 'Ga') : text;
  }
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    const value = translate(node.data);
    if (node.data !== value) node.data = value;
  }
  for (const el of document.querySelectorAll('[title], [aria-label]')) {
    for (const attr of ['title', 'aria-label']) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, translate(el.getAttribute(attr)));
    }
  }
}
