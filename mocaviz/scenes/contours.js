// Probability levels of the active 3D marginal, shared by both explorers.
const axes = [0, 1, 2];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function inverseRoot(c) {
  const a = Math.sqrt(c[0][0]),
    b = c[1][0] / a,
    d = c[2][0] / a;
  const e = Math.sqrt(c[1][1] - b * b),
    f = (c[2][1] - b * d) / e;
  const g = Math.sqrt(c[2][2] - d * d - f * f);
  if (!(a > 0 && e > 0 && g > 0 && Number.isFinite(a + e + g)))
    throw new RangeError('Invalid covariance for a density contour');
  const L = [
    [a, 0, 0],
    [b, e, 0],
    [d, f, g],
  ];
  const inv = [
    [1 / a, 0, 0],
    [-b / (e * a), 1 / e, 0],
    [((b * f) / e - d) / (g * a), -f / (e * g), 1 / g],
  ];
  return { L, inv };
}
function inputs({ center, kernels }) {
  const components = kernels.map(([w, x, y, z, a, b, c, d, e, f]) => ({
    w,
    delta: [x - center[0], y - center[1], z - center[2]],
    cov: [
      [a, b, c],
      [b, d, e],
      [c, e, f],
    ],
  }));
  const mix = axes.map((i) =>
    axes.map((j) => components.reduce((s, k) => s + k.w * (k.cov[i][j] + k.delta[i] * k.delta[j]), 0)),
  );
  const { L, inv } = inverseRoot(mix);
  const models = components.map(({ w, delta, cov }) => {
    const m = inv.map((row) => dot(row, delta));
    const c = inv.map((r) =>
      inv.map((t) =>
        dot(
          r,
          cov.map((row) => dot(row, t)),
        ),
      ),
    );
    const { L: root, inv: B } = inverseRoot(c);
    const P = axes.map((i) => axes.map((j) => B.reduce((a, r) => a + r[i] * r[j], 0)));
    const scale = (B[0][0] * B[1][1] * B[2][2]) / (L[0][0] * L[1][1] * L[2][2]);
    return { m, P, w, root, peak: w * scale };
  });
  return models;
}

// At each epoch, determine the levels of the *new*
// marginal. Neither its determinant nor the overlap of its lobes is fixed.
function halton(i, base) {
  let t = 0,
    f = 1;
  while (i) {
    f /= base;
    t += (i % base) * f;
    i = Math.floor(i / base);
  }
  return t;
}
let cloud;
function evolvedLevels(models, count = 4096) {
  if (models.length === 1)
    return [3.5058823557681795, 7.814727903251179].map((q) => models[0].peak * Math.exp(-q / 2));
  cloud ??= Array.from({ length: 4096 }, (_, i) => {
    const n = i + 1;
    const r = Math.sqrt(-2 * Math.log(halton(n, 2))),
      theta = 2 * Math.PI * halton(n, 3);
    return [
      r * Math.cos(theta),
      r * Math.sin(theta),
      Math.sqrt(-2 * Math.log(halton(n, 5))) * Math.cos(2 * Math.PI * halton(n, 7)),
    ];
  });
  const values = [];
  for (const { m, root, w } of models) {
    for (let i = 0; i < count; i++) {
      const z = cloud[i];
      const x = m[0] + dot(root[0], z),
        y = m[1] + dot(root[1], z),
        zz = m[2] + dot(root[2], z);
      let density = 0;
      for (const k of models) {
        const dx = x - k.m[0],
          dy = y - k.m[1],
          dz = zz - k.m[2],
          p = k.P;
        const q =
          dx * (p[0][0] * dx + 2 * p[0][1] * dy + 2 * p[0][2] * dz) +
          dy * (p[1][1] * dy + 2 * p[1][2] * dz) +
          p[2][2] * dz * dz;
        density += k.peak * Math.exp(-q / 2);
      }
      values.push({ density, weight: w / count });
    }
  }
  values.sort((a, b) => a.density - b.density);
  let sum = 0,
    outer;
  for (const { density, weight } of values) {
    sum += weight;
    if (sum >= 0.05 && outer === undefined) outer = density;
    if (sum >= 0.32) return [density, outer];
  }
  throw new RangeError('Invalid mixture mass');
}

export function probabilityLevels(group, live = false) {
  return evolvedLevels(inputs(group), live ? 768 : 4096);
}

// Factor the covariance in the camera's orthonormal basis. Along a viewing
// ray the first two standardized coordinates are fixed. Only the third
// varies, so each kernel reduces to a 1D Gaussian with a known peak, depth
// and width. Use the original 3D normalization, not the 2D marginal.
export function projectMixture(kernels, F) {
  const axes = [F.right, F.down, F.near];
  return kernels.map((k) => {
    const [, x, y, z, xx, xy, xz, yy, yz, zz] = k;
    const cov = axes.map(([u, v, w]) => {
      const column = [xx * u + xy * v + xz * w, xy * u + yy * v + yz * w, xz * u + yz * v + zz * w];
      return axes.map((axis) => dot(column, axis));
    });
    const { L, inv } = inverseRoot(cov);
    const [cx, cy, cz] = F.project([x, y, z]);
    const u = inv[0][0] / F.px,
      v = inv[1][0] / F.px,
      w = inv[1][1] / F.px;
    const a = u * u + v * v,
      b = v * w,
      c = w * w;
    return {
      x: cx,
      y: cy,
      z: cz,
      a,
      b,
      c,
      sx: F.px * L[0][0],
      sy: F.px * Math.sqrt(cov[1][1]),
      // Largest possible change of projected Mahalanobis distance in
      // a square of unit half-width, attained at one of its corners.
      stretch: Math.sqrt(a + 2 * Math.abs(b) + c),
      slopeX: u * L[2][0] + v * L[2][1],
      slopeY: w * L[2][1],
      peak: k[0] / (L[0][0] * L[1][1] * L[2][2]),
      precision: inv[2][2] ** 2,
    };
  });
}

// A pixel lies inside the silhouette iff the sum of the 3D densities
// reaches the requested level at some *common* depth. Normalize the level
// to one. A single kernel above one proves inclusion. A sum of peaks below
// one proves exclusion, even though the peaks may be at different depths.
export function rayTest(parts, level) {
  const n = parts.length,
    heights = new Float64Array(n),
    depths = new Float64Array(n),
    precisions = new Float64Array(n);
  const cut = parts.map((k) => 2 * Math.log(k.peak / level));
  let used;
  // On ambiguous rays, bound the maximum by summing each Gaussian at its
  // closest point in this interval. Also bound the deviation from the
  // endpoint chord by max(-f'') * width²/8. This tightens rapidly at a
  // tangency where the terms have opposite slopes. Recurse only if needed.
  function crosses(a, b, fa, fb, budget) {
    const m = (a + b) * 0.5;
    let upper = 0,
      sample = 0,
      curve = 0;
    for (let j = 0; j < used; j++) {
      const z = depths[j],
        p = precisions[j],
        h = heights[j];
      const d = z < a ? a - z : z > b ? z - b : 0;
      const q = d * d * p;
      if (q > 40) continue;
      upper += q === 0 ? h : h * Math.exp(-0.5 * q);
      sample += h * Math.exp(-0.5 * (m - z) * (m - z) * p);
      if (q < 1) curve += h * p;
    }
    if (sample >= 1) return true;
    if (upper < 1 || budget <= 0 || Math.max(fa, fb) + 0.125 * (b - a) * (b - a) * curve < 1)
      return false;
    return crosses(a, m, fa, sample, budget - 1) || crosses(m, b, sample, fb, budget - 1);
  }
  return (x, y) => {
    let sum = 0,
      min = Infinity,
      max = -Infinity;
    used = 0;
    for (let i = 0; i < n; i++) {
      const k = parts[i],
        dx = x - k.x,
        dy = y - k.y;
      const log = cut[i] - ((k.a * dx + 2 * k.b * dy) * dx + k.c * dy * dy);
      if (log >= 0) return true;
      if (log < -40) continue; // Less than 2.1e-9 of the threshold.
      const h = Math.exp(log * 0.5),
        z = k.z + k.slopeX * dx + k.slopeY * dy;
      heights[used] = h;
      depths[used] = z;
      precisions[used++] = k.precision;
      min = Math.min(min, z);
      max = Math.max(max, z);
      sum += h;
    }
    if (sum < 1) return false;
    if (min === max) return true;
    // Outside the extreme conditional means all terms are monotone.
    let fa = 0,
      fb = 0;
    for (let i = 0; i < used; i++) {
      const h = heights[i],
        z = depths[i],
        p = precisions[i];
      fa += h * Math.exp(-0.5 * (z - min) * (z - min) * p);
      fb += h * Math.exp(-0.5 * (z - max) * (z - max) * p);
    }
    return fa >= 1 || fb >= 1 || crosses(min, max, fa, fb, 24);
  };
}

// Marching squares on the actual projected volume. Neighboring cells share
// a single refined crossing per edge. Diagonal cases use a center ray to
// resolve connectivity instead of drawing both diagonals.
export function silhouette(parts, F, level, live = false) {
  const segments = [];
  const n = parts.length;
  // At least one component must contribute level / n. Its projected
  // ellipse bounds the search even for a very long, narrow stream.
  const outer = parts.map((k) => Math.sqrt(Math.max(0, 2 * Math.log((n * k.peak) / level))));
  const inner = parts.map((k) => Math.sqrt(Math.max(0, 2 * Math.log(k.peak / level))));
  let minWidth = Infinity;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (let i = 0; i < n; i++) {
    const k = parts[i],
      r = outer[i];
    if (!r) continue;
    const dx = k.sx * r,
      dy = k.sy * r;
    if (k.x + dx < -12 || k.y + dy < -12 || k.x - dx > F.w + 12 || k.y - dy > F.h + 12) continue;
    minWidth = Math.min(minWidth, Math.max(0.8, Math.min(1.5, inner[i])) / k.stretch);
    left = Math.min(left, k.x - dx);
    right = Math.max(right, k.x + dx);
    top = Math.min(top, k.y - dy);
    bottom = Math.max(bottom, k.y + dy);
  }
  if (!Number.isFinite(left)) return segments;
  const x0 = Math.max(-12, Math.floor(left) - 9),
    y0 = Math.max(-12, Math.floor(top) - 9);
  const w = Math.min(F.w + 12, right + 9) - x0,
    h = Math.min(F.h + 12, bottom + 9) - y0;
  // Refine narrow lobes, with a bounded grid for extreme zoom or thin
  // edge-on views. The root search itself is subpixel at either resolution.
  // The cost of a ray grows with the component count. Reduce the number
  // of live grid samples for the largest mixtures. Keep the same subpixel
  // search and edge subdivision for their narrow features.
  const spacing = live && n > 10 ? minWidth * Math.sqrt(n / 10) : minWidth;
  const step = Math.max(
    0.4,
    Math.sqrt((w * h) / 700000),
    Math.min(live ? 8 : 3.5, Math.max(w, h) / (live ? 38 : 76), spacing),
  );
  const nx = Math.ceil(w / step),
    ny = Math.ceil(h / step),
    row = nx + 1;
  const inside = rayTest(parts, level);
  const flags = new Int8Array(row * (ny + 1));
  // Integer subdivisions keep crossings bit-identical when a coarse
  // cell and a finer neighbor bisect the same boundary.
  const stride = 512,
    unit = step / stride,
    pitch = row * stride;
  // A long, thin lobe may cross a cell edge twice between two outside
  // samples. Probe the peak of each projected kernel along the edge.
  function tip(i, j, di, dj) {
    const x = x0 + i * unit,
      y = y0 + j * unit;
    for (let k = 0; k < n; k++) {
      const p = parts[k],
        dx = x - p.x,
        dy = y - p.y;
      if (di) {
        if (Math.abs(dy) >= p.sy * outer[k]) continue;
        const t = -dx - (p.b * dy) / p.a;
        if (t > 0 && t < di * unit && inside(x + t, y)) return true;
      } else {
        if (Math.abs(dx) >= p.sx * outer[k]) continue;
        const t = -dy - (p.b * dx) / p.c;
        if (t > 0 && t < dj * unit && inside(x, y + t)) return true;
      }
    }
    return false;
  }
  // Likewise, look for gaps between overlapping lobes. When a single
  // Gaussian covers both endpoints it covers the entire edge.
  const cut = parts.map((k) => 2 * Math.log(k.peak / level));
  function gap(i, j, di, dj) {
    const x = x0 + i * unit,
      y = y0 + j * unit;
    for (let k = 0; k < n; k++) {
      const p = parts[k],
        dx = x - p.x,
        dy = y - p.y;
      if ((p.a * dx + 2 * p.b * dy) * dx + p.c * dy * dy > cut[k]) continue;
      const ex = dx + di * unit,
        ey = dy + dj * unit;
      if ((p.a * ex + 2 * p.b * ey) * ex + p.c * ey * ey <= cut[k]) return false;
    }
    return (
      test(i + di / 2, j + dj / 2) < 0 ||
      test(i + di / 4, j + dj / 4) < 0 ||
      test(i + (3 * di) / 4, j + (3 * dj) / 4) < 0
    );
  }
  function split(a, b, i, j, di, dj) {
    return a === b && (a < 0 ? tip(i, j, di, dj) : gap(i, j, di, dj));
  }
  function test(i, j) {
    if ((i | j) % stride) return inside(x0 + i * unit, y0 + j * unit) ? 1 : -1;
    const key = (i + row * j) / stride;
    return flags[key] || (flags[key] = inside(x0 + i * unit, y0 + j * unit) ? 1 : -1);
  }
  const vertices = new Map();
  function vertex(i, j, size, vertical, sign) {
    const key = 2 * (i + j * pitch) + Number(vertical);
    const stored = vertices.get(key);
    if (stored) return stored;
    let lo = 0,
      hi = size;
    while (hi - lo > 2) {
      const mid = (lo + hi) / 2;
      const value = vertical ? test(i, j + mid) : test(i + mid, j);
      if (value === sign) lo = mid;
      else hi = mid;
    }
    const t = (lo + hi) / 2;
    const point = [x0 + (vertical ? i : i + t) * unit, y0 + (vertical ? j + t : j) * unit];
    vertices.set(key, point);
    return point;
  }
  function cell(
    i,
    j,
    size,
    a,
    b,
    c,
    d,
    checkTop = true,
    checkRight = true,
    checkBottom = true,
    checkLeft = true,
  ) {
    const half = size / 2;
    if (size > 4 && size * unit > 0.08) {
      // Only edges with a double crossing need further subdivision.
      // Other edges keep the coarse neighbor's single crossing (or none).
      const splitTop = checkTop && split(a, b, i, j, size, 0);
      const splitRight = checkRight && split(b, c, i + size, j, 0, size);
      const splitBottom = checkBottom && split(d, c, i, j + size, size, 0);
      const splitLeft = checkLeft && split(a, d, i, j, 0, size);
      if (splitTop || splitRight || splitBottom || splitLeft) {
        const top = splitTop || a !== b ? test(i + half, j) : a;
        const right = splitRight || b !== c ? test(i + size, j + half) : b;
        const bottom = splitBottom || c !== d ? test(i + half, j + size) : d;
        const left = splitLeft || d !== a ? test(i, j + half) : a;
        const m = test(i + half, j + half);
        cell(i, j, half, a, top, m, left, splitTop, true, true, splitLeft);
        cell(i + half, j, half, top, b, right, m, splitTop, splitRight, true, true);
        cell(i, j + half, half, left, m, bottom, d, true, true, splitBottom, splitLeft);
        cell(i + half, j + half, half, m, right, c, bottom, true, splitRight, splitBottom, true);
        return;
      }
    }
    if (a === b && a === c && a === d) return;
    const top = a !== b && vertex(i, j, size, false, a);
    const right = b !== c && vertex(i + size, j, size, true, b);
    const bottom = c !== d && vertex(i, j + size, size, false, d);
    const left = d !== a && vertex(i, j, size, true, a);
    if (top && right && left && bottom) {
      if (test(i + half, j + half) === a) segments.push(top, right, bottom, left);
      else segments.push(top, left, bottom, right);
    } else {
      if (top) segments.push(top);
      if (right) segments.push(right);
      if (bottom) segments.push(bottom);
      if (left) segments.push(left);
    }
  }
  // Skip whole tiles certified outside all outer ellipses or entirely
  // inside one component. Overlaps still go through the full mixture test.
  function tile(i, j, num) {
    if (i >= nx || j >= ny) return;
    const x = x0 + i * step,
      y = y0 + j * step;
    const r = num * step * 0.5;
    let possible = false;
    for (let k = 0; k < n; k++) {
      const p = parts[k],
        dx = x + r - p.x,
        dy = y + r - p.y;
      const q = (p.a * dx + 2 * p.b * dy) * dx + p.c * dy * dy;
      const margin = p.stretch * r;
      if (outer[k] > 0 && q <= (outer[k] + margin) ** 2) possible = true;
      if (inner[k] > margin && q < (inner[k] - margin) ** 2) return;
    }
    if (!possible) return;
    if (num > 4) {
      const half = num / 2;
      tile(i, j, half);
      tile(i + half, j, half);
      tile(i, j + half, half);
      tile(i + half, j + half, half);
    } else {
      for (let yy = j; yy < Math.min(ny, j + num); yy++)
        for (let xx = i; xx < Math.min(nx, i + num); xx++) {
          const u = xx * stride,
            v = yy * stride;
          cell(
            u,
            v,
            stride,
            test(u, v),
            test(u + stride, v),
            test(u + stride, v + stride),
            test(u, v + stride),
          );
        }
    }
  }
  tile(0, 0, 2 ** Math.ceil(Math.log2(Math.max(4, nx, ny))));
  return segments;
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = ({ data: group }) => {
    try {
      self.postMessage({ levels: probabilityLevels(group) });
    } catch (err) {
      self.postMessage({ error: err.message });
    }
  };
}
