// Shared heliocentric overlays for BANYAN and Traceback Explorer.
import { projectKernel, stepFor } from './density.js';
import { probabilityLevels, projectMixture, silhouette } from './contours.js';
const $ = (id) => document.getElementById(id);

// Projects Explorer keeps the frames mounted. Give a reactivated map
// the same shortcuts as a fresh visit without touching camera state.
export function projectFocus(view) {
  if (parent === window) return;
  window.addEventListener('message', (event) => {
    if (
      event.source === parent &&
      event.origin === 'http://' + location.hostname + ':8910' &&
      event.data === 'pe:focus-map'
    )
      view.focus({ preventScroll: true });
  });
}

// Let the same camera button handle pointer and keyboard activation. Range
// sliders can keep focus after a seek, but text fields own typed letters.
export function rotationShortcut(event, button) {
  if (event.key !== 'r' && event.key !== 'R') return false;
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.target.isContentEditable ||
    event.target.matches('textarea, select, input:not([type="range"]):not([type="checkbox"])')
  )
    return false;
  event.preventDefault();
  button.click();
  return true;
}

// A zero spinRate set by a gesture is distinct from an explicit Pause.
export function initialCamera(scale) {
  // Keep flicks enabled, with no rotation until the user moves the view.
  return { yaw: 2.35, tilt: 0.62, center: [0, 0, 0], scale, autoRotate: true, spinRate: 0 };
}

// Copy the pivot. The orbit sampler mutates its centers on every time step.
export function atCurrentZoom(camera, point) {
  return { center: point.slice(), scale: camera.scale };
}

// Older cached GalacticXYZ builds retain the previous spin on click.
// Clear it on press too, without disabling subsequent signed flicks.
export function beginGesture(
  camera,
  rotation,
  event,
  position,
  onRotationChange,
  { shiftSelect = false } = {},
) {
  const previous = camera.spinRate,
    running = rotation.rotating;
  rotation.grab(event);
  camera.spinRate = 0;
  if (running) onRotationChange(false);
  return {
    camera,
    id: event.pointerId,
    pan: event.shiftKey || event.button === 2,
    // Capture modifiers on press. Shift only becomes a pan after a real drag.
    select:
      event.button !== 2 &&
      (shiftSelect && event.pointerType === 'mouse' ? event.shiftKey : !event.shiftKey),
    start: position,
    prev: position,
    moved: false,
    cancel() {
      if (running && (camera.autoRotate || camera.coasting)) {
        camera.spinRate = previous;
        onRotationChange(true);
      }
    },
  };
}
export function finishGesture(rotation, drag, event, position, cancel) {
  const moved = drag.moved || Math.hypot(position.x - drag.start.x, position.y - drag.start.y) >= 4;
  if (cancel || drag.pan) {
    if (cancel) drag.cancel?.();
    rotation.release();
    return !cancel && !moved && drag.select;
  }
  // A busy frame can coalesce the last pointermove into pointerup.
  // The controller ignores identical coordinates, preserving the time
  // of the last real movement when the mouse was held still.
  if (moved) rotation.drag(event);
  rotation.release(event);
  return !moved && drag.select;
}

export function prefersCanvas(params) {
  if (params.has('software')) return true;
  if (params.has('gpu')) return false;
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const slow =
    info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !!slow;
}

export function size(el, x, y, dpr) {
  const width = Math.round(x * dpr),
    height = Math.round(y * dpr);
  if (el.width !== width || el.height !== height) {
    el.width = width;
    el.height = height;
  }
}
export function line(ctx, a, b, color, width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(...a.slice(0, 2));
  ctx.lineTo(...b.slice(0, 2));
  ctx.stroke();
}
export function text(ctx, s, x, y, col, align = 'left', weight = 500) {
  ctx.font = weight + ' 12px -apple-system,BlinkMacSystemFont,sans-serif';
  ctx.textAlign = align;
  ctx.strokeStyle = '#06090de6';
  ctx.lineWidth = 3;
  ctx.strokeText(s, x, y);
  ctx.fillStyle = col;
  ctx.fillText(s, x, y);
}
// Format grid steps without rounding away sub-parsec or low-speed intervals.
function gridUnits(value, space) {
  const kpc = space === 'xyz' && value >= 1000;
  const n = Number((kpc ? value / 1000 : value).toPrecision(6));
  return n + (space === 'uvw' ? ' km/s' : kpc ? ' kpc' : ' pc');
}

function labelRings(ctx, F, sun, step, count, space, occupied) {
  // Use the projected ellipse, not a fixed Galactic longitude. The labels
  // stay upright as the grid rotates and approach the ends when edge-on.
  const squash = Math.abs(F.near[2]);
  const s = Math.min(0.5, squash);
  const c = Math.sqrt(1 - s * s);
  const anchors = [
    [c, -s],
    [-c, -s],
    [c, s],
    [-c, s],
    [0, -1],
    [0, 1],
  ];
  ctx.save();
  ctx.font = '450 11px -apple-system,BlinkMacSystemFont,sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.strokeStyle = '#06090dcc';
  ctx.lineWidth = 2.5;
  ctx.fillStyle = '#bed7f3c4';
  for (let i = 1; i <= count; i++) {
    const label = gridUnits(i * step, space);
    const half = ctx.measureText(label).width / 2 + 4;
    const radius = i * step * F.px;
    for (const [dx, dy] of anchors) {
      const x = sun[0] + dx * radius;
      const y = sun[1] + dy * radius * squash;
      if (x < half || x + half > F.w || y < 10 || y > F.h - 10) continue;
      if (occupied.some(([a, b, w]) => Math.abs(x - a) < half + w && Math.abs(y - b) < 17)) continue;
      ctx.strokeText(label, x, y);
      ctx.fillText(label, x, y);
      occupied.push([x, y, half]);
      break;
    }
  }
  ctx.restore();
}

export function grid(back, F, camera, space, options, front, labelBoxes) {
  const { project, px, scale } = F;
  const step = stepFor(64 / px);
  $('units').textContent = gridUnits(step, space);
  $('scale').lastElementChild.style.width = step * px + 'px';
  if (!options.grid) return;
  const sun = project([0, 0, 0]),
    d = Math.hypot(...camera.center);
  // Rings stay in the z=0 plane when the pivot moves. At a distant pivot use
  // a locally clipped Cartesian grid, still aligned on integer parsecs.
  if (d < scale * 1.35) {
    const count = Math.max(1, Math.floor((scale * 1.18) / step));
    const r = step * count;
    const occupied = [[sun[0] + 13, sun[1] - 6, 23]];
    back.lineWidth = 1;
    for (let i = 1; i <= count; i++) {
      const radius = i * step * px;
      back.beginPath();
      back.ellipse(sun[0], sun[1], radius, radius * Math.abs(F.near[2]), 0, 0, Math.PI * 2);
      back.strokeStyle = '#89b1df30';
      back.stroke();
    }
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      line(back, sun, project([r * Math.cos(a), r * Math.sin(a), 0]), '#8eaed82b');
    }
    for (const [i, key] of [...space.toUpperCase()].entries()) {
      const axis = [0, 0, 0];
      axis[i] = r;
      const p = project(axis);
      line(back, project(axis.map((x) => -x)), sun, '#a3c3dc3f');
      line(back, sun, p, '#bad5ef8c', 1.15);
      if (Math.hypot(p[0] - sun[0], p[1] - sun[1]) > 32) {
        text(back, '+' + key, p[0] + 3, p[1] - 5, '#d3e6fc', 'center');
        occupied.push([p[0] + 3, p[1] - 9, 12]);
      }
    }
    // Keep the scale legible over dense models but below stars and group names.
    // A cached pre-ring viewer passes a units formatter in place of the
    // foreground context. It can still draw the labels on the grid layer.
    const layer = typeof front === 'function' ? back : front;
    labelRings(layer, F, sun, step, count, space, occupied);
    // Other layers place their labels in the same screen coordinates.
    if (labelBoxes) {
      for (const [x, y, half] of occupied) labelBoxes.push([x - half, y - 9, x + half, y + 9]);
    }
  } else if (Math.abs(camera.center[2]) < 3 * scale) {
    const [x, y] = camera.center;
    const ax = Math.round(x / step) * step,
      ay = Math.round(y / step) * step,
      R = step * 12;
    for (let i = -12; i <= 12; i++) {
      line(back, project([ax + i * step, ay - R, 0]), project([ax + i * step, ay + R, 0]), '#8eaed825');
      line(back, project([ax - R, ay + i * step, 0]), project([ax + R, ay + i * step, 0]), '#8eaed825');
    }
  }
}
export function compass(F, space, ratio) {
  const el = $('compass'),
    ctx = el.getContext('2d');
  size(el, 108, 108, ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, 108, 108);
  const tones = ['#ff999e', '#74e3bb', '#91bbff'];
  for (let i = 0; i < 3; i++) {
    const x = F.right[i] * 32,
      y = F.down[i] * 32;
    if (Math.hypot(x, y) < 5) continue;
    line(ctx, [54 - x * 0.62, 54 - y * 0.62], [54, 54], tones[i] + '58');
    line(ctx, [54, 54], [54 + x, 54 + y], tones[i], 1.6);
    text(ctx, space.toUpperCase()[i], 54 + x * 1.29, 58 + y * 1.29, tones[i], 'center', 650);
  }
  ctx.fillStyle = '#e3eafa';
  ctx.beginPath();
  ctx.arc(54, 54, 3, 0, Math.PI * 2);
  ctx.fill();
}
// The solid past and dashed future meet at the current model center.
export function orbitLine(ctx, F, color, points, future) {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    const [x, y] = F.project(points[i]);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  if (future) ctx.setLineDash([6, 5]);
  ctx.strokeStyle = '#030712a0';
  ctx.lineWidth = 3.6;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.65;
  ctx.stroke();
  ctx.restore();
}

export function sun(front, F) {
  const { w, h } = F;
  const [x, y, z] = F.project([0, 0, 0]);
  if (x < 0 || x > w || y < 0 || y > h || Math.abs(z) > F.scale * 3) return;
  const light = front.createRadialGradient(x, y, 0, x, y, 17);
  light.addColorStop(0, '#fff8d6');
  light.addColorStop(0.22, '#ffd9938c');
  light.addColorStop(1, '#ffbf6700');
  front.fillStyle = light;
  front.fillRect(x - 17, y - 17, 34, 34);
  front.fillStyle = '#fff7c8';
  front.beginPath();
  front.arc(x, y, 3.4, 0, Math.PI * 2);
  front.fill();
  text(front, 'Sun', x + 8, y - 7, '#ffe9ac');
}

function strokeContour(ctx, level, g, opacity, focus, path) {
  ctx.lineWidth = focus ? (level ? 1.4 : 2) : level ? 1.1 : 1.55;
  ctx.globalAlpha = Math.min(1, (level ? 0.56 : 0.94) * opacity) * (g.stellar ?? 1);
  ctx.strokeStyle = g.hex;
  if (path) ctx.stroke(path);
  else ctx.stroke();
}

// For a single Gaussian the projected silhouette of each 3D probability
// ellipsoid is analytic, even when its axes change during playback.
function ellipseContours(ctx, F, g, opacity, focus) {
  const { x, y, sx, sy, xy } = projectKernel(g.kernels[0], F, 0);
  const delta = sx * sx - sy * sy,
    width = Math.hypot(delta, 2 * xy),
    sum = sx * sx + sy * sy;
  const angle = Math.atan2(2 * xy, delta) / 2;
  const major = Math.sqrt((sum + width) / 2),
    minor = Math.sqrt(Math.max(0, (sum - width) / 2));
  ctx.save();
  for (const [level, q] of [3.5058823557681795, 7.814727903251179].entries()) {
    ctx.beginPath();
    ctx.ellipse(x, y, major * Math.sqrt(q), minor * Math.sqrt(q), angle, 0, 2 * Math.PI);
    strokeContour(ctx, level, g, opacity, focus);
  }
  ctx.restore();
}

// Cache the last screen paths while the camera and epoch are unchanged.
// A worker refines the probability thresholds when paused. A late result
// cannot replace the contours for a newer epoch or another coordinate space.
export function contourLayer(schedule) {
  const cache = new Map();
  const worker = new Worker('/scene-assets/contours.js', { type: 'module' });
  let pending = null;
  worker.onmessage = ({ data: { levels, error } }) => {
    const entry = pending;
    pending = null;
    if (error) console.warn('Contour refinement unavailable', error);
    if (levels) {
      entry.levels = levels;
      entry.pose = null;
    }
    entry.refined = true;
    schedule();
  };
  return (ctx, F, camera, groups, options, epoch, live, selected, previews) => {
    if (!options.rims || options.components || !groups.length) return;
    const fast = live || ((camera.autoRotate || camera.coasting) && camera.spinRate !== 0);
    const pose = [F.w, F.h, F.px, camera.yaw, camera.tilt, ...camera.center, fast].join('/');
    for (const g of groups) {
      const focus = !!g.staged || g === selected;
      const opacity = options.opacity * (focus ? 1 : 0.4 * (previews?.get(g)?.value ?? 0));
      if (!opacity || (!focus && g.radius * F.px < 5)) continue;
      if (g.kernels.length === 1) {
        ellipseContours(ctx, F, g, opacity, focus);
        continue;
      }
      let entry = cache.get(g);
      try {
        if (!entry || entry.epoch !== epoch) {
          const fitted = epoch === 0 && g.levels;
          const levels = fitted || probabilityLevels(g, true);
          entry = { epoch, levels, refined: !!fitted };
        }
        cache.delete(g);
        cache.set(g, entry);
        if (!live && !pending && !entry.refined) {
          pending = entry;
          worker.postMessage({ center: g.center, kernels: g.kernels });
        }
        if (entry.pose !== pose) {
          const parts = projectMixture(g.kernels, F);
          entry.paths = entry.levels.map((level) => {
            const points = silhouette(parts, F, level, fast);
            const path = new Path2D();
            for (let i = 0; i < points.length; i += 2) {
              path.moveTo(points[i][0], points[i][1]);
              path.lineTo(points[i + 1][0], points[i + 1][1]);
            }
            return path;
          });
          entry.pose = pose;
        }
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        // A nearly singular covariance at an extreme epoch must not
        // interrupt the time controls or the rest of the stage.
        console.warn('Cannot trace contour for', g.id, err.message);
        continue;
      }
      ctx.save();
      ctx.lineCap = 'round';
      for (const [level, path] of entry.paths.entries())
        strokeContour(ctx, level, g, opacity, focus, path);
      ctx.restore();
    }
    while (cache.size > Math.max(12, groups.length)) cache.delete(cache.keys().next().value);
  };
}

export function normalize(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f\s_\-]/g, '')
    .toLowerCase()
    .replace(/β/g, 'beta')
    .replace(/η/g, 'eta')
    .replace(/ε/g, 'epsilon')
    .replace(/χ/g, 'chi');
}
