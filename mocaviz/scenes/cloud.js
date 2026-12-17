// An illustrative, clumpy 3-D gas distribution. Filament nodes have fixed
// identities in space. They are projected anew whenever the camera moves.
const clamp = (x) => Math.max(0, Math.min(1, x));
export function filaments(id) {
  let seed = 137;
  for (const c of id) seed = (Math.imul(31, seed) + c.charCodeAt(0)) | 0;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  const jitter = () => random() + random() + random() - 1.5;
  const points = [];
  function branch(p, r, axis, depth, weight) {
    points.push([...p, r, weight]);
    if (!depth) return;
    const next = axis.map((x) => x * 0.68 + jitter() * 0.65);
    for (let j = 0; j < 5; j++) {
      const s = j * 0.6 - 1.2;
      const q = p.map((x, i) => x + r * (s * axis[i] + jitter() * 0.7));
      branch(q, r * (0.38 + 0.14 * random()), next, depth - 1, weight * (0.44 + random() * 0.65));
    }
  }
  const dir = [0.84, jitter(), jitter()];
  branch([-0.2, -0.04, 0.08], 0.8, dir, 5, 1);
  branch([0.35, 0.14, -0.2], 0.56, [-0.5, 0.85, jitter()], 5, 0.87);
  return points;
}

// Project directly onto one pixel grid for the whole frame. Work only in
// the visible part of each cloud, plus one sample for the lighting gradient.
function scatter(layer, bounds, F, e, projected, time, opacity) {
  const { field, light, width, height, scale } = layer;
  const alpha = Math.min(1, e.phase.cloud * opacity);
  if (!alpha) return;
  const [cx, cy] = projected;
  const x = cx * scale - 0.5,
    y = cy * scale - 0.5;
  const k = scale * Math.max(10, e.radius * F.px * (1 + 0.16 * Math.tanh((-time - e.row.age) / 3)));
  const left = Math.max(0, Math.floor(x - 4 * k)),
    top = Math.max(0, Math.floor(y - 4 * k));
  const right = Math.min(width, Math.ceil(x + 4 * k)),
    bottom = Math.min(height, Math.ceil(y + 4 * k));
  if (left >= right || top >= bottom) return;
  bounds.left = Math.min(bounds.left, left);
  bounds.right = Math.max(bounds.right, right);
  bounds.top = Math.min(bounds.top, top);
  bounds.bottom = Math.max(bounds.bottom, bottom);
  const stride = right - left + 2,
    rows = bottom - top + 2;
  field.fill(0, 0, stride * rows);
  const r = F.right,
    b = F.down;
  e.gas ??= filaments(e.id);
  // The warp and the 3-D filament identities depend only on the epoch and group.
  const t = (-time - e.row.age) * 0.36;
  for (const [a, c, d, size, strength] of e.gas) {
    const u = a + 0.1 * Math.sin(2.6 * c + t) + 0.04 * Math.sin(6 * d - t),
      v = c + 0.11 * Math.sin(3.1 * d - 0.7 * t) + 0.05 * Math.sin(7 * a + t),
      w = d + 0.08 * Math.cos(2 * a + 1.3 * t);
    const x0 = x - left + 1 + k * (u * r[0] + v * r[1] + w * r[2]),
      y0 = y - top + 1 + k * (u * b[0] + v * b[1] + w * b[2]);
    // Keep a fixed intrinsic width in cloud coordinates. Broaden unresolved
    // knots continuously, conserving their integral as they cross pixels.
    const variance = (k * Math.max(0.65 / 56, size * 0.72)) ** 2;
    const filtered = variance + 0.65 ** 2;
    const weight = (strength * variance) / filtered;
    const limit = 2.7 * Math.sqrt(filtered),
      inv = 1 / (7.29 * filtered);
    const x1 = Math.max(0, Math.ceil(x0 - limit)),
      x2 = Math.min(stride - 1, Math.floor(x0 + limit));
    if (x1 > x2) continue;
    const y2 = Math.min(rows - 1, Math.floor(y0 + limit));
    for (let j = Math.max(0, Math.ceil(y0 - limit)); j <= y2; j++) {
      const dy = (j - y0) ** 2;
      for (let i = x1; i <= x2; i++) {
        const f = Math.max(0, 1 - ((i - x0) ** 2 + dy) * inv);
        field[j * stride + i] += f * f * f * weight;
      }
    }
  }
  const [red, green, blue] = e.g.rgb;
  for (let j = top; j < bottom; j++) {
    let i = (j - top + 1) * stride + 1,
      p = (j * width + left) * 4;
    for (let col = left; col < right; col++, i++, p += 4) {
      const tau = field[i];
      if (tau < 0.001) continue;
      const slope = field[i + 1] - field[i - 1] + field[i + stride] - field[i - stride];
      const rim = clamp(0.36 + 0.8 * slope + 0.15 * Math.sin(tau * 1.7));
      const dust = 1 / (1 + 0.07 * tau * tau);
      const glow = (0.47 + rim * 0.92) * dust,
        haze = 9 / 255 + rim * rim * 0.34 * dust;
      const a = alpha * (1 - Math.exp(-0.64 * tau));
      // Screen in premultiplied color: 1 - product(1 - alpha_i * color_i).
      // No cloud wins a depth test. Round only once after all have contributed.
      light[p] += (1 - light[p]) * a * clamp(glow * red + haze);
      light[p + 1] += (1 - light[p + 1]) * a * clamp(glow * green + haze);
      light[p + 2] += (1 - light[p + 2]) * a * clamp(glow * blue + haze);
      light[p + 3] += (1 - light[p + 3]) * a;
    }
  }
}

export function cloudLayer(createCanvas = () => document.createElement('canvas')) {
  let buffer, ctx, field, light, image, previous, crop;
  return (front, F, entries, time, opacity, detail = 'balanced') => {
    if (!opacity) return;
    const clouds = entries.filter((e) => e.phase.cloud > 0);
    if (!clouds.length) return;
    // Even Float32 rounding stays identical if the stage order changes.
    clouds.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Only the gas uses this grid. Keep its resolution fixed across zoom,
    // orbital motion and changes in the number of visible groups.
    const quality = detail === 'high' ? 1 : detail === 'fast' ? 0.4 : 0.65;
    const scale = quality * Math.min(1, Math.sqrt(1500000 / (F.w * F.h)));
    // Overlay redraws and other UI events need no new gas projection. Copy the
    // numeric inputs since entries, colors and camera coordinates can mutate.
    const projected = clouds.map((e) => F.project(e.center));
    const key = [time, opacity, scale, F.w, F.h, F.px, ...F.right, ...F.down];
    for (const [i, e] of clouds.entries()) {
      const [x, y] = projected[i];
      key.push(e.id, e.row.age, e.phase.cloud, e.radius, x, y, ...e.g.rgb);
    }
    if (previous?.length === key.length && key.every((v, i) => previous[i] === v)) {
      if (crop) front.drawImage(buffer, ...crop);
      return;
    }
    const width = Math.ceil(F.w * scale),
      height = Math.ceil(F.h * scale);
    if (!buffer) {
      buffer = createCanvas();
      ctx = buffer.getContext('2d');
    }
    if (!image || buffer.width !== width || buffer.height !== height) {
      buffer.width = width;
      buffer.height = height;
      image = ctx.createImageData(width, height);
      light = new Float32Array(width * height * 4);
      field = new Float32Array((width + 2) * (height + 2));
    }
    const bounds = { left: width, top: height, right: 0, bottom: 0 };
    const layer = { field, light, width, height, scale };
    for (const [i, e] of clouds.entries()) scatter(layer, bounds, F, e, projected[i], time, opacity);
    previous = key;
    crop = null;
    const { left, top, right, bottom } = bounds;
    if (right <= left) return;
    const data = image.data;
    for (let y = top; y < bottom; y++) {
      const start = 4 * (y * width + left),
        end = 4 * (y * width + right);
      for (let i = start; i < end; i += 4) {
        const a = light[i + 3];
        const k = a ? 255 / a : 0;
        data[i] = light[i] * k;
        data[i + 1] = light[i + 1] * k;
        data[i + 2] = light[i + 2] * k;
        data[i + 3] = a * 255;
      }
      light.fill(0, start, end);
    }
    const w = right - left,
      h = bottom - top;
    ctx.putImageData(image, 0, 0, left, top, w, h);
    crop = [left, top, w, h, left / scale, top / scale, w / scale, h / scale];
    front.drawImage(buffer, ...crop);
  };
}
