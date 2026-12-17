// Time blocks are contiguous and overlap at exactly one epoch. Keep the
// double precision endpoints in the worker so extending a path never reseeds it.
import {
  HORIZON,
  KMS,
  SUN,
  MODEL_STRIDE,
  advanceMyr,
  component,
  centroid,
  drawVelocity,
} from './orbits.js';
import { epoch } from './evolve.js';

export const width = 2 * HORIZON;
export const limitMyr = 1000;
export const blockAt = (t) =>
  Math.abs(t) <= HORIZON ? 0 : -Math.sign(t) * Math.ceil((Math.abs(t) - HORIZON) / width);
export const localEpoch = (t) => epoch(t + width * blockAt(t));

// Evaluate the weighted centroid directly from the component trajectories.
// This never advances any stars or edits a live component.
export function centerAt(entry, t, space) {
  const tracks = entry.models.get(blockAt(t));
  if (!tracks) return null;
  const at = localEpoch(t),
    c = space === 'uvw' ? at.uvw : at.xyz;
  const out = [0, 0, 0];
  let i = at.frame * 42;
  for (const k of entry.row.kernels) {
    for (let j = 0; j < 3; j++) {
      out[j] +=
        k[0] *
        (c[0] * tracks[i + j] +
          c[1] * tracks[i + 3 + j] +
          c[2] * tracks[i + 42 + j] +
          c[3] * tracks[i + 45 + j]);
    }
    i += MODEL_STRIDE;
  }
  return out;
}

// Sample the same trajectory as the moving group, crossing block
// boundaries even at the endpoints of the time slider.
export function orbitArc(e, time, space, span, direction) {
  const points = [];
  for (let i = 0; i <= 16 * span; i++) {
    const point = centerAt(e, time + (direction * i) / 16, space);
    if (!point) break;
    points.push(point);
  }
  return points;
}

export function modelInitial(row) {
  return row.kernels.map((_, k) => centroid(component(row, k)));
}
export function starInitial(row, entries, key) {
  const parts = row.kernels.map((_, k) => component(row, k));
  return entries.map(([name, x, y, z]) => {
    const v = drawVelocity(parts, [x, y, z], key + '/' + name);
    return new Float64Array([
      SUN[0] + x,
      SUN[1] + y,
      SUN[2] + z,
      SUN[3] + v[0] * KMS,
      SUN[4] + v[1] * KMS,
      SUN[5] + v[2] * KMS,
    ]);
  });
}

// A rich cluster can span hundreds of blocks. Keep recent frames typed
// and let the browser manage the rest as immutable, session-only blobs.
// Seeking reads the exact bytes back without integrating an orbit again.
export class StarBlocks {
  constructor(refresh, budget = 12 * 1024 * 1024) {
    this.refresh = refresh;
    this.budget = budget;
    this.recent = new Map();
    this.stored = new Map();
  }
  set(index, tracks) {
    this.recent.set(index, tracks);
    if (this.recent.size > 3 && this.recent.size * tracks.byteLength > this.budget) {
      const [key, block] = this.recent.entries().next().value;
      this.stored.set(key, new Blob([block]));
      this.recent.delete(key);
    }
  }
  get(index) {
    const recent = this.recent.get(index);
    if (recent) {
      // Keep a visible frame hot while loading the neighboring block.
      this.recent.delete(index);
      this.recent.set(index, recent);
      return recent;
    }
    const blob = this.stored.get(index);
    if (!blob) return;
    this.stored.delete(index);
    blob
      .arrayBuffer()
      .then((buffer) => {
        this.set(index, new Float32Array(buffer));
        this.refresh();
      })
      .catch(() => this.refresh('Could not restore the saved trajectories'));
  }
}

export class Paths {
  constructor(initial) {
    this.past = initial;
    this.future = initial.map((p) => p.slice());
    this.last = -1;
    this.first = 0;
    this.a = new Float64Array(9);
  }
  // Solar ephemerides use the same integrator but are kept in absolute coordinates.
  next(index, solar) {
    const n = this.past[0].length;
    const Type = solar ? Float32Array : Float64Array;
    const stride = (width + 1) * n;
    const tracks = new Type(this.past.length * stride);
    if (index < 0 ? this.last < 0 || index !== this.first - 1 : index !== this.last + 1)
      throw Error('Path block out of order');
    const record = (p, frame, start) => {
      for (let j = 0; j < n; j++)
        tracks[start + frame * n + j] = p[j] - (solar && j < 6 ? solar[frame * 6 + j] : 0);
    };
    for (let k = 0; k < this.past.length; k++) {
      const offset = k * stride;
      if (index >= 0) {
        const p = this.past[k];
        for (let i = index === 0 ? HORIZON : width; i >= 0; i--) {
          if (i < (index === 0 ? HORIZON : width)) advanceMyr(p, -1, this.a);
          record(p, i, offset);
        }
      }
      if (index <= 0) {
        const p = this.future[k];
        for (let i = index === 0 ? HORIZON : 0; i <= width; i++) {
          if (i > (index === 0 ? HORIZON : 0)) advanceMyr(p, 1, this.a);
          record(p, i, offset);
        }
      }
    }
    if (index < 0) this.first = index;
    else this.last = index;
    return tracks;
  }
  nextIndex(target) {
    if (this.last < 0) return 0;
    if (target > this.last) return this.last + 1;
    if (target < this.first) return this.first - 1;
    return null;
  }
}

// A whole catalogue has thousands of components. Save a double-precision
// checkpoint every 100 Myr plus a few recent boundaries. Only materialize
// the requested dense block. A full ~2 Gyr cube would cost several GB.
export class CataloguePaths {
  constructor(rows) {
    this.initial = rows.flatMap(modelInitial);
    this.checkpoints = new Map();
    this.recent = [];
    this.acceleration = new Float64Array(9);
  }
  save(index, data) {
    if (this.checkpoints.has(index)) return;
    this.checkpoints.set(index, data);
    if ((Math.abs(index) - 1) % 5) {
      this.recent.push(index);
      if (this.recent.length > 5) this.checkpoints.delete(this.recent.shift());
    }
  }
  step(target, sunlight) {
    if (!Number.isInteger(target) || Math.abs(target) > Math.abs(blockAt(limitMyr)))
      throw Error('Invalid catalogue epoch');
    if (!target || !this.checkpoints.size) {
      const paths = new Paths(this.initial.map((p) => p.slice()));
      const tracks = paths.next(0, sunlight(0));
      for (const [index, states] of [
        [1, paths.past],
        [-1, paths.future],
      ]) {
        const packed = new Float64Array(42 * states.length);
        states.forEach((p, i) => packed.set(p, 42 * i));
        this.save(index, packed);
      }
      return { index: 0, tracks };
    }
    const sign = Math.sign(target);
    let index = target;
    while (!this.checkpoints.has(index)) index -= sign;
    const data = this.checkpoints.get(index).slice();
    const tracks = this.advanceBlock(index, data, index === target ? sunlight(index) : null);
    this.save(index + sign, data);
    return { index, tracks };
  }

  // For a selected orbit, only the neighboring blocks outside the main
  // catalogue cache are missing. Extend just this group's components
  // from a full-precision checkpoint, including beyond the slider ends.
  groupBlock(index, first, count, sunlight) {
    if (!Number.isInteger(index) || !index || !this.checkpoints.size)
      throw Error('Missing orbit checkpoint');
    if (first < 0 || count < 1 || first + count > this.initial.length)
      throw Error('Invalid component range');
    const sign = Math.sign(index);
    let start = index;
    while (!this.checkpoints.has(start)) start -= sign;
    const data = this.checkpoints.get(start).slice(42 * first, 42 * (first + count));
    for (let i = start; i !== index; i += sign) this.advanceBlock(i, data, null);
    return this.advanceBlock(index, data, sunlight(index));
  }

  advanceBlock(index, data, sun) {
    const sign = Math.sign(index);
    const tracks = sun ? new Float32Array(data.length * (width + 1)) : null;
    for (let k = 0; k < data.length / 42; k++) {
      const p = data.subarray(k * 42, k * 42 + 42);
      for (let i = 0; i <= width; i++) {
        if (i) advanceMyr(p, -sign, this.acceleration);
        if (!tracks) continue;
        const f = sign > 0 ? width - i : i,
          offset = k * MODEL_STRIDE + f * 42;
        for (let j = 0; j < 42; j++) tracks[offset + j] = p[j] - (j < 6 ? sun[f * 6 + j] : 0);
      }
    }
    return tracks;
  }
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  const sun = new Paths([new Float64Array(SUN)]),
    solar = new Map();
  const models = new Map(),
    stars = new Map();
  function sunlight(index) {
    let next;
    while ((next = sun.nextIndex(index)) !== null) solar.set(next, sun.next(next));
    return solar.get(index);
  }
  let catalogue,
    target = null,
    running = false;
  function extendCatalogue() {
    running = true;
    try {
      if (target !== null) {
        const { index, tracks } = catalogue.step(target, sunlight);
        self.postMessage({ index, tracks, target }, tracks ? [tracks.buffer] : []);
        if (index !== target) {
          setTimeout(extendCatalogue, 0);
          return;
        }
      }
    } catch (error) {
      self.postMessage({ error: error.message });
    }
    running = false;
  }
  function publish(task, id, kind, index) {
    const tracks = task.next(index, sunlight(index));
    self.postMessage({ id, kind, index, tracks }, [tracks.buffer]);
  }
  // Let new commands interrupt a long traceback between blocks.
  function run(task, id, kind) {
    task.running = true;
    try {
      const index = task.nextIndex(task.target);
      if (index !== null) {
        publish(task, id, kind, index);
        if (index === 0 && kind === 'models') publish(task, id, kind, -1);
        if (task.nextIndex(task.target) !== null) {
          setTimeout(() => run(task, id, kind), 0);
          return;
        }
      }
    } catch (error) {
      self.postMessage({ id, kind, error: error.message });
    }
    task.running = false;
  }
  self.onmessage = ({ data: { id, kind, row, rows, entries, key, index, first, count } }) => {
    const bank = kind === 'models' ? models : stars;
    try {
      if (kind === 'arc') {
        const tracks = catalogue.groupBlock(index, first, count, sunlight);
        self.postMessage({ id, kind, index, tracks }, [tracks.buffer]);
        return;
      }
      if (kind === 'catalogue') {
        if (rows) catalogue = new CataloguePaths(rows);
        target = index;
        if (!running) extendCatalogue();
        return;
      }
      if (kind === 'suspend') {
        for (const task of [models.get(id), stars.get(id)]) if (task) task.target = task.last;
        return;
      }
      if (!bank.has(id)) {
        const initial = kind === 'models' ? modelInitial(row) : starInitial(row, entries, key);
        bank.set(id, new Paths(initial));
      }
      const task = bank.get(id);
      task.target = index;
      if (!task.running) run(task, id, kind);
    } catch (error) {
      self.postMessage({ id, kind, index, error: error.message });
    }
  };
}
