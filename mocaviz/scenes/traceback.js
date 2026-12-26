import { prepareRelease } from './release.js?v=1';
import { loadManifest, loadModels, loadMembers, snapshot } from './catalog.js';
import { fitKey, flagNote, defaultKey, releaseGuide } from './triage.js';
import { frame, renderer, scene, hit } from './density.js';
import {
  initialCamera,
  projectFocus,
  rotationShortcut,
  atCurrentZoom,
  beginGesture,
  finishGesture,
  grid,
  compass,
  sun,
  size,
  line,
  contourLayer,
  orbitLine,
  prefersCanvas,
} from './map.js?grid=2';
import { polarSky } from './sky.js';
import { Stage, stageCenter, frameStage, findGroups } from './stage.js';
import { limitMyr } from './paths.js';
import { currentEpochNotice } from './timeline.js?epoch=1';
import { cloudLayer } from './cloud.js';

const $ = (id) => document.getElementById(id);
const view = $('view'),
  map = $('map'),
  search = $('search'),
  list = $('matches');
const ctx = view.getContext('2d'),
  sky = $('sky').getContext('2d'),
  back = $('reference').getContext('2d');
projectFocus(view);
const params = new URLSearchParams(location.search),
  software = prefersCanvas(params);
const paint = renderer($('density'), software);
const camera = initialCamera(135);
const french = prepareRelease(params, camera);
const myr = french ? ' Ma' : ' Myr';
const options = {
  staged: true,
  grid: true,
  opacity: 0.9,
  rims: true,
  stars: true,
  labels: true,
  panorama: true,
};
const fmt = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const compact = (n) => Number(n.toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 4 });
const measure = (n) => compact(n) + (space === 'xyz' ? ' pc' : ' km/s');
const clamp = (x, a, b) => Math.max(a, Math.min(x, b));
function put(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}
function el(tag, txt, cls) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (txt != null) item.textContent = txt;
  return item;
}
function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}
let archived;
const initialIds = (params.get('stage') ?? archived?.ids?.join(',') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
let space = params.get('space') === 'uvw' ? 'uvw' : 'xyz';
let time = clamp(Number(params.get('time')) || 0, -15000, limitMyr);
let past = clamp(Number(params.get('past')) || limitMyr, 10, 15000);
let future = Math.min(limitMyr, past);
const defaultSpan = 15;
let span = [...$('trail').options].some((o) => o.value === params.get('trail'))
  ? Number(params.get('trail'))
  : defaultSpan;
let manifest,
  stage,
  loading = false,
  request = 0,
  mode = 0,
  lastDirection = -1,
  previous = null,
  active = true;
let drawing = 0,
  F,
  entries = [],
  items = [],
  projected = [],
  pointer = null,
  drag = null,
  gesture = null,
  starHit = null;
let changed = true,
  waiting = false,
  frameNext = false,
  centerNext = false,
  manualView = false,
  trackedTime = null,
  skyPainter,
  poles,
  lastSky,
  message = '',
  messageId;
const contacts = new Map();
const paused = () => mode === 0;
const scrub = $('epoch');
const present = currentEpochNotice($('presentNotice'));
const focus = () => view.focus({ preventScroll: true });
function schedule(reset = false) {
  if (reset === true) changed = true;
  if (active && !document.hidden && !drawing) drawing = requestAnimationFrame(draw);
}
function announce(s) {
  message = s;
  clearTimeout(messageId);
  messageId = setTimeout(() => {
    message = '';
    schedule();
  }, 3700);
  schedule();
}
function status() {
  const missing = stage && [...stage.active.values()].filter((e) => e.modelsError).length;
  const s = loading
    ? french ? 'Chargement de BANYAN Σ…' : 'Loading BANYAN Σ…'
    : message ||
      (waiting ? (french ? 'Calcul des orbites…' : 'Integrating orbits…') :
       missing ? (french ? 'Certaines orbites n’ont pas pu être calculées' : 'Some models could not be integrated') : '');
  put('notice', s);
  $('notice').hidden = !s;
  $('empty').hidden = !!(loading || !stage || stage.active.size);
}
const rotation = GalacticXYZ.orbit(camera, { render: schedule, onRotationChange: rotateLabel });
function rotateLabel(running) {
  const b = $('rotate'),
    name = french ? (running ? 'Suspendre la rotation' : 'Démarrer la rotation') :
      running ? 'Pause rotation' : 'Start rotation';
  b.querySelector('span').textContent = name;
  b.querySelector('use').setAttribute('href', running ? '#pauseIcon' : '#play');
  b.title = name + ' (R)';
  b.setAttribute('aria-label', name);
  schedule();
}
rotateLabel(rotation.rotating);
new IntersectionObserver(([event]) => {
  active = event.isIntersecting;
  rotation.enable(active);
  previous = null;
  schedule();
}).observe(view);
new ResizeObserver(() => {
  ticks();
  schedule();
}).observe(map);
document.addEventListener('visibilitychange', () => {
  previous = null;
  schedule();
});
const panorama = new Image();
panorama.src = '/published-dust/sky.jpg';
panorama
  .decode()
  .then(() => {
    skyPainter = GalacticXYZ.skySphere(panorama, { software, redraw: schedule });
    poles = polarSky(panorama, $('poles'), schedule);
    schedule();
  })
  .catch(() => {
    $('panorama').checked = false;
    $('panorama').disabled = true;
  });

function savedURL() {
  const url = new URL(location.href);
  const q = url.searchParams;
  q.set('set', stage.set);
  q.set('stage', [...stage.active.keys()].join(','));
  for (const [key, v, base] of [
    ['time', time, 0],
    ['space', space, 'xyz'],
    ['trail', span, defaultSpan],
    ['past', past, limitMyr],
    ['follow', Number($('follow').checked), 1],
  ]) {
    if (v === base) q.delete(key);
    else q.set(key, String(v));
  }
  return url;
}
function remember() {
  if (!stage) return;
  const url = savedURL();
  try {
    if (url.href !== location.href) history.replaceState(null, '', url);
    // Plain launches restore the associations. Shared links also specify the model set.
    // Preserve staging only in this session’s URL.
  } catch {}
}
function toolbar() {
  for (const [id, v] of [
    ['backward', -1],
    ['pause', 0],
    ['forward', 1],
  ]) {
    $(id).setAttribute('aria-pressed', String(mode === v));
    $(id).disabled = !stage || ![...stage.active.values()].some((e) => e.row && !e.modelsError);
  }
  $('fit').disabled = $('pause').disabled;
  $('clear').disabled = !stage?.active.size;
}
function setPlayback(v, save = true) {
  if (v && (!stage || $('pause').disabled)) return;
  if (v && ((time <= -past && v < 0) || (time >= future && v > 0))) v *= -1;
  mode = v;
  previous = null;
  if (v) lastDirection = v;
  toolbar();
  if (!v && save) remember();
  schedule();
}
function dateLabel() {
  const positive = time > 0.00001;
  put('date', (time < -0.00001 ? '−' : positive ? '+' : '') + Math.abs(time).toFixed(2) + myr);
  put(
    'relative',
    french ? (Math.abs(time) < 0.00001 ? 'Présent' : positive ? 'Dans le futur' : 'Dans le passé') :
      Math.abs(time) < 0.00001 ? 'Present day' : positive ? 'In the future' : 'In the past',
  );
  scrub.value = String(time);
  scrub.setAttribute('aria-valuetext', $('date').textContent);
  $('railTrack').style.setProperty('--position', percent(time));
}
const percent = (t) => (100 * (past + t)) / (past + future) + '%';
function setPast(value) {
  past = Math.max(10, Math.ceil(value));
  future = Math.min(past, limitMyr);
  scrub.max = String(future);
  if (!Array.from($('past').options).some((o) => Number(o.value) === past))
    $('past').add(
      new Option(
        (past > limitMyr ? '−' + fmt(past) + ' / +1,000' : '±' + fmt(past)) + myr,
        String(past),
      ),
    );
  $('past').value = String(past);
  scrub.min = String(-past);
  ticks();
}
function ticks() {
  const box = $('ticks'),
    marks = $('births');
  box.replaceChildren();
  marks.replaceChildren();
  $('railTrack').style.setProperty('--now', percent(0));
  const density = Math.max(3, Math.floor(map.clientWidth / 95));
  const step =
    [2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000].find(
      (d) => (past + future) / d <= density,
    ) || 5000;
  const values = [-past];
  for (let t = -step * Math.floor(past / step); t < future; t += step)
    if (t > -past + step * 0.6) values.push(t);
  values.push(future);
  let prior = -Infinity;
  for (const t of values) {
    const pos = ((past + t) / (past + future)) * map.clientWidth;
    if (t !== future && (map.clientWidth - pos < 36 || pos - prior < 38)) continue;
    const mark = el(
      'span',
      t === 0 ? (french ? 'Présent' : 'Now') : (t < 0 ? '−' : '+') + fmt(Math.abs(t)),
      t === 0 ? 'today' : '',
    );
    mark.style.left = percent(t);
    box.append(mark);
    prior = pos;
  }
  const used = [];
  for (const e of stage?.active.values() ?? []) {
    const age = e.row?.age;
    if (!age || age > past) continue;
    const b = el('button');
    b.title = french ? e.id + ' · Formation il y a ' + compact(age) + myr :
      e.id + ' · Birth ' + compact(age) + ' Myr ago';
    b.setAttribute('aria-label', b.title);
    b.style.setProperty('--tint', e.color);
    b.style.left = percent(-age);
    const x = ((past - age) / (past + future)) * map.clientWidth;
    if (used.some((y) => Math.abs(x - y) < 12)) b.style.bottom = '18px';
    used.push(x);
    b.onclick = () => birth(e);
    marks.append(b);
  }
}
function seek(v, recenter = false, save = true) {
  time = clamp(v, -past, future);
  setPlayback(0, save);
  dateLabel();
  if (recenter) {
    // Now and the formation links jump directly to their targets.
    centerNext = true;
    trackedTime = null;
    present.clear();
  }
  schedule(true);
}
function birth(e) {
  if (e.row.age + 5 > past) setPast(5 * Math.ceil((e.row.age + 5) / 5));
  seek(-e.row.age, true);
  hideRail();
  focus();
}
function reserve() {
  if (time < -past) setPast(Math.ceil(-time) + 5);
  else setPast(Math.max(past, time));
  dateLabel();
}
function tick(now) {
  if (paused()) return;
  if (!waiting && previous != null) {
    time = clamp(
      time + (mode * Number($('speed').value) * Math.min(now - previous, 160)) / 1000,
      -past,
      future,
    );
    changed = true;
    dateLabel();
    if (time === -past || time === future) setPlayback(0);
  }
  if (!paused() && !waiting) {
    previous = now;
    schedule();
  } else previous = null;
}
function fit() {
  manualView = frameNext = centerNext = false;
  if (entries.length) {
    Object.assign(camera, frameStage(entries));
    // Include the projected trails on an explicit fit, never during tracking.
    if (span) {
      const w = map.clientWidth,
        h = map.clientHeight;
      const unit = frame({ ...camera, scale: 1 }, w, h);
      for (const e of entries)
        for (const arc of [e.past, e.future])
          for (const point of arc) {
            const [x, y] = unit.project(point);
            camera.scale = Math.max(
              camera.scale,
              Math.abs(x - w / 2) / (0.455 * w),
              Math.abs(y - h / 2) / (0.38 * h),
            );
          }
    }
  } else Object.assign(camera, { center: [0, 0, 0], scale: space === 'uvw' ? 25 : 135 });
  schedule();
}
function manualCamera() {
  manualView = true;
  frameNext = centerNext = false;
}
function followOff() {
  manualCamera();
  if ($('follow').checked) {
    $('follow').checked = false;
    remember();
  }
}
function centerOne(e) {
  if (!e.ready) return;
  hideRail();
  if (paused() || !$('follow').checked) {
    manualCamera();
    Object.assign(camera, atCurrentZoom(camera, e.center));
  }
  schedule();
  focus();
}
function centerSun() {
  followOff();
  camera.center = [0, 0, 0];
  schedule();
  focus();
}
function setSpace(value) {
  if (space !== value) manualView = false;
  space = value;
  $('xyz').setAttribute('aria-pressed', String(value === 'xyz'));
  $('uvw').setAttribute('aria-pressed', String(value === 'uvw'));
  $('panorama').parentElement.hidden = value === 'uvw';
  $('credit').hidden = value === 'uvw';
  pointer = starHit = null;
  frameNext = !manualView;
  remember();
  schedule(true);
}

function card(e) {
  const row = el('div', null, 'entry');
  row.dataset.id = e.id;
  row.style.setProperty('--tint', e.color);
  const anchor = el('button', null, 'anchor'),
    heading = el('h3');
  anchor.title = 'Center on ' + e.id;
  heading.append(el('i'), el('strong', e.id));
  anchor.append(heading, el('span', e.row?.name || 'Unavailable in this model set', 'name'));
  anchor.disabled = !e.row;
  anchor.onclick = () => centerOne(e);
  const aim = el('span', null, 'aim');
  aim.append(icon('center'));
  anchor.append(aim);
  const close = el('button', null, 'bare');
  close.append(icon('x'));
  close.title = 'Remove ' + e.id;
  close.setAttribute('aria-label', close.title);
  close.onclick = () => remove(e.id);
  row.append(anchor, close);
  if (e.row) {
    const facts = el('div', null, 'stats');
    e.metric = el('span');
    e.total = el('small');
    const age = el('button', e.row.age ? compact(e.row.age) + myr : french ? 'Âge inconnu' : 'Age unknown', 'age');
    age.disabled = !e.row.age;
    age.title = 'Jump to the formation of ' + e.id;
    if (e.row.age) age.prepend(icon('rewind'));
    age.onclick = () => birth(e);
    e.message = el('div', null, 'gas');
    facts.append(e.metric, e.total, age);
    row.append(facts, e.message);
  }
  return row;
}
function stageChanged() {
  const rows = [...stage.active.values()];
  $('groups').replaceChildren(...rows.map(card));
  const n = rows.length;
  put('smallCount', String(n));
  put('count', String(n));
  $('examples').hidden = $('how').hidden = !!n;
  for (const b of document.querySelectorAll('[data-ids]')) {
    b.disabled = b.dataset.ids.split(',').some((id) => !stage.index.has(id));
    b.title = b.disabled ? 'Choose a set with all these groups' : 'Add these associations';
  }
  if (!n) {
    setPlayback(0);
    manualView = false;
  }
  trackedTime = null;
  present.clear();
  pointer = starHit = null;
  frameNext = !manualView;
  remember();
  toolbar();
  ticks();
  closeSearch();
  schedule(true);
}
function add(ids) {
  if (!stage || loading) return;
  for (const id of ids) stage.add(id);
  stageChanged();
  hideRail();
  focus();
}
function remove(id) {
  stage.remove(id);
  stageChanged();
}
let matches = [],
  cursor = 0;
function closeSearch() {
  list.hidden = true;
  list.replaceChildren();
  search.value = '';
  search.removeAttribute('aria-activedescendant');
  search.setAttribute('aria-expanded', 'false');
  if (document.activeElement === search) search.blur();
}
function suggest() {
  if (!stage) return;
  matches = findGroups(stage.index, search.value);
  cursor = 0;
  list.hidden = false;
  list.replaceChildren();
  search.setAttribute('aria-expanded', 'true');
  if (!matches.length) list.append(el('p', 'No matching associations in this set.'));
  for (const [i, { row }] of matches.entries()) {
    const button = el('button');
    button.id = 'match' + i;
    button.setAttribute('role', 'option');
    button.tabIndex = -1;
    button.setAttribute('aria-selected', String(i === 0));
    const tag = el('span', row.id);
    tag.append(
      el('small', row.name === row.id ? compact(Math.hypot(...row.center)) + ' pc' : row.name),
    );
    button.append(tag, stage.active.has(row.id) ? el('small', 'On stage') : icon('add'));
    button.onclick = () => choose(row.id);
    list.append(button);
  }
  if (matches.length) search.setAttribute('aria-activedescendant', 'match0');
}
function choose(id) {
  if (stage.active.has(id)) {
    closeSearch();
    centerOne(stage.active.get(id));
    return;
  }
  add([id]);
}
search.onfocus = search.oninput = suggest;
search.onkeydown = (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeSearch();
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (matches[cursor]) choose(matches[cursor].row.id);
    return;
  }
  if (['ArrowDown', 'ArrowUp'].includes(e.key) && matches.length) {
    e.preventDefault();
    $('match' + cursor).setAttribute('aria-selected', 'false');
    cursor = (cursor + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
    const option = $('match' + cursor);
    option.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }
};
function hideRail() {
  $('rail').classList.remove('open');
}
function openRail() {
  $('rail').classList.add('open');
}
function find() {
  openRail();
  search.focus();
}
function hideDisplay() {
  $('display').hidden = true;
  $('layers').setAttribute('aria-expanded', 'false');
}
function updateCards() {
  for (const e of stage.active.values()) {
    if (!e.row) continue;
    const label =
      (e.row.triage ? flagNote(e.row.triage) + ' ' : e.row.needsReview ? 'Fit needs review. ' : '') +
      (e.row.historical ? 'Historically excluded group. ' : '');
    const msg = label +
      (e.modelsError ||
      e.starsError ||
      (!e.ready
        ? 'Computing orbit…'
        : e.phase.cloud === 1
          ? time === -e.row.age
            ? (french ? 'Nuage moléculaire · formation' : 'Molecular cloud · formation')
            : french ? 'Nuage moléculaire · ' + compact(-time - e.row.age) + ' Ma avant la formation'
            : 'Molecular cloud · ' + compact(-time - e.row.age) + ' Myr before birth'
          : e.phase.cloud > 0
            ? 'Stars forming · molecular gas'
            : ''));
    if (e.message.textContent !== msg) e.message.textContent = msg;
    e.message.hidden = !msg;
    if (!e.ready) {
      e.total.textContent = e.metric.textContent = '';
      continue;
    }
    const current = measure(Math.hypot(...e.center));
    if (e.metric.textContent !== current) e.metric.textContent = current;
    const total = e.phase.stellar > 0 ? fmt(e.row.n) + ' stars' : 'Gas';
    if (e.total.textContent !== total) e.total.textContent = total;
  }
  const pair = $('separation');
  pair.hidden = entries.length !== 2;
  if (!pair.hidden)
    put(
      'separation',
      'Centers · ' +
        measure(Math.hypot(...entries[0].center.map((v, i) => v - entries[1].center[i]))) +
        ' apart',
    );
  const cloud = entries.some((e) => e.phase.cloud > 0);
  const note = cloud
    ? 'Molecular clouds are illustrative. Diamonds mark the modeled birth sites.'
    : 'Click an age to visit the birth site.';
  put('hint', Math.abs(time) > 50 ? note + ' Long extrapolations are uncertain.' : note);
}

const drawSurfaces = contourLayer(schedule);
const drawClouds = cloudLayer();

function drawSky(w, h, ratio) {
  const visible = space === 'xyz' && options.panorama;
  poles?.(camera.yaw, camera.tilt, h, visible && skyPainter?.backend!=='model' && !(globalThis.XYZMilkyWay?.available && skyPainter?.backend!=='canvas'));
  if (!visible || !skyPainter) {
    if (lastSky) sky.clearRect(0, 0, w, h);
    lastSky = null;
    return;
  }
  const sample =
    skyPainter.backend === 'canvas' && (rotation.rotating || drag) ? Math.min(1, 700 / w) : 1;
  const key = [w, h, ratio, sample, camera.yaw, camera.tilt, camera.scale, camera.center, skyPainter.backend, globalThis.XYZMilkyWay?.available].join('/');
  if (key === lastSky) return;
  lastSky = key;
  sky.clearRect(0, 0, w, h);
  sky.save();
  sky.scale(1 / sample, 1 / sample);
  skyPainter(sky, w * sample, h * sample, camera.yaw, camera.tilt, camera);
  sky.restore();
}
function birthSite(e) {
  if (!e.birth || time + e.row.age > span) return;
  const [x, y] = F.project(e.birth);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#0a1222';
  ctx.fillRect(-5, -5, 10, 10);
  ctx.strokeStyle = e.color;
  ctx.lineWidth = 2;
  ctx.strokeRect(-5, -5, 10, 10);
  ctx.fillStyle = '#ffe0a0';
  ctx.fillRect(-2, -2, 4, 4);
  ctx.restore();
}
function starField() {
  projected = [];
  const { w, h } = F;
  for (const e of entries) {
    if (!e.points) continue;
    const density = clamp((1200 / Math.max(1, e.points.length)) ** 0.38, 0.35, 1);
    for (const r of e.points) {
      const [x, y, depth] = F.project(r.pos);
      if (x < 0 || y < 0 || x > w || y > h) continue;
      projected.push({ r, x, y, depth, e, density });
    }
  }
  projected.sort((a, b) => a.depth - b.depth);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (const { x, y, depth, e, density } of projected) {
    const z = clamp(depth / F.scale, -1, 1),
      r = (w < 550 ? 8 : 10) * (1 + 0.28 * z) * density;
    ctx.globalAlpha = clamp((0.87 + 0.15 * z) * density ** 0.55 * e.phase.stellar, 0, 1);
    ctx.drawImage(GalacticXYZ.starLight(e.color), x - r, y - r, 2 * r, 2 * r);
  }
  ctx.restore();
  put('inView', options.stars && entries.length ? fmt(projected.length) + (french ? ' étoiles visibles' : ' stars in view') : '');
}

let labels = [];
function annotations() {
  labels = [];
  const { w, h } = F;
  const [sx, sy] = F.project([0, 0, 0]);
  ctx.save();
  ctx.font = '650 12px -apple-system,BlinkMacSystemFont,sans-serif';
  for (const e of entries) {
    const [x, y] = F.project(e.center);
    if (x < 0 || y < 0 || x > w || y > h) continue;
    ctx.beginPath();
    ctx.arc(x, y, 3.6, 0, 2 * Math.PI);
    ctx.fillStyle = e.color;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#06111f';
    ctx.stroke();
    if (!options.labels) continue;
    const s = e.id + (e.phase.cloud >= 0.5 ? ' · cloud' : '');
    const width = ctx.measureText(s).width + 16;
    const r = clamp(e.radius * F.px * 0.87, 30, 68);
    for (const [dx, dy] of [
      [0.66, -1],
      [-0.66, -1],
      [0.66, 1],
      [-0.66, 1],
      [1, 0],
      [-1, 0],
      [0, -1.55],
      [0, 1.55],
    ]) {
      const a = x + dx * r - (dx < 0 ? width : dx === 0 ? width / 2 : 0),
        b = y + dy * r - 11;
      if (a < 3 || b < 5 || a + width > w - 3 || b + 22 > h - 3) continue;
      if (a < sx + 34 && a + width > sx - 7 && b < sy + 7 && b + 22 > sy - 19) continue;
      if (
        labels.some(
          (l) => a < l.right + 4 && a + width > l.left - 4 && b < l.bottom + 3 && b + 22 > l.top - 3,
        )
      )
        continue;
      labels.push({ left: a, right: a + width, top: b, bottom: b + 22, e });
      line(ctx, [x, y], [clamp(x, a, a + width), b + 11], e.color + 'a5', 1);
      ctx.beginPath();
      ctx.roundRect(a, b, width, 22, 5);
      ctx.fillStyle = '#080e1ce6';
      ctx.fill();
      ctx.strokeStyle = e.color + '8a';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = e.color;
      ctx.fillText(s, a + 8, b + 15);
      break;
    }
  }
  ctx.restore();
}
function nearest(p) {
  const label = labels.find((l) => p.x >= l.left && p.x <= l.right && p.y >= l.top && p.y <= l.bottom);
  let best = Infinity,
    closest;
  for (const e of entries) {
    const [x, y] = F.project(e.center),
      d = Math.hypot(x - p.x, y - p.y);
    if (d < best && d < Math.max(10, e.phase.cloud ? e.radius * F.px : 0)) {
      best = d;
      closest = e;
    }
  }
  if (label && best > 7) return label.e;
  return closest ?? stage?.active.get(hit(items, p.x, p.y)?.g.id);
}
function tooltip() {
  const hover = $('hover');
  const match = pointer && starHit && GalacticXYZ.pickStar(projected, pointer.x, pointer.y, 8);
  hover.hidden = !(match && match.r === starHit);
  if (hover.hidden) {
    starHit = null;
    return;
  }
  const { r, e, x, y } = match;
  put(
    'hover',
    r.name +
      ' · ' +
      e.id +
      '\n' +
      space.toUpperCase() +
      '   ' +
      r.pos.map((v) => v.toFixed(1)).join('   ') +
      (space === 'xyz' ? ' pc' : ' km/s'),
  );
  hover.style.color = e.color;
  hover.style.left = clamp(x + 15, 6, F.w - hover.offsetWidth - 6) + 'px';
  hover.style.top = clamp(y - hover.offsetHeight - 10, 6, F.h - hover.offsetHeight - 6) + 'px';
}
function draw(now) {
  drawing = 0;
  if (!active || document.hidden) return;
  const w = map.clientWidth,
    h = map.clientHeight,
    ratio = Math.min(2, devicePixelRatio || 1);
  if (!w || !h) return;
  tick(now);
  if (stage && changed) {
    changed = false;
    const sample = stage.sample(time, space, options.stars, span);
    waiting = sample.waiting;
    // The final worker reply may be the only redraw after a stalled tick.
    if (waiting) previous = null;
    else if (!paused()) schedule();
    // Keep the last complete frame on screen while any center is missing.
    if (!sample.entries) {
      changed = true;
      status();
      return;
    }
    entries = sample.entries;
    // Tracking changes the pivot only. A late worker reply must not reset zoom.
    if (frameNext && !waiting) fit();
    else if (centerNext || ($('follow').checked && trackedTime !== time)) {
      camera.center = stageCenter(entries);
      centerNext = false;
    }
    if (entries.length) present.check(trackedTime, time);
    trackedTime = time;
    updateCards();
  }
  status();
  for (const c of [ctx, back, sky]) {
    size(c.canvas, w, h, ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (c !== sky) c.clearRect(0, 0, w, h);
  }
  size($('density'), w, h, Math.min(1.6, ratio));
  drawSky(w, h, ratio);
  F = frame(camera, w, h);
  grid(back, F, camera, space, options, ctx);
  compass(F, space, ratio);
  const groups = [];
  for (const e of entries) {
    e.g.stellar = e.phase.stellar;
    if (e.phase.stellar) groups.push(e.g);
  }
  items = scene(groups, F, null, false).items;
  paint(items, null, options, F);
  drawClouds(ctx, F, entries, time, options.opacity, cloudDetail.value);
  drawSurfaces(ctx, F, camera, groups, options, time, !paused() || !!drag);
  starField();
  for (const e of entries)
    if (span) {
      orbitLine(ctx, F, e.color, e.past, false);
      orbitLine(ctx, F, e.color, e.future, true);
    }
  sun(ctx, F);
  annotations();
  for (const e of entries) birthSite(e);
  tooltip();
}

function shift(dx, dy, scale = 1) {
  followOff();
  const { px, right, down } = F;
  camera.center = camera.center.map((v, i) => v - ((dx * right[i] + dy * down[i]) * scale) / px);
  schedule();
}
function zoom(factor, x = F.w / 2, y = F.h / 2, anchor = null) {
  manualCamera();
  const next = clamp(camera.scale / factor, space === 'xyz' ? 0.2 : 0.015, 1e5);
  const amount = 1 - next / camera.scale;
  if (!$('follow').checked) {
    shift(F.w / 2 - x, F.h / 2 - y, amount);
    if (anchor && factor > 1)
      camera.center = camera.center.map((v, i) => v + F.near[i] * anchor.depth * amount);
  }
  camera.scale = next;
  schedule();
}
function point(e) {
  const r = view.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function pinch() {
  const [a, b] = contacts.values();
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
    const p = point(e),
      delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? F.h : 1);
    const factor = Math.exp(-clamp(delta, -250, 250) * (e.ctrlKey ? 0.009 : 0.0028));
    zoom(factor, p.x, p.y, hit(items, p.x, p.y));
  },
  { passive: false },
);
view.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 2) return;
  const p = point(e);
  view.setPointerCapture(e.pointerId);
  contacts.set(e.pointerId, p);
  pointer = starHit = null;
  if (contacts.size > 1) {
    gesture = pinch();
    drag.moved = true;
    return;
  }
  drag = beginGesture(camera, rotation, e, p, rotateLabel);
});
view.addEventListener('pointermove', (e) => {
  const p = point(e);
  if (!drag) {
    if (e.pointerType === 'touch') return;
    pointer = p;
    starHit = GalacticXYZ.pickStar(projected, p.x, p.y, 8)?.r ?? null;
    view.style.cursor = nearest(p) || starHit ? 'pointer' : 'grab';
    schedule();
    return;
  }
  if (!contacts.has(e.pointerId)) return;
  contacts.set(e.pointerId, p);
  if (gesture && contacts.size >= 2) {
    const next = pinch();
    if (!$('follow').checked) shift(next.x - gesture.x, next.y - gesture.y);
    zoom(next.distance / gesture.distance, next.x, next.y, hit(items, next.x, next.y));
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
  if (!drag || !contacts.has(e.pointerId)) return;
  contacts.delete(e.pointerId);
  if (contacts.size === 1) {
    const [id, p] = contacts.entries().next().value;
    gesture = null;
    drag = { id, moved: true, pan: true, prev: p };
    return;
  }
  if (contacts.size) return;
  const click = finishGesture(rotation, drag, e, point(e), cancel);
  drag = null;
  gesture = null;
  view.style.cursor = 'grab';
  if (click) {
    const e0 = nearest(point(e));
    if (e0) centerOne(e0);
  }
  schedule();
}
view.addEventListener('pointerup', (e) => release(e));
for (const event of ['lostpointercapture', 'pointercancel'])
  view.addEventListener(event, (e) => release(e, true));
view.addEventListener('pointerleave', () => {
  pointer = starHit = null;
  schedule();
});
view.addEventListener('contextmenu', (e) => e.preventDefault());

$('zoomIn').onclick = () => zoom(1.4);
$('zoomOut').onclick = () => zoom(1 / 1.4);
$('centerSun').onclick = centerSun;
$('fit').onclick = () => {
  fit();
  focus();
};
$('rotate').onclick = () => {
  rotation.setAuto(!rotation.rotating);
  focus();
};
$('xyz').onclick = () => {
  if (space !== 'xyz') setSpace('xyz');
  focus();
};
$('uvw').onclick = () => {
  if (space !== 'uvw') setSpace('uvw');
  focus();
};
$('first').onclick = find;
$('openRail').onclick = openRail;
$('closeRail').onclick = hideRail;
$('clear').onclick = () => {
  for (const id of stage.active.keys()) stage.remove(id);
  stageChanged();
};
for (const b of document.querySelectorAll('[data-ids]'))
  b.onclick = () => add(b.dataset.ids.split(','));
$('layers').onclick = () => {
  const display = $('display');
  display.hidden = !display.hidden;
  $('layers').setAttribute('aria-expanded', String(!display.hidden));
};
$('follow').checked = params.get('follow') !== '0';
$('trail').value = String(span);
const cloudDetail = $('cloudDetail');
const detailKey = 'traceback-cloud-detail';
try {
  const saved = localStorage.getItem(detailKey);
  if ([...cloudDetail.options].some((o) => o.value === saved)) cloudDetail.value = saved;
} catch {}
$('display').oninput = ({ target }) => {
  const key = target.id;
  if (target === cloudDetail) {
    try {
      localStorage.setItem(detailKey, target.value);
    } catch {}
    schedule();
    return;
  }
  if (key === 'trail') span = Number(target.value);
  else if (key === 'follow') trackedTime = null;
  else if (key === 'opacity') options.opacity = Number(target.value) / 100;
  else if (key !== 'follow') options[key] = target.checked;
  if (key === 'trail' || key === 'follow') remember();
  schedule(true);
};
$('help').onclick = () => $('guide').showModal();
$('closeHelp').onclick = () => $('guide').close();
document.addEventListener('pointerdown', (e) => {
  if (!list.hidden && !e.target.closest('#find')) closeSearch();
  if (!e.target.closest('#layers,#display')) hideDisplay();
  if (!e.target.closest('#rail,#openRail')) hideRail();
});
$('copy').onclick = async () => {
  if (!stage) return;
  const link = savedURL().href;
  try {
    await navigator.clipboard.writeText(link);
    announce(
      snapshot ? 'Stage link copied · Anyone with the link can open it' : 'Stage link copied · access depends on login',
    );
  } catch {
    window.prompt('Copy this stage link', link);
  }
};
for (const [key, value] of [
  ['backward', -1],
  ['pause', 0],
  ['forward', 1],
])
  $(key).onclick = () => {
    setPlayback(value);
    focus();
  };
$('now').onclick = () => {
  seek(0, true);
  focus();
};
$('past').onchange = () => {
  setPast(Number($('past').value));
  seek(time);
  focus();
};
$('speed').onchange = focus;
scrub.oninput = () => seek(Number(scrub.value), false, false);
scrub.onchange = remember;
document.addEventListener('keydown', (e) => {
  if (!drag && !$('guide').open && rotationShortcut(e, $('rotate'))) return;
  if (e.metaKey || e.altKey || e.ctrlKey || e.isComposing || $('guide').open) return;
  if (e.key === 'Escape') {
    closeSearch();
    hideDisplay();
    hideRail();
    focus();
    return;
  }
  if (e.target === search || e.target.tagName === 'SELECT') return;
  if (e.key === '/') {
    e.preventDefault();
    find();
    return;
  }
  if (e.repeat || e.target.closest('button')?.matches(':focus-visible')) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    setPlayback(paused() ? lastDirection : 0);
  }
  if (e.code === 'Space') {
    e.preventDefault();
    centerSun();
  }
});
function description(s) {
  return 'BSMDID ' + s.key + (s.adopted ? ' · adopted' : '') + ' · ' + fmt(s.count) + ' groups';
}
const picker = $('sets');
async function loadSet(key) {
  const id = ++request;
  let meta = manifest.sets.find((s) => s.key === key) ?? manifest.sets[0];
  loading = true;
  setPlayback(0);
  closeSearch();
  search.disabled = true;
  try {
    const rows = await loadModels(meta);
    if (id !== request) return;
    if (rows.length !== meta.count) throw Error('Incomplete model set');
    const next = new Stage(meta.key, rows, loadMembers, () => schedule(true));
    if (stage) {
      for (const e of stage.active.values()) if(rows.some(g=>g.id===e.id)) next.add(e.id, e.color);
      stage.dispose();
    } else for (const id of initialIds) if(rows.some(g=>g.id===id)) next.add(id);
    stage = next;
    picker.value = meta.key;
    put('setName', description(meta));
    $('setName').dataset.compact = 'BSMDID ' + meta.key;
    put('rosterNote', releaseGuide);
    reserve();
    setSpace(space);
    stageChanged();
    if (meta.key === 'v2' && manifest.v2_warning) announce(manifest.v2_warning);
  } catch (err) {
    if (id !== request) return;
    if (stage) picker.value = stage.set;
    announce('Could not open model set · ' + err.message);
    if (!stage) put('setName', 'Choose another set');
  } finally {
    if (id === request) {
      loading = false;
      search.disabled = !stage;
      schedule();
    }
  }
}
async function start() {
  reserve();
  toolbar();
  loading = true;
  schedule();
  manifest = await loadManifest();

  for (const s of manifest.sets) {
    const option = new Option(description(s), s.key);
    option.title = s.name;
    picker.append(option);
  }
  picker.disabled = false;
  picker.onchange = () => {
    focus();
    loadSet(picker.value);
  };
  await loadSet(defaultKey(manifest.sets, params.get('set')));
}
start().catch((error) => {
  loading = false;
  message = document.body.classList.contains('locked')
    ? error.message
    : error.message + ' · Reload to retry.';
  schedule();
});

// Explicit interaction only. Freeze the displayed stage and the on-screen
// star list while the user chooses an export, then calculate in a worker.
const exportDialog=$('exportDialog');
let exportJob;
$('export').onclick=()=>{
  setPlayback(0);
  $('epochOut').textContent='Current epoch '+time.toFixed(3)+' Myr';
  $('exportError').textContent='';
  const width=span||15;
  $('exportFrom').value=Math.max(-15000,Math.floor(time-width));
  $('exportTo').value=Math.min(limitMyr,Math.ceil(time+width));
  exportDialog.showModal();
};
$('orbitalWindow').onclick=()=>{$('exportFrom').value=-250;$('exportTo').value=250;};
exportDialog.onclose=()=>{exportJob?.terminate();exportJob=null;$('saveCSV').disabled=false;};
$('cancelExport').onclick=()=>exportDialog.close();
$('exportForm').onsubmit=async event=>{
  event.preventDefault();
  const error=$('exportError'), selected=time, release=stage?.set;
  const from=+$('exportFrom').value,to=+$('exportTo').value,dt=+$('exportStep').value;
  const mode=$('targets').value, kind=$('kind').value;
  if(!(to>from)) {error.textContent='Choose an end after the start.';return;}
  const shown=new Map();
  if(options.stars) for(const {r,e} of projected) {
    if(!shown.has(e.id)) shown.set(e.id,new Set());
    shown.get(e.id).add(r.name);
  }
  const records=[];let n=0;
  for(const e of stage?.active.values()||[]) {
    if(!e.row) continue;
    const {id,kernels,kinematic,cross,age}=e.row;
    const group=mode!=='stars';
    const stars=mode==='groups'?[]:(e.entries||[]).filter(r=>shown.get(id)?.has(r[0]));
    if(!group&&!stars.length)continue;
    records.push({row:{id,kernels,kinematic:{kernels:kinematic.kernels},cross,age},stars,group});
    n+=+group+stars.length;
  }
  if(!n || (mode!=='groups' && !records.some(t=>t.stars.length))){error.textContent='Stage a group or wait for visible stars, then try again.';return;}
  if(kind==='tracks'&&n*(Math.ceil((to-from)/dt)+1)>1500000){
    error.textContent='This exceeds 1.5 million CSV rows. Choose a larger step, a shorter interval or fewer stars.';return;
  }
  $('saveCSV').disabled=true;
  error.textContent='Integrating '+fmt(n)+' trajectories…';
  const chunks=[];
  function fail(message){error.textContent=message;exportJob?.terminate();exportJob=null;$('saveCSV').disabled=false;}
  try {
    const access=await fetch('/api/association-scenes',{cache:'no-store'}).then(r=>r.json());
    if(!exportDialog.open)return;
    if(!access.sets.some(s=>s.key===release))return fail('Session changed. Reload the explorer.');
    exportJob=new Worker('/scene-assets/export-orbits.js',{type:'module'});
    exportJob.onerror=()=>fail('Cannot calculate tracks. Please retry.');
    exportJob.onmessage=({data})=>{
      if(data.error)return fail(data.error);
      if(data.chunk)chunks.push(data.chunk);
      if(!data.done)return;
      const url=URL.createObjectURL(new Blob(chunks,{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download='traceback-'+release+'-'+mode+'-'+kind+'.csv';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      exportDialog.close();
    };
    exportJob.postMessage({records,kind,from,to,dt,selected,release});
  } catch {fail('Session unavailable. Reload the explorer.');}
};
