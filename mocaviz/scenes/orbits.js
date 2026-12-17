// All integration uses Galactocentric pc and Myr, in today's XYZ basis.
// Use the same potential and solar initial conditions as neighbor_motion/prepare.py.
export const KMS = 1.022712165045695;
export const SUN = [-8122, 0, 20.8, 11.1 * KMS, 245 * KMS, 7.25 * KMS];
// Half-width of one interpolation block. The playback limit is in paths.js.
export const HORIZON = 10;
const FRAMES = 2 * HORIZON + 1;
export const STAR_STRIDE = 6 * FRAMES;
export const MODEL_STRIDE = 7 * STAR_STRIDE;

// MWPotential2014 (Bovy 2015). R0 in pc, circular speed in pc/Myr.
// The bulge, disk and halo supply 5%, 60% and 35% of v_c^2 at R0.
const R0 = 8000,
  V0 = 220 * KMS,
  OMEGA2 = (V0 / R0) ** 2;
const A = 3 / 8,
  B = 0.28 / 8,
  RC = 1.9 / 8;
const DISK = 0.6 * (1 + (A + B) ** 2) ** 1.5;
const HALO = 0.35 / (Math.log1p(0.5) - 1 / 3);
const GAMMA = 1.4891922488128173; // Gamma(0.6)

// Regularized incomplete gamma P(.6, x). Its positive series is well
// conditioned over this range. Beyond 32 the missing tail is below 3e-15.
function bulgeMass(x) {
  if (x >= 32) return 1;
  let sum = 1,
    term = 1;
  for (let i = 1; i < 128; i++) {
    term *= x / (0.6 + i);
    sum += term;
    if (term <= 2e-16 * sum) break;
  }
  return (Math.exp(-x) * x ** 0.6 * sum) / (0.6 * GAMMA);
}
const BULGE = 0.05 / bulgeMass(1 / RC ** 2);

// Tabulate mass and its logarithmic radial derivative. Cubic Hermite
// interpolation in log(r/rc) also gives the derivative of the actual
// interpolant. This is the expensive part of evaluating millions of forces.
const DENSITY = 256,
  OFFSET = 16,
  N = (OFFSET + 2) * DENSITY;
const mass = new Float64Array(N + 1),
  slope = new Float64Array(N + 1);
for (let i = 0; i <= N; i++) {
  const t = Math.exp(2 * (i / DENSITY - OFFSET));
  mass[i] = BULGE * bulgeMass(t);
  slope[i] = ((2 * BULGE) / (GAMMA * DENSITY)) * t ** 0.6 * Math.exp(-t);
}

// out = ax, ay, az and the six independent entries of da/dx in
// xx, xy, xz, yy, yz, zz order. The tidal tensor is symmetric.
export function force(p, out, tangent) {
  const x = p[0] / R0,
    y = p[1] / R0,
    z = p[2] / R0;
  const r2 = Math.max(1e-24, x * x + y * y + z * z),
    r = Math.sqrt(r2);
  const u = (Math.log(r / RC) + OFFSET) * DENSITY;
  let m = BULGE,
    dm = 0;
  if (u >= 0 && u < N) {
    const i = Math.floor(u),
      f = u - i;
    const diff = mass[i + 1] - mass[i];
    const b = 3 * diff - 2 * slope[i] - slope[i + 1];
    const c = slope[i] + slope[i + 1] - 2 * diff;
    m = mass[i] + f * (slope[i] + f * (b + f * c));
    dm = DENSITY * (slope[i] + f * (2 * b + 3 * f * c));
  } else if (u < 0) {
    const t = r2 / RC ** 2;
    m = BULGE * bulgeMass(t);
    dm = (2 * BULGE * t ** 0.6 * Math.exp(-t)) / GAMMA;
  }
  const q = r / (r + 2);
  m += HALO * (Math.log1p(r / 2) - q);
  const spherical = m / (r * r2);
  const h = Math.sqrt(z * z + B * B),
    d = A + h;
  const s = x * x + y * y + d * d;
  const disk = DISK / (s * Math.sqrt(s));
  const radial = spherical + disk,
    vertical = spherical + (disk * d) / h;
  out[0] = -OMEGA2 * R0 * x * radial;
  out[1] = -OMEGA2 * R0 * y * radial;
  out[2] = -OMEGA2 * R0 * z * vertical;
  if (!tangent) return;
  // d log r is unitless. The pc length scale cancels from the Jacobian.
  const g = (dm + HALO * q * q - 3 * m) / (r2 * r2 * r);
  const k = (-3 * disk) / s,
    xy = g + k,
    xz = g + (k * d) / h;
  out[3] = -OMEGA2 * (radial + xy * x * x);
  out[4] = -OMEGA2 * xy * x * y;
  out[5] = -OMEGA2 * xz * x * z;
  out[6] = -OMEGA2 * (radial + xy * y * y);
  out[7] = -OMEGA2 * xz * y * z;
  out[8] = -OMEGA2 * (radial + (disk * A * B * B) / (h * h * h) + z * z * (g + (k * d * d) / (h * h)));
}

function kick(p, a, dt) {
  p[3] += a[0] * dt;
  p[4] += a[1] * dt;
  p[5] += a[2] * dt;
  // Each column of the propagated square root is a variational vector.
  // Differentiate the same kick and drift as the nonlinear centroid.
  for (let i = 6; i < p.length; i += 6) {
    const x = p[i],
      y = p[i + 1],
      z = p[i + 2];
    p[i + 3] += dt * (a[3] * x + a[4] * y + a[5] * z);
    p[i + 4] += dt * (a[4] * x + a[6] * y + a[7] * z);
    p[i + 5] += dt * (a[5] * x + a[7] * y + a[8] * z);
  }
}

export function advanceMyr(p, direction, a) {
  // One Myr of kick-drift-kick leapfrog with at least 16 substeps.
  // Shorten the step for rapid disk crossings and passages near the center.
  let remaining = 1;
  const tangent = p.length > 6;
  force(p, a, tangent);
  while (remaining > 0) {
    const r = Math.sqrt(p[0] ** 2 + p[1] ** 2 + p[2] ** 2);
    const speed = Math.sqrt(p[3] ** 2 + p[4] ** 2 + p[5] ** 2);
    const h = Math.min(
      remaining,
      1 / 16,
      Math.max(
        1 / 4096,
        Math.min((0.04 * r) / (speed + 220), (0.1 * (280 + Math.abs(p[2]))) / (Math.abs(p[5]) + 1)),
      ),
    );
    const dt = direction * h;
    kick(p, a, dt / 2);
    for (let i = 0; i < p.length; i += 6) {
      p[i] += p[i + 3] * dt;
      p[i + 1] += p[i + 4] * dt;
      p[i + 2] += p[i + 5] * dt;
    }
    force(p, a, tangent);
    kick(p, a, dt / 2);
    remaining -= h;
  }
}

// Integrate each initial condition only once in each direction. Each
// ephemeris contains positions and derivatives for later interpolation.
export function integrate(initial, output, offset, solar) {
  const n = initial.length,
    a = new Float64Array(9);
  const p = new Float64Array(n);
  function record(frame) {
    const start = offset + frame * n;
    for (let j = 0; j < n; j++) output[start + j] = p[j] - (j < 6 && solar ? solar[6 * frame + j] : 0);
  }
  for (const sign of [-1, 1]) {
    p.set(initial);
    if (sign === -1) record(HORIZON);
    for (let t = 1; t <= HORIZON; t++) {
      advanceMyr(p, sign, a);
      record(HORIZON + sign * t);
    }
  }
}

export function solarOrbit() {
  const sun = new Float64Array(STAR_STRIDE);
  integrate(SUN, sun, 0, null);
  return sun;
}

const upper = [0, 1, 2, 4, 5, 8];
// Reconstruct the full covariance in pc and km/s. A single block Cholesky
// factor gives both the tangent vectors and the conditional UVW law.
export function component(row, k) {
  const x = row.kernels[k],
    v = row.kinematic.kernels[k],
    cross = row.cross[k];
  const L = new Float64Array(36);
  for (let p = 0; p < 6; p++) {
    const i = Math.floor(upper[p] / 3),
      j = upper[p] % 3;
    L[6 * j + i] = x[p + 4];
    L[6 * (j + 3) + i + 3] = v[p + 4];
  }
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) L[6 * (j + 3) + i] = cross[3 * i + j];
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j <= i; j++) {
      let s = L[6 * i + j];
      for (let q = 0; q < j; q++) s -= L[6 * i + q] * L[6 * j + q];
      if (i === j && !(s > 0)) throw Error('Invalid XYZUVW covariance for ' + row.id);
      L[6 * i + j] = i === j ? Math.sqrt(s) : s / L[6 * j + j];
    }
  }
  return { L, x, v, log: Math.log(x[0] / (L[0] * L[7] * L[14])) };
}

export function centroid({ L, x, v }) {
  const p = new Float64Array(42);
  for (let i = 0; i < 3; i++) {
    p[i] = SUN[i] + x[i + 1];
    p[i + 3] = SUN[i + 3] + KMS * v[i + 1];
  }
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 6; j++) p[6 * (j + 1) + i] = L[6 * i + j] * (i < 3 ? 1 : KMS);
  return p;
}

export function conditional(parts, pos) {
  let max = -Infinity;
  const scores = parts.map(({ x, L, log }) => {
    const a = (pos[0] - x[1]) / L[0];
    const b = (pos[1] - x[2] - L[6] * a) / L[7];
    const c = (pos[2] - x[3] - L[12] * a - L[13] * b) / L[14];
    const score = log - 0.5 * (a * a + b * b + c * c);
    max = Math.max(max, score);
    return { score, z: [a, b, c] };
  });
  let total = 0;
  for (const s of scores) {
    s.weight = Math.exp(s.score - max);
    total += s.weight;
  }
  for (const s of scores) s.weight /= total;
  return scores;
}

// Seed by model, association and star identity, independent of request order.
export function rng(id) {
  let seed = 2166136261;
  for (let j = 0; j < id.length; j++) seed = Math.imul(seed ^ id.charCodeAt(j), 16777619);
  return () => {
    let x = (seed = (seed + 0x6d2b79f5) | 0);
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return (((x ^ (x >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
}

export function drawVelocity(parts, pos, id) {
  const scores = conditional(parts, pos);
  const rand = rng(id);
  let k = 0,
    choice = rand();
  while (k + 1 < parts.length && choice > scores[k].weight) choice -= scores[k++].weight;
  const { L, v } = parts[k];
  const z = scores[k].z;
  for (let i = 0; i < 3; i++) z.push(Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand()));
  return [0, 1, 2].map((i) => {
    let value = v[i + 1];
    for (let j = 0; j <= i + 3; j++) value += L[6 * (i + 3) + j] * z[j];
    return value;
  });
}

export function modelTracks(rows, solar) {
  const n = rows.reduce((count, g) => count + g.kernels.length, 0);
  const tracks = new Float32Array(n * MODEL_STRIDE);
  let index = 0;
  for (const row of rows) {
    for (let i = 0; i < row.kernels.length; i++) {
      integrate(centroid(component(row, i)), tracks, index, solar);
      index += MODEL_STRIDE;
    }
  }
  return tracks;
}

export function starTracks(row, entries, seed, solar) {
  const parts = row.kernels.map((_, k) => component(row, k));
  const tracks = new Float32Array(entries.length * STAR_STRIDE);
  for (let i = 0; i < entries.length; i++) {
    const [id, x, y, z] = entries[i];
    const pos = [x, y, z],
      v = drawVelocity(parts, pos, seed + '/' + id);
    const p = [
      SUN[0] + x,
      SUN[1] + y,
      SUN[2] + z,
      SUN[3] + KMS * v[0],
      SUN[4] + KMS * v[1],
      SUN[5] + KMS * v[2],
    ];
    integrate(p, tracks, i * STAR_STRIDE, solar);
  }
  return tracks;
}
