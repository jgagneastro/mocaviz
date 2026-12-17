// Reid et al. (2019), Eq. 1 and Table 2, https://doi.org/10.3847/1538-4357/ab4a11
// beta is measured from the Galactic centre–Sun ray toward Galactic rotation.
// Name, colour, measured beta range, kink beta, kink R (kpc), pitch on
// either side (degrees). These are static midplane loci, not gas orbits.
export const fits = [
  ['Local', '#79f6ee', -8, 34, 9, 8.26, 11.4, 11.4],
  ['Sagittarius–Carina', '#ffcf83', 2, 97, 24, 6.04, 17.1, 1],
  ['Perseus', '#98baff', -23, 115, 40, 8.87, 10.3, 8.7],
  ['Scutum–Centaurus', '#ffa9cb', 0, 104, 23, 4.91, 14.1, 12.1],
  ['Norma', '#d1eda0', 5, 54, 18, 4.46, -1, 19.5],
  ['Outer', '#ccaeff', -16, 71, 18, 12.24, 3, 9.4],
  ['3 kpc (near)', '#ff9778', 15, 18, 15, 3.52, -4.2, -4.2],
];
const rad = Math.PI / 180,
  sun = 8150,
  limit = 5000;
export function armPoint(fit, beta) {
  const [, , , , kink, radius, low, high] = fit;
  const pitch = beta <= kink ? low : high;
  const r = 1000 * radius * Math.exp(-(beta - kink) * rad * Math.tan(pitch * rad));
  return [sun - r * Math.cos(beta * rad), r * Math.sin(beta * rad), 0];
}

// The 5 kpc sphere subtends less than 38° on either side of beta=0.
// Locate each intersection with the sphere to avoid ragged endpoints.
function boundary(fit, side) {
  let inside = 0,
    outside = side * 40;
  for (let i = 0; i < 35; i++) {
    const mid = (inside + outside) / 2;
    if (Math.hypot(...armPoint(fit, mid)) <= limit) inside = mid;
    else outside = mid;
  }
  return inside;
}
export const paths = fits.map((fit) => {
  const [name, color, lo, hi, kink] = fit;
  const left = boundary(fit, -1),
    right = boundary(fit, 1);
  const cuts = [left, ...[lo, kink, hi].filter((x) => x > left && x < right), right];
  const pieces = [];
  for (const [i, end] of cuts.entries()) {
    if (!i) continue;
    const start = cuts[i - 1];
    if (start === end) continue;
    const n = Math.ceil((end - start) * 8);
    pieces.push({
      measured: start >= lo && end <= hi,
      points: Array.from({ length: n + 1 }, (_, j) => armPoint(fit, start + ((end - start) * j) / n)),
    });
  }
  return { name, color, pieces };
});

// Use the host projection, including the dust viewer's optional radial
// compression. Reject points behind its eye before connecting any samples.
export function drawArms(ctx, F, occupied = []) {
  const { w, h, project } = F;
  const [x, y] = project([0, 0, 0]);
  const boxes = [...occupied, [x - 14, y - 22, x + 58, y + 20]];
  ctx.save();
  ctx.font = '600 12px system-ui,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const names = [];
  for (const { name, color, pieces } of paths) {
    const half = ctx.measureText(name).width / 2 + 7;
    let best = null,
      score = Infinity;
    for (const { measured, points } of pieces) {
      ctx.beginPath();
      let connected = false;
      for (const point of points) {
        const [u, v, z] = project(point);
        if (F.eye && z < 1) {
          connected = false;
          continue;
        }
        if (connected) ctx.lineTo(u, v);
        else ctx.moveTo(u, v);
        connected = true;
        if (u < half + 6 || u > w - half - 6 || v < 32 || v > h - 16) continue;
        const top = v - 12;
        // Prefer anchors on the constrained segment and keep names away
        // from the central axes, neighbouring labels and the host controls.
        const rank =
          Math.hypot(u - w * 0.5, top - h * 0.5) +
          (measured ? 0 : w) +
          Math.max(0, w * 0.21 - Math.abs(u - w * 0.5));
        if (rank >= score) continue;
        const box = [u - half, top - 10, u + half, top + 10];
        if (boxes.some(([l, t, r, b]) => box[0] < r && box[2] > l && box[1] < b && box[3] > t))
          continue;
        score = rank;
        best = { u, v: top, box };
      }
      ctx.setLineDash(measured ? [] : [5, 6]);
      ctx.globalAlpha = document.documentElement.classList.contains("embedded") ? (measured ? 0.32 : 0.19) : (measured ? 0.86 : 0.59);
      ctx.strokeStyle = '#070d1cba';
      ctx.lineWidth = 3.6;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.65;
      ctx.stroke();
    }
    if (best) {
      boxes.push(best.box);
      occupied.push(best.box);
      names.push({ ...best, name, color });
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  for (const { u, v, name, color } of names) {
    ctx.lineWidth = 3.7;
    ctx.strokeStyle = '#040c1cec';
    ctx.strokeText(name, u, v);
    ctx.fillStyle = color;
    ctx.fillText(name, u, v);
  }
  ctx.restore();
}
