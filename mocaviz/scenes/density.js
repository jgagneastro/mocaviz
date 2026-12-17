// The columns are screen-right, screen-down and toward the observer. Angles,
// distances and the orthographic projection follow GalacticXYZ.drawGalaxy.
export function frame(camera, w, h) {
  const c = Math.cos(camera.yaw),
    s = Math.sin(camera.yaw),
    t = Math.sin(camera.tilt),
    u = Math.cos(camera.tilt);
  const right = [c, -s, 0],
    down = [-s * t, -c * t, -u],
    near = [-s * u, -c * u, t];
  const px = Math.min(w * 0.45, h * 0.46) / camera.scale;
  const [x0, y0, z0] = camera.center;
  function project(p) {
    const x = p[0] - x0,
      y = p[1] - y0,
      z = p[2] - z0,
      v = x * s + y * c;
    return [w * 0.5 + px * (x * c - y * s), h * 0.5 - px * (v * t + z * u), z * t - v * u];
  }
  return { w, h, px, project, right, down, near, scale: camera.scale };
}

export function stepFor(scale) {
  const mag = 10 ** Math.floor(Math.log10(scale));
  return mag * ([1, 2, 5, 10].find((n) => n * mag >= scale) || 10);
}

// Velocities share the XYZ basis, but carry an independent scale in km/s.
// Project the vector itself without applying the camera's translation to it.
export function projectVelocity(group, F) {
  const v = group?.uvw;
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) return null;
  const speed = Math.hypot(...v);
  const { w, h, right, down, near, project } = F;
  const [x, y] = project(group.center);
  const dot = (a) => v[0] * a[0] + v[1] * a[1] + v[2] * a[2];
  // Share a scale at 12–30 km/s. Outside that range, bound the full length
  // continuously so slow groups stay legible and fast ones fit on screen.
  // Round only the legend value, never the projected length.
  const span = w <= 700 ? Math.min(0.24 * w, 0.15 * h) : Math.min(260, 0.3 * w, 0.3 * h);
  const length = span * Math.min(1, Math.max(0.4, speed / 30));
  const scale = length / (speed || 1);
  const unit = stepFor((span * 0.16) / scale);
  const pixels = unit * scale;
  return { x, y, dx: dot(right) * scale, dy: dot(down) * scale, depth: dot(near), speed, pixels, unit };
}

// The row's last null distinguishes a transverse velocity at RV=0 from a
// retained UVW point. The first vector is a direction locally, and a
// scaled copy of that direction in the encrypted display packet.
export function velocityMembers(rows) {
  const points = [], lines = [];
  for (const [name, x, y, z, ...velocity] of rows) {
    if (velocity.length === 3 && velocity.every(Number.isFinite)) {
      points.push({ name, pos: velocity });
    } else if (velocity.length === 4 && velocity[3] === null) {
      const norm = Math.hypot(x, y, z);
      const tangent = velocity.slice(0, 3);
      if (norm > 0 && Number.isFinite(norm) && tangent.every(Number.isFinite))
        lines.push({ name, tangent, ray: [x / norm, y / norm, z / norm] });
    }
  }
  return { points, lines };
}

// A sphere about the model centre encloses all points and segment endpoints
// through a full turn. No predicted RV or field prior is needed.
export function velocityExtent(center, { points, lines }, extent) {
  let radius = 0;
  function include(pos, ray = pos, rv = 0) {
    const distance = Math.hypot(
      pos[0] - center[0] + rv * ray[0],
      pos[1] - center[1] + rv * ray[1],
      pos[2] - center[2] + rv * ray[2],
    );
    radius = Math.max(radius, distance);
  }
  for (const { pos } of points) include(pos);
  if (extent) for (const { tangent, ray } of lines) {
    include(tangent, ray, -extent);
    include(tangent, ray, extent);
  }
  return radius * 1.14;
}

// Orthographic projection is affine, so the RV interval remains a segment.
// Clip after projecting the two endpoints: a line can cross the entire field
// even when neither endpoint (nor RV=0) lies in the viewport.
export function projectRVLine({ tangent, ray }, F, extent) {
  if (!(extent > 0)) return null;
  const [x, y] = F.project(tangent);
  const step = (v) => F.px * (v[0]*ray[0] + v[1]*ray[1] + v[2]*ray[2]);
  const dx = step(F.right), dy = step(F.down);
  let lo = -extent, hi = extent;
  for (const [start, delta, size] of [[x, dx, F.w], [y, dy, F.h]]) {
    if (Math.abs(delta) < 1e-12) {
      if (start < 0 || start > size) return null;
      continue;
    }
    const a = -start / delta, b = (size - start) / delta;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    if (lo > hi) return null;
  }
  if ((hi - lo) * Math.hypot(dx, dy) < 0.25) return null;
  return [x + dx*lo, y + dy*lo, x + dx*hi, y + dy*hi];
}

export function drawRVLines(ctx, F, lines, extent, hex, weight) {
  if (!extent || !weight || !lines.length) return 0;
  let count = 0;
  ctx.save();
  ctx.beginPath();
  for (const line of lines) {
    const segment = projectRVLine(line, F, extent);
    if (!segment) continue;
    ctx.moveTo(segment[0], segment[1]);
    ctx.lineTo(segment[2], segment[3]);
    count++;
  }
  if (count) {
    // One stroke for all subpaths caps their combined opacity at crossings.
    ctx.strokeStyle = hex;
    ctx.lineWidth = 1;
    ctx.globalAlpha = weight * Math.max(0.065, 0.21 / Math.sqrt(1 + count / 70));
    ctx.stroke();
  }
  ctx.restore();
  return count;
}

// Only the geometry and available stars change. Physical distance, age,
// principal axes and the fit count are properties of the same association.
export function inSpace(row, space) {
  const velocity = space === 'uvw';
  const { center, radius, bound, levels, kernels } = velocity ? row.kinematic : row;
  return prepare({
    ...row,
    space,
    xyz: row.center,
    nXYZ: row.n,
    n: velocity ? row.nUVW : row.n,
    center,
    radius,
    bound,
    levels,
    kernels,
  });
}

export function prepare(group) {
  // Both marginals retain all off-diagonal terms of their covariance block.
  for (const k of group.kernels) {
    const [, x, y, z] = k;
    k.pos = [x, y, z];
  }
  group.distance = Math.hypot(...(group.xyz ?? group.center));
  return group;
}

function bilinear(k, p, q) {
  return (
    p[0] * (k[4] * q[0] + k[5] * q[1] + k[6] * q[2]) +
    p[1] * (k[5] * q[0] + k[7] * q[1] + k[8] * q[2]) +
    p[2] * (k[6] * q[0] + k[8] * q[1] + k[9] * q[2])
  );
}

// Marginalize the 3D kernel along the camera ray. The remaining bivariate
// Gaussian has covariance R C Rᵀ, with R the first two screen axes.
export function projectKernel(k, F, origin) {
  const { right: r, down: b, px } = F;
  const [x, y, z] = F.project(k.pos);
  const xx = bilinear(k, r, r),
    yy = bilinear(k, b, b),
    xy = bilinear(k, r, b);

  const det = xx * yy - xy * xy,
    inv = 1 / (det * px * px);
  const majorVariance = (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2;
  // Convolve the entire mixture with one screen-space kernel. Recompute
  // the projected peaks to preserve the relative integrated weights.
  const smooth = 0.78 / (px * px);
  const amp = k[0] / Math.sqrt(det + smooth * (xx + yy + smooth));
  return {
    x,
    y,
    z: z - origin,
    a: yy * inv,
    b: -xy * inv,
    c: xx * inv,
    sx: Math.sqrt(xx) * px,
    sy: Math.sqrt(yy) * px,
    xy: xy * px * px,
    amplitude: amp,
    major: Math.sqrt(majorVariance) * px,
    width: Math.sqrt(Math.sqrt(det)) * px,
  };
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));

// Deposit the integrated optical depth on a coarse screen grid. Bilinear
// interpolation in both directions keeps the transition smooth while orbiting.
function adaptDepth(items, w, h, scale) {
  const step = Math.max(64, Math.min(w, h) / 7);
  const stride = Math.ceil(w / step) + 3;
  const grid = new Float32Array(stride * (Math.ceil(h / step) + 3));
  let total = 0;
  for (const o of items) {
    if (o.focus || !o.parts.length) continue;
    const gx = 1 + o.x / step,
      gy = 1 + o.y / step;
    const i = Math.floor(gx),
      j = Math.floor(gy);
    if (i < 0 || j < 0 || i + 1 >= stride || j + 1 >= grid.length / stride) continue;
    const a = gx - i,
      b = gy - j,
      k = i + stride * j;
    let area = 0;
    for (const p of o.parts) area += (2 * Math.PI * p.width * p.width * p.amplitude) / o.amp;
    const depth = o.shade * o.haze * area;
    total +=
      depth *
      clamp01(0.5 + Math.min(o.x, w - o.x) / step) *
      clamp01(0.5 + Math.min(o.y, h - o.y) / step);
    const mass = depth / (step * step + area * 0.2);
    grid[k] += mass * (1 - a) * (1 - b);
    grid[k + 1] += mass * a * (1 - b);
    grid[k + stride] += mass * (1 - a) * b;
    grid[k + stride + 1] += mass * a * b;
  }
  const average = total / (w * h);
  for (const o of items) {
    if (o.focus || !o.parts.length) continue;
    const gx = 1 + (clamp01(o.x / w) * w) / step,
      gy = 1 + (clamp01(o.y / h) * h) / step;
    const i = Math.floor(gx),
      j = Math.floor(gy),
      k = i + stride * j;
    const a = gx - i,
      b = gy - j;
    const local =
      ((1 - a) * grid[k] + a * grid[k + 1]) * (1 - b) +
      ((1 - a) * grid[k + stride] + a * grid[k + stride + 1]) * b;
    const crowd = Math.max(0, average - 0.55, local - 1.4);
    if (!crowd) continue;
    // Narrow the layer of densities in focus. Each receding group keeps a
    // single marker at its strongest kernel. Hover blends in the mixture.
    o.fade = 1 / (1 + ((Math.abs(o.depth) / scale) * crowd * 8) ** 2.5);
    o.peak = o.parts.reduce((a, b) => (a.amplitude > b.amplitude ? a : b));
  }
}

// Estimate crowding in the image, independently of the physical density
// within each GMM. Deposit and resample on a small CSS-pixel grid. The
// separable [1/2, 1, 1/2] filter gives a soft footprint to point markers too.
function sparseVisibility(items, w, h) {
  const step = 13;
  const stride = Math.ceil(w / step) + 6;
  const size = stride * (Math.ceil(h / step) + 6);
  const grid = new Float32Array(size), temp = new Float32Array(size);
  for (const o of items) {
    if (o.x < -step || o.y < -step || o.x > w + step || o.y > h + step) continue;
    const u = 2 + o.x / step, v = 2 + o.y / step;
    const i = Math.floor(u), j = Math.floor(v);
    const a = u - i, b = v - j, k = i + stride * j;
    const mass = clamp01(o.haze / 0.36);
    grid[k] += mass * (1 - a) * (1 - b);
    grid[k + 1] += mass * a * (1 - b);
    grid[k + stride] += mass * (1 - a) * b;
    grid[k + stride + 1] += mass * a * b;
  }
  for (let k = 1; k < size - 1; k++)
    temp[k] = grid[k] + 0.5 * (grid[k - 1] + grid[k + 1]);
  for (let k = stride; k < size - stride; k++)
    grid[k] = temp[k] + 0.5 * (temp[k - stride] + temp[k + stride]);
  for (const o of items) {
    if (o.focus || o.x < -step || o.y < -step || o.x > w + step || o.y > h + step) continue;
    const u = 2 + o.x / step, v = 2 + o.y / step;
    const i = Math.floor(u), j = Math.floor(v);
    const a = u - i, b = v - j, k = i + stride * j;
    const local = ((1-a)*grid[k] + a*grid[k+1])*(1-b) +
                  ((1-a)*grid[k+stride] + a*grid[k+stride+1])*b;
    // Remove the exact self-contribution even between grid centres. Preserve
    // depth culling while zoomed into the foreground and fade at frame edges.
    const mass = clamp01(o.haze / 0.36);
    const neighbors = Math.max(0, local - mass*(1-a+a*a)*(1-b+b*b));
    const edge = clamp01(1 + Math.min(o.x, w-o.x, o.y, h-o.y) / step);
    o.boost = edge * mass * mass / (1 + (neighbors / 5) ** 2);
  }
}

export function scene(groups, F, selected, adaptive = true, sparse = adaptive) {
  const { px, w, h, scale } = F;
  const items = [];
  let visible = 0;
  for (const g of groups) {
    const [x, y, depth] = F.project(g.center);
    const bound = g.bound * px,
      margin = Math.max(5, bound);
    if (x < -margin || x > w + margin || y < -margin || y > h + margin) continue;
    const distance = Math.abs(depth) / scale;
    const focus = g === selected || g.staged === true;
    // Suppress only the huge tails of objects whose centers are far outside
    // the local field, especially elongated distant-cluster uncertainties.
    if ((Math.abs(x - w / 2) > w * 1.12 || Math.abs(y - h / 2) > h * 1.2) && !focus) continue;
    // A zoomed camera sees a local volume. Distant foreground and background
    // structures fade continuously instead of obscuring everything nearby.
    const haze = focus
      ? 1
      : Math.max(clamp01((scale - 2400) / 2500) * 0.36, 1 / (1 + (distance / 0.7) ** 5));
    if (haze < 0.007) continue;
    const item = { g, x, y, depth, haze, focus, parts: [], r: g.radius * px };
    const kernels = g.kernels;
    let l = Infinity,
      t = Infinity,
      r = -Infinity,
      b = -Infinity,
      amp = 0,
      width = 0,
      span = 0;
    if (bound >= 4.5 || focus) {
      for (const k of kernels) {
        const p = projectKernel(k, F, depth);
        l = Math.min(l, p.x - 3.45 * p.sx);
        r = Math.max(r, p.x + 3.45 * p.sx);
        t = Math.min(t, p.y - 3.45 * p.sy);
        b = Math.max(b, p.y + 3.45 * p.sy);
        amp += p.amplitude;
        width = Math.max(width, p.width);
        span = Math.max(span, p.major);
        item.parts.push(p);
      }
    }
    const compact = !focus && (bound < 4.5 || (width < 0.8 && item.r < 2.0) || item.r < 0.85);
    if (compact) {
      item.size = Math.min(6, Math.max(3.3, 2.8 + item.r * 0.75));
      item.parts.length = 0;
      l = x - item.size;
      r = x + item.size;
      t = y - item.size;
      b = y + item.size;
    }
    if (r < 0 || l > w || b < 0 || t > h) continue;
    item.bounds = [l, t, r, b];
    item.amp = amp;
    item.shade = (0.035 + 1.23 / (1 + (width / 18) ** 1.25)) / (1 + span / 60);
    item.fade = 1;
    items.push(item);
    if (x >= 0 && x <= w && y >= 0 && y <= h) visible++;
  }
  if (adaptive) adaptDepth(items, w, h, scale);
  if (sparse && items.length) sparseVisibility(items, w, h);
  // The stage screen-blends all its densities. Preserve submission order
  // across depth crossings, including the fade from stars to gas.
  if (!items.every((o) => o.g.staged)) items.sort((a, b) => a.depth - b.depth);
  return { items, visible };
}

// Screen-space hit testing uses projected Mahalanobis distances to each peak,
// so separated peaks are reachable even far from the weighted centroid.
export function hit(items, x, y, prefer = null, candidates = null) {
  let best = null,
    score = Infinity;
  for (const o of items) {
    const [l, t, r, b] = o.bounds;
    if (x < l - 8 || x > r + 8 || y < t - 8 || y > b + 8 || o.haze < 0.055) continue;
    if (o.fade < 0.08 && o.g !== prefer && Math.hypot(o.peak.x - x, o.peak.y - y) > 10) continue;
    // A resolved mixture can have an empty gap at its weighted center.
    let d = o.parts.length ? Infinity : Math.hypot(o.x - x, o.y - y),
      q = Infinity,
      width = 0;
    for (const k of o.parts) {
      const dx = x - k.x,
        dy = y - k.y;
      q = Math.min(q, dx * dx * k.a + 2 * dx * dy * k.b + dy * dy * k.c);
      const distance = Math.hypot(dx, dy);
      if (distance < d) {
        d = distance;
        width = k.width;
      }
    }
    if (d > 10 && q > 5.8) continue;
    const sigma = Math.sqrt(Math.max(0, q));
    // Staged objects keep their original depth preference. On the full
    // map a broad, nearby tail can otherwise outrank even a direct hit
    // on a compact peak. Give peaks a small screen-space target and use
    // the apparent kernel width, never the enclosing 3D volume.
    const value = o.g.staged
      ? Math.min(d / 10, 0.13 + sigma * 0.35 + d / 360) + (1 - o.haze) * 0.86
      : Math.min(d / 20, 0.44 + sigma * 0.32 + d / 90) +
        (1 - o.haze) * 0.16 +
        (0.22 * width) / (width + 20);
    if (candidates) candidates.push({ group: o.g, value });
    if (value < score) {
      score = value;
      best = o;
    }
  }
  return best;
}

// Only Shift-clicks and taps need the full list. Hover keeps a linear scan.
export function groupsAt(items, x, y) {
  const candidates = [];
  hit(items, x, y, null, candidates);
  return candidates.sort((a, b) => a.value - b.value).map(({ group }) => group);
}

// A stationary pointer can lose a moving target, but cannot acquire one.
// Anchor the movement threshold to the last point that still picked the
// current group, not the previous mouse event (slow motions must accumulate).
export class HoverIntent {
  constructor(distance = 9) {
    this.distance = distance;
    this.clear();
  }
  clear() {
    this.current = this.pending = this.last = this.anchor = this.entered = null;
  }
  movedSinceEntry() {
    return (
      !!this.current &&
      Math.hypot(this.last.x - this.entered.x, this.last.y - this.entered.y) >= this.distance
    );
  }
  sample(point, now, pick, valid) {
    if (!point) {
      this.clear();
      return null;
    }
    if (this.current && !valid(this.current)) this.current = null;
    if (point !== this.last) {
      this.last = point;
      const next = pick();
      const hold =
        this.current && Math.hypot(point.x - this.anchor.x, point.y - this.anchor.y) < this.distance;
      if (next === this.current || hold) {
        if (next === this.current) this.anchor = point;
        this.pending = null;
      } else if (this.pending !== next) {
        this.pending = next;
        this.since = now;
      }
    }
    if (this.pending && !valid(this.pending)) this.pending = null;
    if (this.pending && now - this.since >= 120) {
      this.current = this.pending;
      this.entered = this.anchor = point;
      this.pending = null;
    }
    return this.current;
  }
}

// Time-based easing. Reversals start at the visible level, even on a
// slow frame or when the pointer comes back before a fade finishes.
export function fadeTo(fade, target, now, duration = 500) {
  if (fade.target !== target) {
    fade.from = fade.value ?? 0;
    fade.start = now;
    fade.duration = duration;
    fade.target = target;
  }
  const t = clamp01((now - fade.start) / fade.duration);
  fade.value = t === 1 ? target : fade.from + (target - fade.from) * t * t * (3 - 2 * t);
  return fade.value !== target;
}

export function updatePreviews(previews, hover, selected, now) {
  if (selected) previews.delete(selected);
  if (hover && hover !== selected && !previews.has(hover)) previews.set(hover, {});
  let changing = false;
  for (const [g, fade] of previews) {
    if (fadeTo(fade, g === hover ? 1 : 0, now)) changing = true;
    else if (!fade.value) previews.delete(g);
  }
  return changing;
}

// Each kernel gets a tight oriented quad in its projected principal frame.
// For a single group, same-color alpha compositing with 1-exp(-tau) is exactly
// 1-exp(-sum(tau)). That is the line integral through the entire XYZ mixture,
// followed by a common opacity transfer. No per-component boundary is drawn.
const vertex = `#version 300 es
layout(location=0) in vec2 center;
layout(location=1) in vec4 axes;
layout(location=2) in vec4 ink;
uniform vec2 view;
out vec2 uv;
flat out vec4 tone;
void main(){
  uv=(vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.)*3.25;
  vec2 coord=center+mat2(axes.xy,axes.zw)*uv;
  gl_Position=vec4((coord/view*2.-1.)*vec2(1.,-1.),0.,1.);
  tone=ink;
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
flat in vec4 tone;
uniform bool components;
uniform bool lines;
uniform bool stage;
out vec4 color;
void main(){
  float r2=dot(uv,uv);
  float a=exp(-.5*r2);
  if(components&&lines){
    float w=clamp(fwidth(r2),.045,1.4);
    a=.26*a+1.5*(1.-smoothstep(0.,w,abs(r2-3.505882)))+
      .48*(1.-smoothstep(0.,w,abs(r2-7.814728)));
  }
  float alpha=1.-exp(-a*tone.a);
  color=vec4(stage ? tone.rgb * alpha : tone.rgb, alpha);
}`;

function program(gl) {
  const program = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return (name) => gl.getUniformLocation(program, name);
}

export function splats(items, previews, options, emit) {
  function paint(o) {
    // Hover adds one fifth of the extra light of a selection. Blend
    // the final gains, including the adaptive depth and marker terms.
    const level = o.focus ? 1 : 0.2 * (previews?.get(o.g)?.value ?? 0);
    const boost = o.boost ?? 0;
    const alpha = options.opacity * (o.g.stellar ?? 1);
    if (!o.parts.length) {
      const size = 1.13 + 0.95 * boost;
      const idle = 0.38 * o.haze + boost * (0.97 - 0.38 * o.haze);
      const peak = 1.3 * (o.haze + boost * (1 - o.haze));
      emit(o.g, o.x, o.y, size, 0, 0, size, alpha * (idle + (peak - idle) * level) * 1.75);
      return;
    }
    if (!o.focus && o.peak) {
      emit(o.g, o.peak.x, o.peak.y, 1.6, 0, 0, 1.6, alpha * o.haze * 0.38 * (1 - level) * (1 - o.fade) * 1.6);
    }
    // Lift a whole mixture together. Keep the weights and the selected
    // and staged render paths intact, and cap broad foreground washes.
    const base = 0.52 * (options.components ? 0.95 : o.shade) * o.fade * o.haze;
    const target = 1.04 / (1 + o.r / 25);
    const idle = base + boost * Math.max(0, target - base);
    const peak = 1.3 * 0.92 * (o.haze + boost * (1 - o.haze));
    const gain = idle * (1 - level) + peak * level;
    if (alpha * gain < 0.002) return;
    for (const p of o.parts) {
      const xx = p.sx * p.sx,
        yy = p.sy * p.sy,
        twice = 2 * p.xy;
      const angle = Math.atan2(twice, xx - yy) * 0.5;
      const a = Math.cos(angle),
        b = Math.sin(angle),
        d = Math.hypot(xx - yy, twice);
      // The display PSF keeps unresolved axes visible without modifying the
      // covariance used for probability levels or member positions.
      const major = Math.sqrt((xx + yy + d) * 0.5 + 0.78),
        minor = Math.sqrt((xx + yy - d) * 0.5 + 0.78);
      const opacity = alpha * gain * (options.components ? 1 : p.amplitude / o.amp);
      emit(o.g, p.x, p.y, major * a, major * b, -minor * b, minor * a, opacity);
    }
  }
  // Do not change the layering when hover begins or ends. The selected
  // group always draws last, above all fading previews.
  let selected;
  for (const o of items) {
    if (o.focus && !o.g.staged) selected = o;
    else paint(o);
  }
  if (selected) paint(selected);
}

export function renderer(canvas, software) {
  const gl = !software && canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false });
  if (!gl) return fallback(canvas);
  const loc = program(gl),
    view = loc('view'),
    components = loc('components'),
    lines = loc('lines'),
    stage = loc('stage');
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  for (const [i, size, offset] of [
    [0, 2, 0],
    [1, 4, 8],
    [2, 4, 24],
  ]) {
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 40, offset);
    gl.enableVertexAttribArray(i);
    gl.vertexAttribDivisor(i, 1);
  }
  let batch = new Float32Array(10 * 20000);
  return function draw(items, previews, options, F) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(view, F.w, F.h);
    gl.uniform1i(components, options.components ? 1 : 0);
    gl.uniform1i(lines, options.rims ? 1 : 0);
    gl.uniform1i(stage, options.staged ? 1 : 0);
    // Screen blending keeps both colors visible where staged groups overlap.
    if (options.staged)
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let n = 0;
    splats(items, previews, options, (g, x, y, a, b, c, d, opacity) => {
      if (n === batch.length) {
        const large = new Float32Array(n * 2);
        large.set(batch);
        batch = large;
      }
      batch[n++] = x;
      batch[n++] = y;
      batch[n++] = a;
      batch[n++] = b;
      batch[n++] = c;
      batch[n++] = d;
      batch[n++] = g.rgb[0];
      batch[n++] = g.rgb[1];
      batch[n++] = g.rgb[2];
      batch[n++] = opacity;
    });
    gl.bufferData(gl.ARRAY_BUFFER, batch.subarray(0, n), gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n / 10);
  };
}

function fallback(canvas) {
  const ctx = canvas.getContext('2d'),
    sprites = new Map();
  function sprite(hex) {
    if (sprites.has(hex)) return sprites.get(hex);
    const s = document.createElement('canvas');
    s.width = s.height = 96;
    const c = s.getContext('2d'),
      gradient = c.createRadialGradient(48, 48, 0, 48, 48, 48);
    for (let i = 0; i <= 32; i++) {
      const a = Math.round(255 * Math.exp(-0.5 * ((3.25 * i) / 32) ** 2));
      gradient.addColorStop(i / 32, hex + a.toString(16).padStart(2, '0'));
    }
    c.fillStyle = gradient;
    c.fillRect(0, 0, 96, 96);
    if (sprites.size > 240) sprites.clear();
    sprites.set(hex, s);
    return s;
  }
  return function draw(items, previews, options, F) {
    const px = canvas.width / F.w;
    ctx.resetTransform();
    ctx.globalCompositeOperation = options.staged ? 'screen' : 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    splats(items, previews, options, (g, x, y, a, b, c, d, opacity) => {
      ctx.setTransform(a * px, b * px, c * px, d * px, x * px, y * px);
      ctx.globalAlpha = 1 - Math.exp(-opacity * (options.components ? 0.35 : 1.15));
      ctx.drawImage(sprite(g.hex), -3.25, -3.25, 6.5, 6.5);
      if (options.components && options.rims) {
        ctx.strokeStyle = g.hex;
        ctx.lineWidth = Math.min(0.2, 1.5 / Math.sqrt(a * d - b * c));
        ctx.globalAlpha = 1 - Math.exp(-opacity * 1.5);
        ctx.beginPath();
        ctx.arc(0, 0, 1.8724, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha *= 0.5;
        ctx.beginPath();
        ctx.arc(0, 0, 2.7955, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  };
}
