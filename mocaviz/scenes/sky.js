// Render the two poles of the same ESO panorama on tangent planes. Longitude
// is singular at the center of each plane, but the plane-to-camera map is not.
// Crossfade into the shared GalacticXYZ sky before its flat polar fade begins.
const radians = Math.PI / 180;
const halfFov = 21 * radians;
// Include the corners of a near-polar view. At |b| = 58° the unfiltered
// longitude texels are already about half as wide as they are tall.
const outer = 41 * radians;
const inner = 53 * radians;
const radius = 1 / Math.tan(outer);
// Keep about 780 pixels per radian at the pole and a single central texel.
const side = 1793;
const unit = side / (2 * radius);

// The first and last texels are neighbors. Integrate longitude over a constant
// angular footprint using row integrals, including when it crosses the seam.
function rowValue(sums, offset, width, x, channel) {
  const turns = Math.floor(x / width);
  const u = x - turns * width;
  const i = Math.floor(u);
  const start = offset + channel;
  const p = start + 3 * i;
  return turns * sums[start + width * 3] + sums[p] + (u - i) * (sums[p + 3] - sums[p]);
}

export function polarFace({ data, width, height }, north, size = side) {
  const stride = 3 * (width + 1);
  const sums = new Uint32Array(height * stride);
  for (let j = 0; j < height; j++) {
    let src = (north ? j : height - j - 1) * width * 4;
    let p = j * stride;
    for (let i = 0; i < width; i++, src += 4, p += 3) {
      for (let k = 0; k < 3; k++) sums[p + 3 + k] = sums[p + k] + data[src + k];
    }
  }
  const pixels = new Uint8ClampedArray(size * size * 4);
  const scale = (2 * radius) / size;
  const a = Math.sin(outer),
    b = Math.sin(inner);
  for (let j = 0; j < size; j++) {
    const y = (j + 0.5 - size / 2) * scale;
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5 - size / 2) * scale;
      const r2 = x * x + y * y;
      if (r2 >= radius * radius) continue;
      const z = 1 / Math.sqrt(1 + r2);
      const r = Math.sqrt(r2);
      const u = r ? (0.5 - Math.atan2(y, x) / (2 * Math.PI)) * width : 0;
      const v = Math.max(0, (Math.atan(r) * width) / (2 * Math.PI) - 0.5);
      const row = Math.floor(v);
      const f = v - row;
      const offset = row * stride;
      // The projected width of a longitude texel decreases as cos(latitude).
      // At the exact pole the footprint spans an entire ring, independent of yaw.
      const span = r ? Math.min(width, 1.8 / (r * z)) : width;
      const lo = u - span / 2,
        hi = u + span / 2;
      const p = 4 * (i + size * j);
      for (let k = 0; k < 3; k++) {
        const top = rowValue(sums, offset, width, hi, k) - rowValue(sums, offset, width, lo, k);
        const bottom =
          rowValue(sums, offset + stride, width, hi, k) - rowValue(sums, offset + stride, width, lo, k);
        pixels[p + k] = (top * (1 - f) + bottom * f) / span;
      }
      const t = Math.min(1, (z - a) / (b - a));
      pixels[p + 3] = 255 * t * t * (3 - 2 * t);
    }
  }
  return pixels;
}

// Project a direction (x, y, pole) using the same camera basis and vertical
// field of view as GalacticXYZ.cameraRay. CSS uses column-major matrices.
export function polarMatrix(yaw, tilt, height) {
  const pole = tilt < 0 ? 1 : -1;
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    t = Math.sin(tilt),
    u = Math.cos(tilt);
  const focal = height / (2 * Math.tan(halfFov));
  const k = focal / unit;
  return [
    k * c,
    -k * t * s,
    0,
    (u * s) / unit,
    -k * s,
    -k * t * c,
    0,
    (u * c) / unit,
    0,
    0,
    1,
    0,
    0,
    -focal * u * pole,
    0,
    -pole * t,
  ];
}

export function polarSky(image, layer, schedule) {
  const faces = new Map();
  const source = document.createElement('canvas');
  const width = (source.width = image.naturalWidth);
  const rows = (source.height = Math.ceil((width * (Math.PI / 2 - outer)) / (2 * Math.PI)) + 2);
  const ctx = source.getContext('2d', { willReadFrequently: true });
  const worker = new Worker(new URL('./sky.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: { north, pixels } }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    canvas.style.margin = -side / 2 + 'px';
    canvas.hidden = true;
    canvas.getContext('2d').putImageData(new ImageData(pixels, side, side), 0, 0);
    layer.append(canvas);
    faces.set(north, canvas);
    if (faces.size === 2) worker.terminate();
    schedule();
  };
  for (const north of [true, false]) {
    ctx.drawImage(image, 0, north ? 0 : rows - image.naturalHeight);
    const band = ctx.getImageData(0, 0, width, rows);
    worker.postMessage({ north, band }, [band.data.buffer]);
  }
  source.width = source.height = 1;
  return (yaw, tilt, height, enabled) => {
    const visible = enabled && Math.abs(tilt) + halfFov > outer;
    const lookingNorth = tilt < 0;
    for (const [north, canvas] of faces) {
      const hide = !visible || north !== lookingNorth;
      if (canvas.hidden !== hide) canvas.hidden = hide;
      if (!hide) canvas.style.transform = 'matrix3d(' + polarMatrix(yaw, tilt, height).join(',') + ')';
    }
  };
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = ({ data: { north, band } }) => {
    const pixels = polarFace(band, north);
    self.postMessage({ north, pixels }, [pixels.buffer]);
  };
}
