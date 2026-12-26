import { isRelease, prepareRelease, connectRelease } from './release.js?v=1';
import {
  initialCamera,
  projectFocus,
  rotationShortcut,
  atCurrentZoom,
  beginGesture,
  finishGesture,
  prefersCanvas,
  size,
  line,
  grid,
  compass,
  sun,
  contourLayer,
  orbitLine,
  normalize,
} from './map.js?grid=2';
import { timeline } from './timeline.js?epoch=1';
import { filterModels, filterPanel } from './filters.js?families=2';
import {
  frame,
  inSpace,
  projectVelocity,
  velocityMembers,
  velocityExtent,
  drawRVLines,
  scene,
  hit,
  groupsAt,
  renderer,
  HoverIntent,
  fadeTo,
  updatePreviews,
} from './density.js';
import { polarSky } from './sky.js';
import { dustLayer } from './dust.js';
import { drawArms } from './arms.js';
import { loadManifest, loadModels, loadMembers, snapshot } from './catalog.js';
import { fitKey, flagNote, defaultKey, releaseGuide } from './triage.js';

const candidateEdition = document.documentElement.hasAttribute('data-candidates');
let candidates, publicLayer;
const $ = (id) => document.getElementById(id);
const view = $('view'),
  front = view.getContext('2d'),
  sky = $('sky'),
  panorama = sky.getContext('2d'),
  reference = $('reference'),
  back = reference.getContext('2d');
projectFocus(view);
const density = $('density'),
  map = $('map');
const selectionHint = document.querySelector('footer .selectionHint');
const params = new URLSearchParams(location.search);
let space = params.get('space') === 'uvw' ? 'uvw' : 'xyz';
const velocityView = () => space === 'uvw';
const nearScale = () => (velocityView() ? 25 : 135);
const software = prefersCanvas(params);
const paintModels = renderer(density, software);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const fmt = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const pc = (n) =>
  n >= 1000
    ? (n / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' kpc'
    : n.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' pc';
const speedText = (n) =>
  Number(n.toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' km/s';
const measure = (n) => (velocityView() ? speedText(n) : pc(n));
const axesText = (a, unit) => a.map((v) => Number(v.toPrecision(3))).join(' · ') + ' ' + unit;
const ageText = (g) =>
  g.age
    ? Number(g.age.toPrecision(3)).toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' Myr'
    : 'Unknown';
let exploring = false;
const home = initialCamera(5530);
const embedded = params.get('embed') === '1';
if (embedded && !velocityView()) Object.assign(home, {scale: 5500, yaw: Math.PI-.08, tilt: Math.PI/2 - .043});
const camera = { ...home };
const french = prepareRelease(params, camera);
const options = {
  components: false,
  isolate: false,
  rims: true,
  adaptive: true,
  sparse: true,
  lineRange: 50,
  opacity: 0.9,
  stars: true,
  velocity: false,
  labels: true,
  grid: true,
  panorama: true,
};
const state = {
  rows: [],
  all: [],
  groups: [],
  items: [],
  selected: null,
  hover: null,
  auto: null,
  age: false,
};
let rotation,
  skySphere,
  poles,
  manifest,
  set,
  fullScale,
  requestID = 0,
  visible = true;
// A filter may temporarily hide the pinned group from the renderer and
// orbit integrator. Its card and bookmark still belong to the user.
let pinned = null;
let pointer = null,
  drag = null,
  gesture = null,
  returnTo = null,
  flight = null,
  raf = 0;
let w = 0,
  h = 0,
  ratio = 1,
  F;
const touches = new Map(),
  cache = new Map(),
  revealed = new Map(),
  previews = new Map();
const groupHover = new HoverIntent(),
  starHover = new HoverIntent(6);
// Young in gold. Each stop spans half a decade in age, starting at 1 Myr.
const colors = [
  '#fffdd0',
  '#fff790',
  '#ffda41',
  '#ff9a20',
  '#fa4e2d',
  '#e72379',
  '#a442d8',
  '#7341c5',
  '#53479b',
];
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const stops = colors.map(rgb);
map.style.setProperty('--age-colors', colors.join(','));

function byAge(age) {
  if (!(age > 0)) return '#9ba8b9';
  const x = clamp(Math.log10(age) * 2, 0, 8);
  const i = Math.min(7, Math.floor(x)),
    t = x - i;
  return (
    '#' +
    stops[i]
      .map((c, j) =>
        Math.round(255 * (c + (stops[i + 1][j] - c) * t))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
function colorize(age) {
  state.age = age;
  for (const g of state.all) {
    g.hex = age ? byAge(g.age) : g.color;
    g.rgb = rgb(g.hex);
  }
  $('groups').setAttribute('aria-pressed', String(!age));
  $('ages').setAttribute('aria-pressed', String(age));
  $('scaleAge').hidden = !age;
  if (pinned) $('chip').style.background = pinned.hex;
  labelKey = '';
  schedule();
}
function schedule() {
  if (!raf && visible && !document.hidden) raf = requestAnimationFrame(draw);
}
const dust = dustLayer({ params, software, schedule, bookmark });
let followOffset = [0, 0, 0];
const time = timeline({
  state,
  loadMembers,
  showStars: () => options.stars,
  schedule,
  bookmark,
  refresh(restored = false) {
    if (restored && state.selected) {
      followOffset = [0, 0, 0];
      camera.center = state.selected.center.slice();
    }
    labelKey = '';
    if (state.selected) updateMetrics(state.selected);
  },
});
function setRunning(running) {
  const el = $('rotate'),
    s = running ? 'Pause' : french ? 'Démarrer' : 'Start';
  const label = french ? (running ? 'Suspendre la rotation' : 'Démarrer la rotation') : s + ' rotation';
  el.querySelector('use').setAttribute('href', running ? '#pauseIcon' : '#playIcon');
  el.querySelector('span').textContent = s;
  el.title = label + ' (R)';
  el.setAttribute('aria-label', label);
  schedule();
}
rotation = GalacticXYZ.orbit(camera, { render: schedule, onRotationChange: setRunning });
setRunning(rotation.rotating);
new IntersectionObserver(([e]) => {
  visible = e.isIntersecting;
  time.suspend();
  rotation.enable(visible && !!state.groups.length);
  if (visible) schedule();
}).observe(view);
document.addEventListener('visibilitychange', () => {
  time.suspend();
  schedule();
});
new ResizeObserver(schedule).observe(map);

function selectedOrbit() {
  const arc = time.orbit(Number($('trail').value));
  const key = $('orbitKey');
  if (!arc) {
    if (!key.hidden) key.hidden = true;
    return;
  }
  if (key.hidden) key.hidden = false;
  const color = state.selected.hex;
  if (key.style.getPropertyValue('--orbit-color') !== color)
    key.style.setProperty('--orbit-color', color);
  const span = arc.span + ' Myr';
  if ($('orbitSpan').textContent !== span) $('orbitSpan').textContent = span;
  orbitLine(front, F, color, arc.past, false);
  orbitLine(front, F, color, arc.future, true);
  const [x, y] = F.project(state.selected.center);
  front.beginPath();
  front.arc(x, y, 3.6, 0, Math.PI * 2);
  front.fillStyle = color;
  front.fill();
  front.lineWidth = 1.6;
  front.strokeStyle = '#07111c';
  front.stroke();
}

function velocityArrow() {
  const v = !velocityView() && options.velocity && !flight && projectVelocity(state.selected, F);
  const key = $('velocityScale');
  if (!v || !v.speed || v.x < 0 || v.y < 0 || v.x > w || v.y > h) {
    if (!key.hidden) key.hidden = true;
    return;
  }
  if (key.hidden) key.hidden = false;
  const width = Number(v.pixels.toFixed(2)) + 'px';
  const legend = Number(v.unit.toPrecision(3)) + ' km/s';
  if (key.firstElementChild.style.width !== width) key.firstElementChild.style.width = width;
  if (key.lastElementChild.textContent !== legend) key.lastElementChild.textContent = legend;

  // The dark outline keeps the shaft readable through a bright cluster core.
  const length = Math.hypot(v.dx, v.dy);
  const ink = '#0b101b',
    light = '#ffffff';
  front.save();
  front.translate(v.x, v.y);
  front.lineJoin = 'round';
  front.lineCap = 'round';
  const endOn = length <= 12;
  if (!endOn) {
    front.save();
    front.rotate(Math.atan2(v.dy, v.dx));
    const head = Math.min(15, length * 0.48);
    front.beginPath();
    front.moveTo(0, -1.65);
    front.lineTo(length - head * 0.86, -1.65);
    front.lineTo(length - head, -head * 0.43);
    front.lineTo(length, 0);
    front.lineTo(length - head, head * 0.43);
    front.lineTo(length - head * 0.86, 1.65);
    front.lineTo(0, 1.65);
    front.closePath();
    front.lineWidth = 3.5;
    front.strokeStyle = ink;
    front.stroke();
    front.fillStyle = light;
    front.fill();
    front.restore();
  }
  front.beginPath();
  front.arc(0, 0, endOn ? 8 : 5, 0, Math.PI * 2);
  front.fillStyle = ink;
  front.fill();
  front.strokeStyle = ink;
  front.lineWidth = 5;
  front.stroke();
  front.strokeStyle = light;
  front.lineWidth = 2;
  front.stroke();
  if (endOn && v.depth < 0) {
    line(front, [-3, -3], [3, 3], light, 2);
    line(front, [-3, 3], [3, -3], light, 2);
  } else {
    front.fillStyle = endOn ? light : state.selected.hex;
    front.beginPath();
    front.arc(0, 0, 2.5, 0, Math.PI * 2);
    front.fill();
  }
  front.restore();
}

function sourceText(g) {
  if (candidates) return 'Public set 32 · ' + fmt(g.nXYZ) + ' candidates';
  return g.source ? 'Reference stars · BSMDID 23' : 'No reference stars';
}

// Sweeping over many neighbors must not evict the selected group's data.
function remember(entries, key, value, limit, pinned) {
  entries.set(key, value);
  if (entries.size <= limit) return;
  for (const candidate of entries.keys()) {
    if (candidate !== pinned) {
      entries.delete(candidate);
      break;
    }
  }
}
const memberKey = (g) => g.release + '/' + g.space + '/' + g.source + '/' + g.id + '/' + g.revision;
function requestMembers(g, visible = true) {
  if (time.active()) {
    if (!g.n) return;
    const points = time.stars(g, visible);
    return points && { points, lines: [] };
  }
  if (!g.nXYZ) return;
  if (g.pending || g.error) return;
  const key = memberKey(g);
  if (cache.has(key)) return cache.get(key);
  if (candidates) {
    const sample = candidates.rows(g);
    remember(cache, key, sample, 64, state.selected && memberKey(state.selected));
    return sample;
  }
  // Time mode can change g.n while a static UVW request is in flight.
  const expected = g.n;
  g.pending = true;
  loadMembers(g)
    .then((rows) => {
      if (rows.length !== g.nXYZ) throw Error('Roster count mismatch');
      const stars = g.space === 'uvw'
        ? velocityMembers(rows)
        : { points: rows.map(([name, x, y, z]) => ({ name, pos: [x, y, z] })), lines: [] };
      if (stars.points.length !== expected) throw Error('Member coordinate count mismatch');
      remember(cache, key, stars, 64, state.selected && memberKey(state.selected));
    })
    .catch((error) => {
      g.error =
        error.message === 'Rebuild local member observables'
          ? error.message
          : 'Member data unavailable';
    })
    .finally(() => {
      g.pending = false;
      schedule();
    });
}

// Use both projected proximity and proximity in the active space. An approach by zoom or
// pan needs no pointer movement. A parked cursor never acquires a new group.
function proximity(items) {
  if (state.selected) return items.some((o) => o.g === state.selected) ? state.selected : null;
  if (!exploring) return null;
  let auto = null,
    best = Infinity;
  for (const o of items) {
    const dx = o.x - w / 2,
      dy = o.y - h / 2;
    if (o.r < Math.min(w, h) * 0.085 || Math.hypot(dx, dy) > Math.min(w, h) * 0.22) continue;
    const d = Math.hypot(dx, dy, o.depth * F.px);
    if (d < best && d < Math.max(o.r * 1.9, Math.min(w, h) * 0.13)) {
      best = d;
      auto = o.g;
    }
  }
  return auto;
}
const crowding = (count) => clamp((1200 / Math.max(1, count)) ** 0.38, 0.35, 1);
function members(active, now) {
  const desired = new Set();
  if (options.stars) {
    if (active?.n && (!candidates || candidates.models())) desired.add(active);
    if (state.selected?.nXYZ && ((velocityView() && !time.active()) ||
        state.items.some((o) => o.g === state.selected)))
      desired.add(state.selected);
    if (state.auto?.n && (!candidates || candidates.models())) desired.add(state.auto);
  }
  for (const g of desired) {
    if (!revealed.has(g)) revealed.set(g, {});
  }
  const projected = [];
  let count = 0, lineCount = 0, visibleLines = 0;
  for (const [g, s] of revealed) {
    const stars = requestMembers(g, desired.has(g));
    const selected = g === state.selected;
    let target = 0;
    if (desired.has(g) && stars) {
      if (selected) target = 1;
      else if (g === state.auto) target = g === state.hover ? 0.32 : 0.24;
      else target = 0.22;
    }
    // Only speed up the arrival of hovered stars. Preserve the subdued
    // preview brightness, label timing and the slower departure.
    const entering = g === state.hover && target > (s.value ?? 0);
    if (fadeTo(s, target, now, selected ? 240 : entering ? 350 : 500)) schedule();
    if (!s.value && !desired.has(g)) {
      revealed.delete(g);
      continue;
    }
    if (!stars) continue;
    const spread = clamp((g.radius * F.px) / 36, 0.16, 1);
    const staticVelocity = selected && velocityView() && !time.active();
    const weight = s.value * (staticVelocity ? 1 : spread);
    if (staticVelocity && options.stars) {
      lineCount = stars.lines.length;
      visibleLines = drawRVLines(front, F, stars.lines, options.lineRange, g.hex, weight);
    }
    for (const star of stars.points) {
      const [x, y, depth] = F.project(star.pos);
      if (x < 0 || x > w || y < 0 || y > h) continue;
      projected.push({ r: star, x, y, depth, g, weight });
      if (g === state.selected) count++;
    }
  }
  projected.sort((a, b) => a.depth - b.depth);
  // Adding even a very rich preview must leave selected sprites unchanged.
  const selectedCrowding = crowding(count);
  const totalCrowding = crowding(projected.length);
  front.save();
  front.globalCompositeOperation = 'screen';
  for (const p of projected) {
    const crowded = p.g === state.selected ? selectedCrowding : totalCrowding;
    const z = clamp(p.depth / F.scale, -1, 1),
      size = (w < 550 ? 8 : 11) * (1 + 0.28 * z) * crowded *
        (p.g === state.selected && velocityView() && !time.active() ? 1.32 : 1);
    front.globalAlpha = clamp((0.88 + 0.15 * z) * p.weight * crowded ** 0.55, 0, 1);
    if (candidates && !p.r.fresh) front.globalAlpha *= count > 900 ? .36 : .7;
    if (p.r.fresh) front.globalAlpha = Math.max(front.globalAlpha, .68 * p.weight);
    front.drawImage(GalacticXYZ.starLight(p.g.hex), p.x - size, p.y - size, size * 2, size * 2);
    if (p.r.fresh) {
      front.strokeStyle = p.g.hex;
      front.lineWidth = 1.45;
      front.beginPath();
      front.arc(p.x, p.y, Math.max(4, size * .51), 0, 2 * Math.PI);
      front.stroke();
    }
  }
  front.restore();
  if (state.selected) {
    const g = state.selected;
    let info = '';
    if (!options.stars) info = 'Member layer off';
    else if (candidates) {
      const current = requestMembers(g);
      info = fmt(current?.points.length || 0) + (velocityView() ? ' UVW' : ' XYZ') + ' · ' + fmt(count) + ' on screen';
    }
    else if (time.active() && g.n) {
      info = time.memberStatus(g) || fmt(g.n) + ' model orbits · ' + fmt(count) + ' on screen';
    } else if (g.error) info = g.error;
    else if (g.pending) info = french ? 'Chargement des membres…' : 'Loading members…';
    else if (velocityView() && g.nXYZ)
      info = fmt(g.n) + (g.n === 1 ? ' UVW point · ' : ' UVW points · ') + fmt(count) + ' in view';
    else if (!g.n) info = 'No member positions';
    else info = fmt(g.n) + ' of ' + fmt(g.total) + ' with XYZ · ' + fmt(count) + ' on screen';
    metric('onScreen', info);
    $('rvFrames').hidden = !velocityView() || !options.stars || time.active() || !(g.n || lineCount) || !!g.error || !!g.pending;
    $('rvSetting').hidden = !lineCount;
    if (lineCount) {
      $('rvKey').style.color = g.hex;
      metric('rvCount', fmt(lineCount) + (candidates ? ' without a measured RV' : ' without an archive RV'));
      const visible = fmt(visibleLines) + (visibleLines === 1 ? ' line in view' : ' lines in view');
      metric('rvVisible', options.lineRange ? visible : 'Lines hidden');
    }
  }
  return projected;
}

const drawSurfaces = contourLayer(schedule);
function drawContours() {
  if (!options.rims || options.components || flight) return;
  const groups = [...previews.keys()];
  if (state.selected) groups.push(state.selected);
  drawSurfaces(
    front,
    F,
    camera,
    groups,
    options,
    time.active() ? time.epoch : 0,
    time.moving || !!drag,
    state.selected,
    previews,
  );
}
let labelKey = '',
  caption = {};
function annotate(active, stars, now) {
  const label = $('label'),
    object = $('object');
  if (!options.labels || drag || flight) {
    object.hidden = label.hidden = true;
    caption = {};
    starHover.clear();
    return;
  }
  // Newly revealed stars should not steal the association's label on a
  // tiny movement. Ignore old stars that are still fading out underneath.
  const inspect =
    active &&
    !groupHover.pending &&
    (active === state.selected || active !== state.hover || groupHover.movedSinceEntry());
  const nearby = (r) =>
    stars.find((s) => s.g === active && s.r === r && Math.hypot(pointer.x - s.x, pointer.y - s.y) <= 10);
  const star = starHover.sample(
    inspect ? pointer : null,
    now,
    () => GalacticXYZ.pickStar(stars.filter((s) => s.g === active), pointer.x, pointer.y, 8)?.r ?? null,
    nearby,
  );
  if (starHover.pending) schedule();
  const next = star || (active !== state.selected ? active : null);
  // Fade the current caption in place before changing names.
  if (caption.item && caption.item !== next) {
    if (fadeTo(caption, 0, now, next ? 160 : 500)) {
      caption.node.style.opacity = caption.value;
      schedule();
      return;
    }
    caption.node.hidden = true;
    caption = {};
  }
  if (!next) return;
  caption.item = next;
  caption.node = star ? object : label;
  if (fadeTo(caption, 1, now)) schedule();
  caption.node.style.opacity = caption.value;
  if (star) {
    const s = nearby(star);
    object.textContent = s.g.id + ' · ' + s.r.name + ' · ' + measure(Math.hypot(...s.r.pos));
    object.hidden = false;
    object.style.left = clamp(s.x + 14, 8, w - object.offsetWidth - 8) + 'px';
    object.style.top = clamp(s.y - 50, 6, h - 65) + 'px';
    front.save();
    front.globalAlpha = caption.value;
    front.beginPath();
    front.arc(s.x, s.y, 7, 0, Math.PI * 2);
    front.strokeStyle = s.g.hex;
    front.lineWidth = 1.5;
    front.stroke();
    front.restore();
    return;
  }
  const item = state.items.find((o) => o.g === active);
  if (!item) return;
  const [x, y] = pointer && state.hover === active ? [pointer.x, pointer.y] : [item.x, item.y];
  if (x < 0 || y < 0 || x > w || y > h) return;
  if (labelKey !== active.id) {
    const chip = document.createElement('i'),
      title = document.createElement('strong'),
      meta = document.createElement('small');
    chip.style.background = active.hex;
    title.textContent = active.id;
    meta.textContent =
      (velocityView() ? speedText(Math.hypot(...active.center)) + ' · ' : '') +
      pc(active.distance) +
      ' · ' +
      ageText(active) +
      ' · ' +
      (active.n_defining_members != null
        ? fmt(active.n_defining_members) + ' fit members'
        : 'Fit count unknown');
    const source = document.createElement('small');
    source.textContent = sourceText(active);
    label.replaceChildren(chip, title, active.name === active.id ? '' : '  ' + active.name, meta);
    if (active.n && source.textContent.startsWith('Reference')) label.append(source);
    labelKey = active.id;
  }
  label.hidden = false;
  const left = x + 22 + label.offsetWidth > w - 8 ? x - 22 - label.offsetWidth : x + 22;
  label.style.left = clamp(left, 8, w - 8 - label.offsetWidth) + 'px';
  label.style.top = clamp(y - label.offsetHeight - 8, 8, h - 12 - label.offsetHeight) + 'px';
}

let lastSky;
function drawSky() {
  const showSky = !velocityView() && options.panorama;
  if (showSky && candidateEdition && candidates) requestSky();
  poles?.(camera.yaw, camera.tilt, h, showSky && skySphere?.backend!=='model' && !(globalThis.XYZMilkyWay?.available && skySphere?.backend!=='canvas'));
  if (!showSky || !skySphere) {
    if (lastSky) panorama.clearRect(0, 0, w, h);
    lastSky = null;
    return;
  }
  // Unlike the photo, the model follows both the camera target and scale.
  const sample =
    skySphere.backend === 'canvas' && (rotation.rotating || drag) ? Math.min(1, 700 / w) : 1;
  const key = [w, h, ratio, sample, camera.yaw, camera.tilt, camera.scale, camera.center, skySphere.backend, globalThis.XYZMilkyWay?.available].join('/');
  if (lastSky === key) return;
  lastSky = key;
  panorama.clearRect(0, 0, w, h);
  panorama.save();
  panorama.scale(1 / sample, 1 / sample);
  skySphere(panorama, w * sample, h * sample, camera.yaw, camera.tilt, camera);
  panorama.restore();
}

// Isolation is a display choice. Keep the searchable catalogue, filters,
// camera and ongoing orbit calculations intact, even when no group is pinned.
let isolated;
function displayGroups() {
  const next = options.isolate ? state.selected : undefined;
  if (next !== isolated) {
    isolated = next;
    clearHover();
    state.auto = null;
    state.items = [];
    previews.clear();
    for (const g of revealed.keys()) if (g !== state.selected) revealed.delete(g);
    caption = {};
    $('label').hidden = $('object').hidden = true;
    $('showContext').hidden = !options.isolate;
    $('contextNote').textContent = next ? 'Only ' + next.id : 'Models hidden';
  }
  return options.isolate ? (isolated ? [isolated] : []) : state.groups;
}

function draw(now) {
  raf = 0;
  if (!visible || document.hidden) return;
  w = map.clientWidth;
  h = map.clientHeight;
  if (!w || !h) return;
  time.tick(now);
  if (flight) {
    if (flight.track && followingGroup()) flight.to.center = state.selected.center.slice();
    advance(now);
    rememberOffset();
  } else if (followingGroup()) {
    camera.center = state.selected.center.map((x, i) => x + followOffset[i]);
  }
  ratio = Math.min(2, window.devicePixelRatio || 1);
  size(view, w, h, ratio);
  size(sky, w, h, ratio);
  size(reference, w, h, ratio);
  // In a close view many translucent lobes cover the same pixels. Bound
  // software fill cost during playback only. Stars, picking and coordinate
  // transforms always use the full-resolution view.
  const displayed = displayGroups();
  const crowded = displayed.length > 500 && camera.scale < (velocityView() ? 100 : 1200);
  const densityRatio = software && time.moving && crowded ? Math.min(1, 720 / w) : Math.min(1.6, ratio);
  size(density, w, h, densityRatio);
  back.setTransform(ratio, 0, 0, ratio, 0, 0);
  panorama.setTransform(ratio, 0, 0, ratio, 0, 0);
  front.setTransform(ratio, 0, 0, ratio, 0, 0);
  back.clearRect(0, 0, w, h);
  front.clearRect(0, 0, w, h);
  drawSky();
  F = frame(camera, w, h);
  dust.draw(F, {
    time: !$('timeline').hidden,
    uvw: velocityView(),
    moving: !!(drag || flight || gesture),
    rotating: rotation.rotating,
  });
  const armObstacles = $('arms').checked ? [] : null;
  grid(back, F, camera, space, options, front, armObstacles);
  if (armObstacles) {
    const present = !velocityView() && $('timeline').hidden;
    $('armView').hidden = !present;
    $('armNotice').hidden = present;
    if (present) {
      const [sx, sy] = F.project([0, 0, 0]);
      armObstacles.push([0, 0, w, 72], [0, h - 93, w, h], [sx - 42, sy - 45, sx + 42, sy + 45]);
      drawArms(back, F, armObstacles);
    }
  }
  compass(F, space, ratio);
  const result = scene(displayed, F, state.selected, options.adaptive, options.sparse);
  state.items = result.items;
  state.hover = groupHover.sample(
    pointer,
    now,
    () => hit(state.items, pointer.x, pointer.y)?.g ?? null,
    (g) => {
      const item = state.items.find((o) => o.g === g);
      return item && hit([item], pointer.x, pointer.y, g);
    },
  );
  const fading = updatePreviews(previews, state.hover, state.selected, now);
  if (groupHover.pending || fading) schedule();
  state.auto = flight ? null : proximity(state.items);
  const active = candidates && !candidates.models() ? state.selected : state.hover || state.auto;
  const showModels = !candidates || candidates.models();
  paintModels(showModels ? state.items : [], previews, options, F);
  if (showModels) drawContours();
  candidates?.draw(F, camera.center, displayed, state.selected, velocityView(), ratio, options.adaptive);
  state.stars = members(active, now);
  selectedOrbit();
  sun(front, F);
  velocityArrow();
  annotate(active, state.stars, now);
  const counts =
    fmt(result.visible) +
    ' / ' +
    fmt(displayed.length) +
    (french ? ' groupes visibles' :
      options.isolate ? ' selected in view' : filters.count ? ' matches in view' : ' groups in view');
  if ($('counts').textContent !== counts) $('counts').textContent = counts;

  // Start the introduction on the first visible map, after loading or a hidden PE tab.
  if (selectionHint.hidden && result.visible) {
    selectionHint.hidden = false;
    if (candidateEdition) return;
    const intro = selectionHint.cloneNode(true);
    intro.setAttribute('aria-hidden', 'true');
    map.append(intro);
    setTimeout(() => intro.remove(), 3000);
  }
}

function clearHover() {
  pointer = null;
  state.hover = null;
  groupHover.clear();
  starHover.clear();
  if (!drag) view.style.cursor = 'grab';
}
function locationNow() {
  return atCurrentZoom(camera, camera.center);
}
function fly(to, ms = 760, keepScale = false, track = false) {
  clearHover();
  flight = { from: locationNow(), to, start: performance.now(), ms, keepScale, track };
  schedule();
}
function advance(now) {
  const { from, to, start, ms } = flight;
  const t = clamp((now - start) / ms, 0, 1),
    ease = t * t * (3 - 2 * t);
  // Move most of the distance at the widest scale, with a short pullback
  // when jumping between two widely separated associations.
  const separation = Math.hypot(...from.center.map((v, i) => v - to.center[i]));
  const crest = Math.max(from.scale, to.scale, separation * 0.62);
  const peak = flight.keepScale
    ? 0
    : 4 * ease * (1 - ease) * Math.log(crest / Math.max(from.scale, to.scale));
  camera.scale = from.scale * (to.scale / from.scale) ** ease * Math.exp(peak);
  const a = (ease * from.scale) / (ease * from.scale + (1 - ease) * to.scale);
  camera.center = from.center.map((v, i) => v + (to.center[i] - v) * a);
  if (t === 1) {
    Object.assign(camera, to);
    flight = null;
  } else schedule();
}
function bookmark(key, value) {
  const url = new URL(location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  if (url.href !== location.href) history.replaceState(null, '', url);
}
function clearSelected() {
  if (pinned) bookmark('group', null);
  pinned = state.selected = null;
  showOverlaps([]);
  followOffset = [0, 0, 0];
  $('details').hidden = true;
  returnTo = null;
}
function followingGroup() {
  return time.active() && state.selected;
}
function rememberOffset() {
  if (state.selected) followOffset = camera.center.map((v, i) => v - state.selected.center[i]);
}
function showOverlaps(groups) {
  const list = $('overlaps');
  list.hidden = groups.length < 2;
  list.replaceChildren();
  list.onchange = null;
  if (list.hidden) return;
  const title = new Option(fmt(groups.length) + ' groups at last click', '');
  title.disabled = title.selected = true;
  list.append(title);
  groups.forEach((g, i) => {
    list.append(new Option(g.id + ' · ' + measure(Math.hypot(...g.center)), String(i)));
  });
  list.onchange = () => {
    const g = groups[list.value];
    if (g) focusGroup(g, true, groups);
    view.focus({ preventScroll: true });
  };
}
function showGroup(g) {
  followOffset = [0, 0, 0];
  bookmark('group', g.id);
  pinned = g;
  state.selected = state.groups.includes(g) ? g : null;
  $('filteredNote').hidden = !!state.selected;
  $('details').hidden = false;
  $('details').scrollTop = 0;
  $('aid').textContent = g.id;
  $('groupName').textContent = g.id === g.name ? '' : g.name;
  $('age').textContent = ageText(g);
  $('number').textContent = g.n_defining_members == null ? '—' : fmt(g.n_defining_members);
  $('motion').hidden = !g.uvw;
  const note = $('velocityNote');
  const warnings = [];
  if (g.triage) warnings.push(flagNote(g.triage));
  else if (g.needsReview) warnings.push('Proposed fit needs review.');
  if (g.historical) warnings.push('Historically excluded group.');
  if (g.retainedRVs === 0) warnings.push('No retained radial velocities. Radial motion is model-dependent.');
  if (g.retainedRVs === 1) warnings.push('Only one retained radial velocity.');
  note.hidden = !warnings.length;
  note.textContent = warnings.join(' ');
  updateMetrics(g);
  $('origin').textContent = sourceText(g);
  $('onScreen').textContent = '';
  $('chip').style.background = g.hex;
  if (state.selected && options.stars) {
    g.error = null;
    requestMembers(g);
  }
}
function metric(id, value) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}
function updateMetrics(g) {
  metric('distance', pc(g.distance));
  metric('spatialAxes', axesText(g.axes, 'pc'));
  metric('velocityAxes', axesText(g.kinematic.axes, 'km/s'));
  metric('xyz', 'XYZ  (' + g.xyz.map((v) => v.toFixed(1)).join(', ') + ') pc');
  if (g.uvw) {
    metric('speed', Math.hypot(...g.uvw).toFixed(1) + ' km/s');
    g.uvw.forEach((v, i) => {
      metric('uvw'[i], (v > 0 ? '+' : '') + v.toFixed(2).replace('-', '−'));
    });
  }
}
function groupView(g) {
  return { center: g.center.slice(), scale: Math.max(velocityView() ? 0.25 : 2, g.radius * 3.75) };
}
function focusGroup(g, keepZoom = false, overlaps = []) {
  if (!g) return;
  if (!pinned) returnTo = locationNow();
  closeSearch();
  closeSettings();
  showGroup(g);
  showOverlaps(overlaps);
  if (!state.selected) return;
  if (keepZoom) fly(atCurrentZoom(camera, g.center), 320, true, true);
  else fly(groupView(g), 760, false, true);
}
function backFromGroup() {
  const target = returnTo;
  exploring = false;
  clearSelected();
  clearHover();
  if (target) fly(target);
  else schedule();
}
function overview(scale) {
  if (!set) return;
  bookmark('view', scale === nearScale() ? 'near' : scale === fullScale ? 'all' : null);
  exploring = false;
  closeSettings();
  fly({ center: [0, 0, 0], scale });
}
function centerSun() {
  if (!set) return;
  exploring = false;
  closeSearch();
  closeSettings();
  fly({ center: [0, 0, 0], scale: camera.scale }, 430, true);
}
function reset() {
  bookmark('view', null);
  clearHover();
  flight = null;
  exploring = false;
  // Clear the controller's glide before restoring the flickable, still view.
  rotation.setAuto(false);
  Object.assign(camera, home);
  rememberOffset();
  schedule();
}
function shift(dx, dy) {
  exploring = true;
  const { px, right, down } = F;
  camera.center = camera.center.map((v, i) => v - (dx * right[i] + dy * down[i]) / px);
  rememberOffset();
}
function zoom(factor) {
  if (!F || !set) return;
  flight = null;
  if (time.active() && camera.scale / factor > 2 * fullScale) updateExtent();
  const next = clamp(
    camera.scale / factor,
    velocityView() ? 0.015 : 0.2,
    Math.max(fullScale * 2, 1000),
  );
  // Hover is a preview only. Keep the current pivot, including its
  // line-of-sight depth, until a selection or an intentional pan.
  exploring = true;
  camera.scale = next;
  schedule();
}

function point(e) {
  const r = view.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function pinch() {
  const [a, b] = touches.values();
  return {
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
  };
}
view.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h : 1);
    const factor = Math.exp(-clamp(delta, -250, 250) * (e.ctrlKey ? 0.009 : 0.0028));
    zoom(factor);
  },
  { passive: false },
);
view.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 2) return;
  const p = point(e);
  view.setPointerCapture(e.pointerId);
  touches.set(e.pointerId, p);
  clearHover();
  flight = null;
  if (touches.size > 1) {
    gesture = pinch();
    drag.moved = true;
    return;
  }
  drag = beginGesture(camera, rotation, e, p, setRunning, { shiftSelect: true });
});
view.addEventListener('pointermove', (e) => {
  const p = point(e);
  if (!drag) {
    if (e.pointerType === 'touch' || flight) return;
    pointer = p;
    view.style.cursor = e.shiftKey && hit(state.items, p.x, p.y) ? 'pointer' : 'grab';
    schedule();
    return;
  }
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, p);
  if (gesture && touches.size >= 2) {
    const next = pinch();
    shift(next.x - gesture.x, next.y - gesture.y);
    zoom(next.distance / gesture.distance);
    gesture = next;
    return;
  }
  if (drag.id !== e.pointerId) return;
  if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 4) return;
  drag.moved = true;
  view.style.cursor = 'grabbing';
  if (drag.pan) shift(p.x - drag.prev.x, p.y - drag.prev.y);
  else rotation.drag(e);
  drag.prev = p;
  schedule();
});
function release(e, cancel = false) {
  if (!drag || !touches.has(e.pointerId)) return;
  touches.delete(e.pointerId);
  if (touches.size === 1) {
    const [id, p] = touches.entries().next().value;
    gesture = null;
    drag = { id, moved: true, pan: true, prev: p };
    return;
  }
  if (touches.size) return;
  const click = finishGesture(rotation, drag, e, point(e), cancel);
  drag = null;
  gesture = null;
  view.style.cursor = 'grab';
  if (click) {
    const { x, y } = point(e);
    const groups = groupsAt(state.items, x, y);
    if (groups.length) focusGroup(groups[0], true, groups);
  }
  schedule();
}
view.addEventListener('pointerup', (e) => release(e));
for (const event of ['lostpointercapture', 'pointercancel'])
  view.addEventListener(event, (e) => release(e, true));
view.addEventListener('pointerleave', () => {
  clearHover();
  schedule();
});
view.addEventListener('contextmenu', (e) => e.preventDefault());

const input = $('search'),
  results = $('results');
let matches = [],
  cursor = 0;
function search() {
  const q = normalize(input.value);
  const score = (g) =>
    !q
      ? 0
      : g.key === q
        ? 0
        : g.key.startsWith(q)
          ? 1
          : g.alias.startsWith(q)
            ? 2
            : g.key.includes(q)
              ? 3
              : g.alias.includes(q)
                ? 4
                : 5;
  matches = state.groups
    .filter((g) => score(g) < 5)
    .sort((a, b) => score(a) - score(b) || a.distance - b.distance)
    .slice(0, 60);
  cursor = 0;
  results.replaceChildren();
  results.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (!q || !matches.length) {
    const p = document.createElement('p');
    p.textContent = !q
      ? 'Nearest to the Sun'
      : filters.count
        ? 'No matching group within these filters'
        : 'No matching association in this set';
    results.append(p);
  }
  matches.forEach((g, i) => {
    const button = document.createElement('button');
    button.id = 'result' + i;
    button.tabIndex = -1;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(i === cursor));
    const chip = document.createElement('i'),
      id = document.createElement('b'),
      name = document.createElement('span'),
      distance = document.createElement('small');
    chip.style.background = g.hex;
    id.textContent = g.id;
    name.textContent = g.name === g.id ? '' : g.name;
    distance.textContent = pc(g.distance);
    button.append(chip, id, name, distance);
    button.onclick = () => focusGroup(g);
    results.append(button);
  });
  if (matches.length) input.setAttribute('aria-activedescendant', 'result0');
  else input.removeAttribute('aria-activedescendant');
}
function closeSearch() {
  results.hidden = true;
  input.value = '';
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  input.blur();
}
input.addEventListener('focus', search);
input.addEventListener('input', search);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    focusGroup(matches[cursor]);
  }
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeSearch();
  }
  if (['ArrowUp', 'ArrowDown'].includes(e.key) && matches.length) {
    e.preventDefault();
    $('result' + cursor).setAttribute('aria-selected', 'false');
    cursor = (cursor + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length;
    const row = $('result' + cursor);
    row.setAttribute('aria-selected', 'true');
    row.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', row.id);
  }
});
function closeSettings() {
  $('filterPanel').hidden = true;
  $('filters').setAttribute('aria-expanded', 'false');
  $('settings').hidden = true;
  $('layers').setAttribute('aria-expanded', 'false');
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.northeast, #spaces')) closeSettings();
  if (!e.target.closest('#searchBox')) closeSearch();
});
// Pointer clicks on camera controls should leave the map's shortcuts active.
document.addEventListener('click', (e) => {
  if (e.detail && e.target.closest('.dock button,.map-controls button,#closeFilters,#closeGuide'))
    view.focus({ preventScroll: true });
});
document.addEventListener('keydown', (e) => {
  if (!drag && !$('guide').open && rotationShortcut(e, $('rotate'))) return;
  if (
    ['i', 'I', 'c', 'C'].includes(e.key) && !e.repeat && !e.defaultPrevented && !e.isComposing &&
    !e.ctrlKey && !e.metaKey && !e.altKey && !drag && !$('guide').open &&
    !e.target.isContentEditable &&
    !e.target.matches('textarea, select, input:not([type="range"]):not([type="checkbox"])')
  ) {
    e.preventDefault();
    if (e.key.toLowerCase() === 'c') {
      const mode = $('mode');
      mode.value = mode.value === 'components' ? 'density' : 'components';
      mode.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      $('isolate').click();
    }
    return;
  }
  if (e.key === 'Escape' && !$('filterPanel').hidden && !$('guide').open) {
    closeSettings();
    $('filters').focus();
    return;
  }
  if (
    $('guide').open ||
    e.target.matches('input,select,textarea') ||
    e.target.isContentEditable ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  if (e.key === 'Escape') {
    if (!settingsHidden()) closeSettings();
    else if (pinned) backFromGroup();
    return;
  }
  // A focused search field or keyboard-focused button owns its Enter.
  if (
    e.key === 'Enter' &&
    !e.defaultPrevented &&
    !e.target.closest('button,a,summary') &&
    !$('time').hidden
  ) {
    e.preventDefault();
    if (!e.repeat) time.toggle();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    input.focus();
  }
  if (e.code === 'Space' || e.key === ' ') {
    if (e.target.closest('#filterPanel button, #timeline button')) return;
    e.preventDefault();
    if (!e.repeat) centerSun();
    return;
  }
  if (e.key === '=' || e.key === '+') zoom(1.3);
  if (e.key === '-') zoom(1 / 1.3);
  const arrows = { ArrowUp: [0, 34], ArrowDown: [0, -34], ArrowRight: [-34, 0], ArrowLeft: [34, 0] };
  if (Object.hasOwn(arrows, e.key) && F) {
    flight = null;
    e.preventDefault();
    shift(...arrows[e.key]);
    schedule();
  }
});
const settingsHidden = () => $('settings').hidden;
function togglePanel(id, trigger) {
  const show = $(id).hidden;
  closeSettings();
  $(id).hidden = !show;
  $(trigger).setAttribute('aria-expanded', String(show));
}
$('layers').onclick = () => togglePanel('settings', 'layers');
$('filters').onclick = () => togglePanel('filterPanel', 'filters');
$('closeFilters').onclick = closeSettings;
$('fitMatches').onclick = fitAll;
$('spaceXYZ').onclick = () => switchSpace('xyz');
$('spaceUVW').onclick = () => switchSpace('uvw');
$('frameVelocities').onclick = () => {
  const g = state.selected;
  if (!g || !velocityView() || time.active()) return;
  const data = cache.get(memberKey(g));
  if (!data) return;
  const target = groupView(g);
  target.scale = Math.max(target.scale, velocityExtent(g.center, data, options.lineRange));
  fly(target, 430);
};
$('frameModel').onclick = () => {
  if (state.selected && velocityView() && !time.active()) fly(groupView(state.selected), 430);
};
$('help').onclick = () => $('guide').showModal();
$('closeGuide').onclick = () => $('guide').close();
$('dismiss').onclick = backFromGroup;
$('groups').onclick = () => {
  bookmark('color', null);
  colorize(false);
};
$('ages').onclick = () => {
  bookmark('color', 'age');
  colorize(true);
};
$('rotate').onclick = () => rotation.setAuto(!rotation.rotating);
$('in').onclick = () => zoom(1.55);
$('out').onclick = () => zoom(1 / 1.55);
$('centerSun').onclick = centerSun;
$('near').onclick = () => overview(nearScale());
$('all').onclick = fitAll;
$('reset').onclick = reset;
$('expand').hidden = !document.fullscreenEnabled;
$('expand').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
};
function optionsChanged() {
  options.components = $('mode').value === 'components';
  options.opacity = Number($('opacity').value) / 100;
  options.lineRange = Number($('rvRange').value);
  for (const key of ['isolate', 'rims', 'adaptive', 'sparse', 'stars', 'velocity', 'labels', 'grid', 'panorama'])
    options[key] = $(key).checked;
  if (candidates) options.stars = candidates.stars();
  $('modeNote').textContent = options.components
    ? 'Separate Gaussian ellipsoids for each association.'
    : 'The contours enclose approximately 68% and 95% of each group’s 3D probability.';
  schedule();
}
$('arms').checked = params.get('arms') === '1' || (embedded && !params.has('group'));
$('armOptions').hidden = !$('arms').checked;
$('arms').oninput = () => {
  $('armOptions').hidden = !$('arms').checked;
  bookmark('arms', $('arms').checked ? '1' : null);
};
$('armView').onclick = () => {
  closeSettings();
  clearHover();
  flight = null;
  rotation.setAuto(false);
  Object.assign(camera, { center: [0, 0, 0], yaw: 0, tilt: Math.PI / 2, scale: 5200 });
  rememberOffset();
  view.focus({ preventScroll: true });
  schedule();
};
$('showContext').onclick = () => {
  $('isolate').click();
  view.focus({ preventScroll: true });
};
$('settings').addEventListener('input', optionsChanged);
$('rvRange').addEventListener('change', optionsChanged);
optionsChanged();

const filters = filterPanel(params, applyRanges);

function applyRanges(ranges, names, flags) {
  if (!set) return;
  state.groups = filterModels(state.all, ranges, names, flags);
  const count = state.groups.length;
  const reversed = [...ranges.values()].some(([a, b]) => a != null && b != null && a > b);
  $('filterInfo').textContent = reversed
    ? 'Minimum exceeds maximum. Adjust the highlighted range.'
    : 'Drag a handle or enter a limit. Blank fields are open. Axes are 1σ widths.';
  time.invalidate();
  $('filterCount').textContent = fmt(count) + ' of ' + fmt(state.all.length) + ' groups';
  $('empty').hidden = !!count;
  $('fitMatches').disabled = $('all').disabled = !count;
  // Keep a steady camera while dragging. Fit all uses only the matching set.
  updateExtent();
  clearHover();
  state.items = [];
  state.auto = null;
  state.stars = [];
  revealed.clear();
  previews.clear();
  showOverlaps([]);
  if (pinned && state.groups.includes(pinned) !== !!state.selected) {
    flight = null;
    showGroup(pinned);
    rememberOffset();
  }
  if (!results.hidden) search();
  rotation.enable(visible && !!count);
  schedule();
}

function updateExtent() {
  fullScale = state.groups.reduce((s, g) => Math.max(s, Math.hypot(...g.center) + g.bound), 0.1) * 1.01;
}
function fitAll() {
  updateExtent();
  overview(fullScale);
}
function preset() {
  const viewName = new URLSearchParams(location.search).get('view') || (candidates ? 'survey' : '');
  const scale =
    viewName === 'all' && state.groups.length
      ? fullScale
      : viewName === 'survey' ? (velocityView() ? 48 : 224)
      : viewName === 'near'
        ? nearScale()
        : home.scale;
  return { center: [0, 0, 0], scale };
}

function spaceControls() {
  const uvw = velocityView();
  map.dataset.space = space;
  $('spaceUVW').setAttribute('aria-pressed', String(uvw));
  $('spaceXYZ').setAttribute('aria-pressed', String(!uvw));
  $('panorama').closest('label').hidden = uvw;
  $('velocity').closest('label').hidden = uvw;
  $('rvSetting').hidden = $('rvFrames').hidden = true;
  if (french) {
    $('near').querySelector('span').textContent = uvw ? 'Faible vitesse' : 'Voisinage solaire';
    $('near').title = uvw ? 'Explorer les vitesses proches de 0 km/s' : 'Explorer le voisinage solaire';
    const axes = uvw ? 'UVW en km/s' : 'XYZ en parsecs';
    view.setAttribute('aria-label', axes + '. Glisser pour pivoter, utiliser la molette pour zoomer et Maj + glisser pour déplacer la vue. Maj + clic ou appui pour centrer une association.');
    return;
  }
  $('near').querySelector('span').textContent = uvw ? 'Low speed' : 'Near Sun';
  $('near').title = uvw ? 'Explore velocities near 0 km/s' : 'Explore the solar neighborhood';
  view.setAttribute(
    'aria-label',
    'Heliocentric Galactic ' +
      (uvw ? 'UVW in km/s' : 'XYZ in parsecs') +
      '. Drag to orbit, scroll to zoom, Shift-drag to pan. Shift-click or tap to select and center a group. Search to zoom to it.',
  );
}

function prepareSpace() {
  const uvw = velocityView();
  spaceControls();
  state.all = state.rows.map((g) => inSpace(g, space));
  if (candidates) state.all.forEach(candidates.setCounts);
  colorize(state.age);
  filters.bind(state.all, !!manifest.associationFlags);
  $('filters').disabled = false;
  const orientation = frame(
    { ...home, scale: 1 },
    Math.max(1, map.clientWidth),
    Math.max(1, map.clientHeight),
  );
  const sample = state.groups.length ? state.groups : state.all;
  const sketch = sample.reduce((max, g) => {
    const [x, y] = orientation.project(g.center);
    return Math.max(
      max,
      Math.abs(x / orientation.w - 0.5) / 0.435,
      Math.abs(y / orientation.h - 0.5) / 0.405,
    );
  }, 1);
  // A few catalog velocities exceed 30,000 km/s. Leave those in the data
  // and reachable via Fit all, without shrinking the local distribution.
  home.scale = uvw ? Math.min(95, sketch * 1.08) : embedded ? 5500 : sketch * 1.08;
}

function switchSpace(next) {
  if (!set || space === next) return;
  const focus = pinned?.id;
  flight = null;
  exploring = false;
  clearHover();
  closeSearch();
  clearSelected();
  space = next;
  bookmark('space', velocityView() ? 'uvw' : null);
  prepareSpace();
  if (!candidates) time.bind();
  Object.assign(camera, preset());
  const target = focus && state.all.find((g) => g.id === focus);
  if (target) {
    returnTo = locationNow();
    showGroup(target);
    if (state.selected) Object.assign(camera, groupView(target));
  }
  schedule();
}

function updateGuide() {
  $('setTitle').textContent = $('setName').textContent + ' · ' + set.date.replace('-00-00', '');
  const invalid = set.invalid || [];
  $('setInfo').textContent =
    set.name +
    '. ' +
    fmt(set.count) +
    ' groups, ' +
    fmt(set.aged) +
    ' with ages, ' +
    fmt(set.rosters) +
    ' with members.' +
    (invalid.length ? ' Invalid mixture weights excluded for ' + invalid.join(', ') + '.' : '');
  $('memberInfo').textContent = candidates ? publicLayer.guide : releaseGuide;
  if (candidates) $('setInfo').textContent = fmt(set.count) + ' public groups. Use the layer controls to compare samples at a fixed camera position. New candidates have a ring around them.';
  $('snapshot').textContent =
    'MOCAdb snapshot · ' +
    new Date(manifest.snapshot).toLocaleDateString('en-CA', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
}
async function loadSet(key, initial = false) {
  const id = ++requestID;
  let meta = manifest.sets.find((x) => x.key === key) || manifest.sets[0];
  const status = $('status');
  status.hidden = false;
  status.textContent = french
    ? candidates ? 'Chargement des modèles et des étoiles…' : 'Chargement de ' + fmt(meta.count) + ' groupes…'
    : candidates ? 'Loading public models and stars…' : 'Loading ' + fmt(meta.count) + ' groups…';
  try {
    const rows = await (candidates ? publicLayer.loadPublicModels(meta) : loadModels(meta));
    if (id !== requestID) return;
    if (rows.length !== meta.count) throw Error('Incomplete model set');
    const focus = pinned?.id || (initial && params.get('group'));
    const priorView = returnTo;
    clearSelected();
    clearHover();
    revealed.clear();
    previews.clear();
    closeSearch();
    flight = null;
    set = meta;
    state.rows = rows.map((g) => {
      g.revision = set.key === 'v2' ? manifest.v2_revision || '' : '';
      g.flags = manifest.associationFlags?.[g.id];
      g.key = normalize(g.id);
      g.alias = normalize(g.name);
      return g;
    });
    prepareSpace();
    if (!candidates) time.attach(fitKey(set.key), initial ? params.get('time') : null);
    $('sets').value = set.key;
    $('setName').textContent = 'BSMDID ' + set.key;
    if (!initial) bookmark('set', set.key);
    $('sets').parentElement.title = set.name;
    updateGuide();
    status.hidden = true;
    if (set.key === 'v2' && manifest.v2_warning) {
      $('memberInfo').textContent = manifest.v2_warning + ' ' + $('memberInfo').textContent;
      status.textContent = manifest.v2_warning;
      status.hidden = false;
      setTimeout(() => {
        if (id === requestID) status.hidden = true;
      }, 5000);
    }
    if ((initial && !(candidates && exploring)) || (!focus && !exploring)) {
      Object.assign(camera, preset());
      if (!initial) {
        camera.yaw = home.yaw;
        camera.tilt = home.tilt;
      }
    }
    const target = focus && state.all.find((g) => g.id === focus);
    if (target) {
      focusGroup(target);
      if (priorView) returnTo = priorView;
    } else if (focus) {
      bookmark('group', null);
      overview(home.scale);
      status.textContent = focus + ' has no model in this set';
      status.hidden = false;
      setTimeout(() => {
        if (id === requestID) status.hidden = true;
      }, 2450);
    }
    if (embedded && !isRelease(params)) rotation.setAuto(false);
    if (initial && isRelease(params)) connectRelease(window, switchSpace, candidates?.setConfidence);
    rotation.enable(visible && !!state.groups.length);
    schedule();
  } catch (err) {
    if (id !== requestID) return;
    status.classList.remove('coloring');
    status.textContent = err.message;
    if (set) $('sets').value = set.key;
  }
}
function description(s) {
  return 'BSMDID ' + s.key + (s.adopted ? ' · adopted' : '') + ' · ' + fmt(s.count) + ' groups';
}
let skyRequested = false;
function requestSky() {
  if (skyRequested) return;
  skyRequested = true;
  const image = new Image();
  if (candidateEdition) image.fetchPriority = 'low';
  image.src = '/published-dust/sky.jpg';
  image
    .decode()
    .then(() => {
      skySphere = GalacticXYZ.skySphere(image, { software, redraw: schedule });
      poles = polarSky(image, $('poles'), schedule);
      schedule();
    })
    .catch(() => {
      $('panorama').checked = false;
      $('panorama').disabled = true;
    });
}
async function start() {
  if (!candidateEdition) requestSky();
  if (candidateEdition) {
    spaceControls();
    publicLayer = await import('./candidates.js?v=4&release=1');
    candidates = publicLayer.candidateLayer({
      schedule, bookmark, params, french,
      changed() {
        cache.clear();
        revealed.clear();
        clearHover();
        options.stars = candidates.stars();
        if (state.selected) $('rvFrames').hidden = true;
        schedule();
      },
    });
    options.stars = candidates.stars();
    Object.assign(camera, preset());
    manifest = {sets:[{key:'32',name:'Gaia DR4',date:'2026-12-17',count:8001}],snapshot:new Date()};
    $('sets').append(new Option('BSMDID 32','32'));
    await loadSet('32',true);
    if (state.rows.length) candidates.start(state);
    return;
  }
  manifest = await loadManifest();
  const picker = $('sets');
  for (const s of manifest.sets) {
    const option = new Option(description(s), s.key);
    option.title = s.name;
    picker.append(option);
  }
  picker.disabled = false;
  picker.onchange = () => {
    view.focus({ preventScroll: true });
    loadSet(picker.value);
  };
  state.age = params.get('color') === 'age';
  await loadSet(defaultKey(manifest.sets, params.get('set')), true);
}
start().catch((err) => {
  $('status').textContent = err.message;
});
