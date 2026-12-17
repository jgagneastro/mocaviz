import { component, rng } from './orbits.js';

export const snapshot = false;
const api = '/api/association-scenes';
async function request(path) {
  const r = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
  if (!r.ok) throw Error('Could not load this catalog (' + r.status + ')');
  return r.json();
}
export async function loadManifest() {
  const catalog = await request(api);
  if (typeof window !== 'undefined') {
    // Recheck the session on resume, including a bfcache restore after logout.
    const identity = x => JSON.stringify(x.sets.map(s => [s.key,s.adopted]));
    const check = async () => {
      try {
        if (identity(catalog) !== identity(await request(api))) location.reload();
      } catch { location.reload(); }
    };
    window.addEventListener('pageshow', e => { if (e.persisted) check(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
  return catalog;
}
export async function loadModels(meta) {
  const {groups,invalid} = await request(api + '/' + meta.key);
  for (const g of groups) g.release = meta.key;
  meta.invalid = invalid;
  meta.count = groups.length;
  meta.aged = groups.filter(g => g.age).length;
  meta.rosters = groups.filter(g => g.n).length;
  return groups;
}

// ICRS to Galactic, as in the prototype fitter. Sky direction is fixed.
// PM includes the cosine of declination. The distance observable is
// either a corrected parallax in mas or a tagged direct distance in pc.
const K = 4.74047046e-3;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function galactic(x, y, z) {
  return [
    -0.0548755604 * x - 0.8734370902 * y - 0.4838350155 * z,
    0.4941094279 * x - 0.44482963 * y + 0.7469822445 * z,
    -0.867666149 * x - 0.1980763734 * y + 0.4559837762 * z,
  ];
}

export function sightline([ra, dec, p, e, ma, ea, md, ed, pa, pd, ad, direct, rv, er]) {
  if (!(e > 0 && ea > 0 && ed > 0 && [ra, dec, p, ma, md].every(Number.isFinite)))
    throw Error('Missing astrometry or uncertainty');
  const a = (ra * Math.PI) / 180,
    d = (dec * Math.PI) / 180;
  const ca = Math.cos(a),
    sa = Math.sin(a),
    cd = Math.cos(d),
    sd = Math.sin(d);
  const n = galactic(ca * cd, sa * cd, sd);
  const R = [galactic(-sa, ca, 0), galactic(-ca * sd, -sa * sd, cd), n];
  // Condition the PM errors on the parallax residual. The supplied
  // individual error already includes the applicable zero-point variance.
  const u = K * ea,
    v = K * ed;
  const da = (u * pa) / e,
    dd = (v * pd) / e;
  const hasRV = Number.isFinite(rv) && er > 0;
  return {
    n,
    R,
    p,
    e,
    direct,
    noise: [u * u * (1 - pa * pa), u * v * (ad - pa * pd), v * v * (1 - pd * pd)],
    offset: [direct ? 0 : 1000 * da, direct ? 0 : 1000 * dd, hasRV ? rv : 0],
    slope: [K * ma - p * da, K * md - p * dd, 0],
    // For a direct distance the residual is (p - r), giving an r² term.
    quadratic: direct ? [da, dd] : [0, 0],
    rvVariance: hasRV ? er * er : null,
  };
}

// Evaluate the forward likelihood along a ray. For x = r n the whitened
// spatial residual and the conditional velocity mean are affine in r.
// Project the remaining conditional covariance into east, north and RV.
function rayDensity({ L, x, v, log }, obs) {
  const { n, R, p, e, direct, noise, quadratic, rvVariance } = obs;
  function whiten(i, j, k) {
    const a = i / L[0],
      b = (j - L[6] * a) / L[7];
    return [a, b, (k - L[12] * a - L[13] * b) / L[14]];
  }
  const b = whiten(...n),
    a = whiten(-x[1], -x[2], -x[3]);
  const velocity = (z) => [18, 24, 30].map((i) => L[i] * z[0] + L[i + 1] * z[1] + L[i + 2] * z[2]);
  const atZero = velocity(a).map((u, i) => u + v[i + 1]),
    gradient = velocity(b);
  const y = R.map((axis, i) => obs.offset[i] - dot(axis, atZero));
  const dy = R.map((axis, i) => obs.slope[i] - dot(axis, gradient));
  const [east, north, radial] = R.map(([i, j, k]) => [
    i * L[21] + j * L[27] + k * L[33],
    j * L[28] + k * L[34],
    k * L[35],
  ]);
  // Factor out the scalar RV first. Without an accepted RV integrate
  // it out, leaving just the two-dimensional proper-motion likelihood.
  const rr = rvVariance === null ? 1 : dot(radial, radial) + rvVariance;
  const u = rvVariance === null ? 0 : dot(east, radial) / rr;
  const w = rvVariance === null ? 0 : dot(north, radial) / rr;
  const xx = dot(east, east) - rr * u * u,
    xy = dot(east, north) - rr * u * w,
    yy = dot(north, north) - rr * w * w;
  return (t) => {
    const r = Math.exp(t),
      r2 = r * r;
    const A = xx + r2 * noise[0],
      B = xy + r2 * noise[1],
      C = yy + r2 * noise[2];
    const det = A * C - B * B;
    const h = rvVariance === null ? 0 : y[2] + r * dy[2];
    const i = y[0] + r * dy[0] + r2 * quadratic[0] - h * u,
      j = y[1] + r * dy[1] + r2 * quadratic[1] - h * w;
    const kin = (h * h) / rr + (i * i * C - 2 * i * j * B + j * j * A) / det;
    const pos = (a[0] + b[0] * r) ** 2 + (a[1] + b[1] * r) ** 2 + (a[2] + b[2] * r) ** 2;
    const residual = ((direct ? r : 1000 / r) - p) / e;
    // r² dΩ, (K r)² dμ and r dlog(r). Drop constants common to all
    // components of this star. The field distance prior cancels out.
    return log + 5 * t - 0.5 * (pos + kin + residual * residual + Math.log(rr * det));
  };
}

// Each mixture component needs its own integration grid. Even sub-pc
// widths at several kpc must remain resolved. Integrate in log distance,
// then invert the piecewise linear density so draws never snap to nodes.
function integral(f) {
  // Locate a peak before resolving the local width. The bounds span
  // distances from 0.0067 pc to 442 kpc, well beyond the catalogues.
  let t = -5,
    best = f(t);
  for (let u = -4.5; u <= 13; u += 0.5) {
    const v = f(u);
    if (v > best) {
      best = v;
      t = u;
    }
  }
  let left = t - 0.5,
    right = t + 0.5;
  for (let i = 0; i < 45; i++) {
    const delta = (right - left) / 3;
    if (f(left + delta) < f(right - delta)) left += delta;
    else right -= delta;
  }
  t = (left + right) / 2;
  const peak = f(t),
    h = 1e-5;
  const curvature = (2 * peak - f(t + h) - f(t - h)) / (h * h);
  const step = 0.1 / Math.sqrt(Math.max(1, curvature));
  const nodes = [[t, 1]];
  for (const dir of [-1, 1]) {
    let x = t;
    for (let j = 1; j <= 160; j++) {
      x += dir * step * (j > 60 ? 1.15 ** (j - 60) : 1);
      const y = Math.exp(f(x) - peak);
      nodes.push([x, y]);
      if (y < 1e-12) break;
    }
    if (dir < 0) nodes.reverse();
  }
  let mass = 0;
  for (let i = 1; i < nodes.length; i++) {
    const [x0, y0] = nodes[i - 1],
      [x1, y1] = nodes[i];
    mass += (x1 - x0) * (y0 + y1) * 0.5;
    nodes[i].push(mass);
  }
  const logMass = peak + Math.log(mass);
  if (!Number.isFinite(logMass)) throw Error('Invalid membership distance posterior');
  return {
    logMass,
    quantile(q) {
      const target = q * mass;
      let i = 1;
      while (i + 1 < nodes.length && nodes[i][2] < target) i++;
      const [x0, y0, c0 = 0] = nodes[i - 1],
        [x1, y1] = nodes[i];
      const area = (target - c0) / (x1 - x0);
      const root = Math.sqrt(Math.max(0, y0 * y0 + 2 * area * (y1 - y0)));
      return Math.exp(x0 + (x1 - x0) * (area ? (2 * area) / (y0 + root) : 0));
    },
  };
}

export function posterior(parts, obs) {
  const grids = parts.map((part) => integral(rayDensity(part, obs)));
  const max = Math.max(...grids.map((g) => g.logMass));
  const masses = grids.map((g) => Math.exp(g.logMass - max));
  const total = masses.reduce((a, b) => a + b, 0);
  return {
    weights: masses.map((w) => w / total),
    draw(random) {
      let u = random() * total,
        i = 0;
      while (i + 1 < masses.length && u >= masses[i]) u -= masses[i++];
      return grids[i].quantile(random());
    },
  };
}

// Static UVW uses the roster's original distance, just like the retained
// velocities. A trailing null explicitly distinguishes a tangential vector
// from a measured 3D velocity. No RV (including a rejected RV) is filled in.
export function velocityRows({ rows, observations }) {
  return rows.map((row, i) => {
    if (row.length === 7) return row;
    if (row.length !== 4) throw Error('Invalid member record');
    const data = observations?.[i];
    const d = Math.hypot(row[1], row[2], row[3]);
    if (!(d > 0 && Number.isFinite(d)) ||
        !data || ![data[0], data[1], data[4], data[6]].every(Number.isFinite)) return row;
    const { n, R: [east, north] } = sightline(data);
    const tangent = east.map((x, j) => K * d * (data[4] * x + data[6] * north[j]));
    // The hosted display uses the same direction and velocities. No raw
    // proper motions or individual distance measurements are exported.
    return [row[0], ...n.map(x => +x.toFixed(9)), ...tangent.map(v => +v.toFixed(4)), null];
  });
}

export function conditionMembers(g, { rows, observations }) {
  if (!observations || observations.length !== rows.length)
    throw Error('Rebuild local member observables');
  const parts = g.kernels.map((_, k) => component(g, k));
  return rows.map(([name], i) => {
    const obs = sightline(observations[i]);
    const r = posterior(parts, obs).draw(rng('xyz/' + g.release + '/' + g.id + '/' + name));
    return [name, ...obs.n.map((x) => x * r)];
  });
}

// One worker shared by the static map and time mode. Only the present-day
// model is sent. Playback never conditions on a propagated model.
let worker,
  serial = 0;
const pending = new Map();
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data: { id, group, packet } }) => {
    try {
      self.postMessage({ id, rows: conditionMembers(group, packet) });
    } catch (error) {
      self.postMessage({ id, error: error.message });
    }
  };
}
// Static XYZ and the orbit worker refer to the same fitted kernel array.
// Pin it before awaiting the network so a concurrent Play cannot substitute
// evolving kernels. A newly loaded set gets fresh arrays even for the same ID.
const positions = new Map();
export function loadMembers(g) {
  const path = api + '/' + g.release + '/stars?id=' + encodeURIComponent(g.id);
  if (g.space === 'uvw') return request(path).then(velocityRows);
  const fit = g.present ?? g;
  const key = fit.kernels;
  if (positions.has(key)) return positions.get(key);
  const group = {
    id: g.id,
    release: g.release,
    kernels: key,
    cross: g.cross,
    kinematic: { kernels: fit.kinematic.kernels },
  };
  const job = request(path)
    .then((packet) => compute(group, packet))
    .catch((error) => {
      if (positions.get(key) === job) positions.delete(key);
      throw error;
    });
  positions.set(key, job);
  if (positions.size > 32) positions.delete(positions.keys().next().value);
  return job;
}
function compute(group, packet) {
  if (!worker) {
    worker = new Worker(new URL('./catalog.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, rows, error } }) => {
      const job = pending.get(id);
      pending.delete(id);
      if (error) job.reject(Error(error));
      else job.resolve(rows);
    };
    worker.onerror = () => {
      for (const job of pending.values()) job.reject(Error('Position worker unavailable'));
      pending.clear();
      worker.terminate();
      worker = null;
    };
  }
  const id = ++serial;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, group, packet });
  });
}
