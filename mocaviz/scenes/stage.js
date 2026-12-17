import { inSpace } from './density.js';
import { beginMotion, sampleModels, sampleStars } from './evolve.js';
import { blockAt, localEpoch, StarBlocks, centerAt, orbitArc } from './paths.js';
import { normalize } from './map.js?grid=2';

const colors = [
  '#5ce5d6',
  '#ff8b70',
  '#b69bff',
  '#ffce60',
  '#63b4ff',
  '#fc84bf',
  '#abed78',
  '#fff8ae',
  '#72d6ff',
  '#f66f8c',
  '#a4baff',
  '#ffae69',
];
export function nextColor(used) {
  let index = 0;
  for (const c of colors) if (!used.has(c)) return c;
  // Extend the palette with a golden-angle hue sequence. Vary lightness
  // as well so large stages do not exhaust the quantized hue circle.
  for (;;) {
    const level = 0.67 + 0.06 * Math.sin(index * 1.14);
    const h = (index++ * 137.508 + 115) % 360;
    const color =
      '#' +
      [0, 8, 4]
        .map((n) => {
          const k = (n + h / 30) % 12;
          return Math.round(255 * (level - 0.26 * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
            .toString(16)
            .padStart(2, '0');
        })
        .join('');
    if (!used.has(color)) return color;
  }
}

export function indexRows(rows) {
  return new Map(
    rows.map((row) => [
      row.id,
      { row, key: normalize(row.id), alias: normalize(row.name), dist: Math.hypot(...row.center) },
    ]),
  );
}
export function findGroups(index, query) {
  const q = normalize(query);
  const list = [];
  for (const item of index.values()) {
    const { key, alias } = item;
    const rank =
      !q || key === q
        ? 0
        : key.startsWith(q)
          ? 1
          : alias.startsWith(q)
            ? 2
            : key.includes(q)
              ? 3
              : alias.includes(q)
                ? 4
                : 5;
    if (rank < 5) list.push({ ...item, rank });
  }
  return list.sort((a, b) => a.rank - b.rank || a.dist - b.dist).slice(0, 60);
}
export function phase(age, time) {
  if (!(age > 0)) return { stellar: 1, cloud: 0, epoch: time };
  const d = time + age;
  const f = Math.min(1, Math.max(0, d / Math.min(0.75, age * 0.4)));
  const stellar = f * f * (3 - 2 * f);
  return { stellar, cloud: 1 - stellar, epoch: Math.max(time, -age) };
}

export function displayGroup(entry, space) {
  const g = inSpace(entry.row, space);
  beginMotion([g]);
  g.staged = true;
  g.hex = entry.color;
  g.rgb = [1, 3, 5].map((i) => parseInt(entry.color.slice(i, i + 2), 16) / 255);
  return g;
}

export function sampleEntry(e, time, space, stars) {
  if (!e.g || e.g.space !== space) e.g = displayGroup(e, space);
  const g = e.g;
  e.phase = phase(g.age, time);
  const t = e.phase.epoch;
  const models = e.models.get(blockAt(t));
  const center = centerAt(e, time, space);
  if (!models || !center) return false;
  const at = localEpoch(t);
  sampleModels([g], g, models, at);
  e.center = center;
  e.birth = g.age ? centerAt(e, -g.age, space) : null;
  const gasRadius = Math.max(space === 'xyz' ? 3 : 0.5, Math.min(g.radius, space === 'xyz' ? 55 : 6));
  e.radius = g.radius * e.phase.stellar + gasRadius * e.phase.cloud;
  const tracks = stars && e.phase.stellar > 0 && e.stars.get(blockAt(t));
  e.points = tracks ? sampleStars(e.members, tracks, at, space === 'uvw') : null;
  return true;
}

// One vote per association, including its moving cloud before formation.
// An association's own center already accounts for its mixture weights.
export function stageCenter(entries) {
  const center = [0, 0, 0];
  for (const e of entries) for (let j = 0; j < 3; j++) center[j] += e.center[j];
  if (entries.length) for (let j = 0; j < 3; j++) center[j] /= entries.length;
  return center;
}

export function frameStage(entries) {
  const center = stageCenter(entries);
  let scale = 0.1;
  for (const e of entries) {
    scale = Math.max(scale, Math.hypot(...e.center.map((x, i) => x - center[i])) + 2.5 * e.radius);
  }
  return { center, scale: scale * 1.21 };
}

export class Stage {
  constructor(set, rows, loadMembers, refresh) {
    this.set = set;
    this.index = indexRows(rows);
    this.active = new Map();
    this.cache = new Map();
    this.loadMembers = loadMembers;
    this.refresh = refresh;
    this.worker = new Worker('/scene-assets/paths.js', { type: 'module' });
    this.worker.onmessage = ({ data: { id, kind, tracks, index, error } }) => {
      const e = this.cache.get(id);
      if (!e) return;
      if (error) e[kind + 'Error'] = error;
      else e[kind].set(index, tracks);
      if (this.active.has(id)) refresh();
    };
    this.worker.onerror = () => {
      for (const e of this.cache.values()) e.modelsError = 'Orbit worker failed';
      refresh();
    };
  }
  dispose() {
    this.worker.terminate();
    this.cache.clear();
    this.active.clear();
  }
  add(id, color) {
    if (this.active.has(id)) return;
    const row = this.index.get(id)?.row;
    const e = this.cache.get(id) ?? { id, row, models: new Map() };
    e.stars ??= new StarBlocks((error) => {
      if (error) e.starsError = error;
      if (this.active.has(id)) this.refresh();
    });
    const used = new Set([...this.active.values()].map((e) => e.color));
    const preferred = color ?? e.color;
    e.color = preferred && !used.has(preferred) ? preferred : nextColor(used);
    e.g = null;
    this.active.set(id, e);
    this.cache.set(id, e);
    if (!row) return;
    if (row.cross?.length !== row.kernels.length) {
      e.modelsError = 'Missing joint covariance';
      return;
    }
    this.request(e, 'models', 0);
  }
  remove(id) {
    if (!this.active.delete(id)) return;
    this.worker.postMessage({ id, kind: 'suspend' });
    const e = this.cache.get(id);
    e.modelsTarget = e.starsTarget = null;
    e.points = null;
  }
  request(e, kind, index) {
    if (e[kind + 'Error'] || e[kind + 'Target'] === index) return;
    const seed = (e.row.release ?? this.set) + '/' + e.id;
    const data = { id: e.id, kind, key: seed, index };
    if (!e[kind + 'Sent']) {
      const row = e.row;
      data.row = {
        id: e.id,
        kernels: row.kernels,
        cross: row.cross,
        kinematic: { kernels: row.kinematic.kernels },
      };
      if (kind === 'stars') {
        if (!e.entries) {
          if (!e.fetching) {
            e.fetching = true;
            this.loadMembers(row)
              .then((rows) => {
                if (this.cache.get(e.id) !== e) return;
                if (rows.length !== row.n) throw Error('Roster changed');
                e.entries = rows.map(([name, x, y, z]) => [name, x, y, z]);
                e.members = rows.map(([name]) => ({ name, pos: [0, 0, 0] }));
              })
              .catch((error) => (e.starsError = error.message))
              .finally(() => {
                if (this.active.has(e.id)) this.refresh();
              });
          }
          return;
        }
        data.entries = e.entries;
        // Retain the original draws for CSV exports while the stage is open.
      }
      e[kind + 'Sent'] = true;
    }
    e[kind + 'Target'] = index;
    this.worker.postMessage(data);
  }
  sample(time, space, stars, span) {
    const entries = [];
    let waiting = false,
      centersReady = true;
    for (const e of this.active.values()) {
      if (!e.row || e.modelsError) continue;
      const lookback = blockAt(time - span);
      const ahead = blockAt(time + span);
      this.request(e, 'models', Math.abs(ahead) > Math.abs(lookback) ? ahead : lookback);
      const needStars = stars && e.row.n && !e.starsError && phase(e.row.age, time).stellar > 0;
      if (needStars) {
        const target = blockAt(time);
        const edge =
          time < 0 && e.row.age ? Math.max(-e.row.age, time - 1.5) : time + Math.sign(time) * 1.5;
        const next = blockAt(edge);
        this.request(e, 'stars', Math.abs(next) > Math.abs(target) ? next : target);
      } else if (e.starsTarget) {
        // Stop extending an in-progress stellar traceback after a seek
        // beyond formation or when the member layer is switched off.
        this.request(e, 'stars', 0);
      }
      e.ready = sampleEntry(e, time, space, stars);
      if (!e.ready) centersReady = false;
      if (needStars && !e.points) waiting = true;
      if (e.ready) {
        entries.push(e);
        if (span) {
          e.past = orbitArc(e, time, space, span, -1);
          e.future = orbitArc(e, time, space, span, 1);
          if (!e.models.has(lookback) || !e.models.has(ahead)) waiting = true;
        }
      }
    }
    // Do not submit a partial stage when orbit blocks arrive separately.
    // Stars and longer trails can still load after all centers are visible.
    return { entries: centersReady ? entries : null, waiting: !centersReady || waiting };
  }
}
