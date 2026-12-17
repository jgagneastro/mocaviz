import { HORIZON, KMS, MODEL_STRIDE, STAR_STRIDE } from './orbits.js';

// The same cubic and its derivative interpolate stars, centroids and
// variational vectors. Velocity is expressed in km/s only at this boundary.
export function epoch(time) {
  const t = Math.min(HORIZON, Math.max(-HORIZON, time));
  const index = Math.min(HORIZON - 1, Math.floor(t));
  const s = t - index,
    a = s * s * (3 - 2 * s),
    b = 6 * s * (1 - s);
  return {
    frame: index + HORIZON,
    xyz: [1 - a, s * (s - 1) ** 2, a, s * s * (s - 1)],
    uvw: [-b / KMS, (3 * s * s - 4 * s + 1) / KMS, b / KMS, (3 * s * s - 2 * s) / KMS],
  };
}
function sample(data, i, stride, c) {
  return c[0] * data[i] + c[1] * data[i + 3] + c[2] * data[i + stride] + c[3] * data[i + stride + 3];
}

export function sampleStars(stars, tracks, at, velocity) {
  const c = velocity ? at.uvw : at.xyz;
  let i = at.frame * 6;
  for (const star of stars) {
    for (let j = 0; j < 3; j++) star.pos[j] = sample(tracks, i + j, 6, c);
    i += STAR_STRIDE;
  }
  return stars;
}

// For one marginal multiply the corresponding three rows of J L by
// their transpose. Unlike interpolating ellipsoid orientations, this
// preserves correlations, positive variances and the mixture weights.
export function marginal(tracks, start, c, k) {
  let xx = 0,
    xy = 0,
    xz = 0,
    yy = 0,
    yz = 0,
    zz = 0;
  for (let j = 1; j <= 6; j++) {
    const i = start + j * 6;
    const x = sample(tracks, i, 42, c),
      y = sample(tracks, i + 1, 42, c),
      z = sample(tracks, i + 2, 42, c);
    xx += x * x;
    xy += x * y;
    xz += x * z;
    yy += y * y;
    yz += y * z;
    zz += z * z;
  }
  k[4] = xx;
  k[5] = xy;
  k[6] = xz;
  k[7] = yy;
  k[8] = yz;
  k[9] = zz;
}

// Eigenvalues of a symmetric 3x3 matrix, ordered by increasing width.
function widths(k, axes) {
  const q = (k[4] + k[7] + k[9]) / 3;
  const x = k[4] - q,
    y = k[7] - q,
    z = k[9] - q,
    a = k[5],
    b = k[6],
    c = k[8];
  const p = Math.sqrt((x * x + y * y + z * z + 2 * (a * a + b * b + c * c)) / 6);
  const det = x * (y * z - c * c) - a * (a * z - b * c) + b * (a * c - b * y);
  const phi = p > 0 ? Math.acos(Math.max(-1, Math.min(1, det / (2 * p * p * p)))) / 3 : 0;
  const high = q + 2 * p * Math.cos(phi);
  if (axes) {
    const low = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
    axes[0] = Math.sqrt(Math.max(0, low));
    axes[1] = Math.sqrt(Math.max(0, 3 * q - low - high));
    axes[2] = Math.sqrt(high);
  }
  return high;
}

// The source rows and both fitted marginals remain immutable. Preserve
// these fields for returning to the measured-star view and fit-time cuts.
export function beginMotion(groups) {
  let index = 0;
  for (const g of groups) {
    const { center, xyz, uvw, distance, radius, bound, kernels, axes, kinematic, n } = g;
    g.present = {
      center,
      xyz,
      uvw,
      distance,
      radius,
      bound,
      kernels,
      axes,
      kinematic,
      n,
      n_defining_members: g.n_defining_members,
      age: g.age,
    };
    g.index = index;
    index += kernels.length * MODEL_STRIDE;
    g.xyz = xyz.slice();
    g.uvw = uvw.slice();
    g.axes = axes.slice();
    g.kinematic = { ...kinematic, axes: kinematic.axes.slice() };
    g.center = g.space === 'uvw' ? g.uvw : g.xyz;
    g.kernels = kernels.map((k) => Object.assign(k.slice(), { pos: k.pos.slice() }));
    g.n = g.nXYZ;
  }
}

export function endMotion(groups) {
  for (const g of groups) {
    if (!g.present) continue;
    Object.assign(g, g.present);
    delete g.present;
    delete g.index;
  }
}

function updateAxes(g, tracks, at, velocity) {
  const c = velocity ? at.uvw : at.xyz,
    center = velocity ? g.uvw : g.xyz;
  const total = new Float64Array(10),
    k = new Float64Array(10);
  let i = g.index + at.frame * 42;
  for (const kernel of g.kernels) {
    const weight = kernel[0];
    marginal(tracks, i, c, k);
    const x = sample(tracks, i, 42, c) - center[0];
    const y = sample(tracks, i + 1, 42, c) - center[1];
    const z = sample(tracks, i + 2, 42, c) - center[2];
    total[4] += weight * (k[4] + x * x);
    total[5] += weight * (k[5] + x * y);
    total[6] += weight * (k[6] + x * z);
    total[7] += weight * (k[7] + y * y);
    total[8] += weight * (k[8] + y * z);
    total[9] += weight * (k[9] + z * z);
    i += MODEL_STRIDE;
  }
  widths(total, velocity ? g.kinematic.axes : g.axes);
}

export function sampleModels(groups, selected, tracks, at) {
  for (const g of groups) {
    const velocity = g.space === 'uvw';
    let i = g.index + at.frame * 42;
    g.xyz.fill(0);
    g.uvw.fill(0);
    for (const k of g.kernels) {
      for (let j = 0; j < 3; j++) {
        const x = sample(tracks, i + j, 42, at.xyz);
        const v = sample(tracks, i + j, 42, at.uvw);
        g.xyz[j] += k[0] * x;
        g.uvw[j] += k[0] * v;
        k[j + 1] = k.pos[j] = velocity ? v : x;
      }
      marginal(tracks, i, velocity ? at.uvw : at.xyz, k);
      i += MODEL_STRIDE;
    }
    let size = 0,
      bound = 0;
    for (const k of g.kernels) {
      const d2 = (k[1] - g.center[0]) ** 2 + (k[2] - g.center[1]) ** 2 + (k[3] - g.center[2]) ** 2;
      const variance = widths(k);
      size += k[0] * (variance + d2);
      bound = Math.max(
        bound,
        Math.sqrt(d2) + (g.kernels.length === 1 ? 2.796 : 5) * Math.sqrt(variance),
      );
    }
    g.radius = Math.sqrt(size);
    g.bound = bound;
    g.distance = Math.hypot(...g.xyz);
  }
  if (selected) {
    updateAxes(selected, tracks, at, false);
    updateAxes(selected, tracks, at, true);
  }
}
