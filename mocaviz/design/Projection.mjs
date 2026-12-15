import {thresholds} from "./Contours.mjs";
import {number} from "./model.mjs";

export function sequencePoints(deltas) {
  const result = [];
  let x=0, y=0;
  for (let i=0; i<deltas.length; i+=2) {
    x += deltas[i];
    y += deltas[i+1];
    result.push([x/1e5, y/1e5]);
  }
  return result;
}

export function cmdPoint(row) {
  const pos = [number(row.bp_rp), number(row.abs_g)];
  if (pos.every(Number.isFinite)) return {pos, row, id: row.moca_oid,
    name: row.designation || row.object_designation || row.gaia_designation};
}

// Marginalize by selecting the covariance submatrix, not by taking a
// central slice through a 3-D density. The contour levels are enclosed mass.
function gaussian(p, x, y) {
  const a = p.sigma[x], b = p.covariance[x][y] / a;
  const c = Math.sqrt(p.covariance[y][y] - b*b);
  return {x: p.mean[x], y: p.mean[y], a, b, c, norm: p.weight / (a*c)};
}

export function bands(parts, x, y) {
  if (!parts.length) return [];
  const mixture = parts.map(p => gaussian(p, x, y));
  if (parts.length === 1) {
    const g = mixture[0];
    return [.68, .95, .99].map(mass => {
      const r = Math.sqrt(-2 * Math.log(1 - mass));
      return [Array.from({length: 128}, (_, i) => {
        const u = r * Math.cos(i * Math.PI / 64), v = r * Math.sin(i * Math.PI / 64);
        return [g.x + g.a*u, g.y + g.b*u + g.c*v];
      })];
    });
  }
  // Reuse the 3-D integration convention on a smaller two-dimensional grid.
  const n = 160;
  const bounds = i => {
    const lo = Math.min(...parts.map(p => p.mean[i] - 5 * p.sigma[i]));
    const hi = Math.max(...parts.map(p => p.mean[i] + 5 * p.sigma[i]));
    return [lo, (hi - lo)/(n-1)];
  };
  const [x0, dx] = bounds(x), [y0, dy] = bounds(y);
  const grid = new Float64Array(n*n);
  for (const g of mixture) {
    for (let i = 0; i < n; i++) {
      const u = (x0 + i*dx - g.x) / g.a;
      for (let j = 0; j < n; j++) {
        const v = (y0 + j*dy - g.y - g.b*u)/g.c;
        grid[j*n+i] += g.norm * Math.exp(-.5 * (u*u + v*v));
      }
    }
  }

  // Adjacent cells share integer edge IDs. Stitch each boundary once,
  // including disconnected peaks and interior holes in the same path.
  function rings(level) {
    const vertices = new Map(), links = new Map();
    function edge(id, a, b, i, j, di, dj) {
      if ((a >= level) === (b >= level)) return null;
      const t = (level - a)/(b - a);
      vertices.set(id, [x0+(i+di*t)*dx, y0+(j+dj*t)*dy]);
      return id;
    }
    for (let j=0; j<n-1; j++) {
      for (let i=0; i<n-1; i++) {
        const k = j*n+i, q = 2*k;
        const a = grid[k], b = grid[k+1], c = grid[k+n+1], d = grid[k+n];
        if (Math.max(a,b,c,d) < level || Math.min(a,b,c,d) >= level) continue;
        const cut = [edge(q,a,b,i,j,1,0), edge(q+3,b,c,i+1,j,0,1),
          edge(q+2*n,d,c,i,j+1,1,0), edge(q+1,a,d,i,j,0,1)].filter(v => v !== null);
        if (cut.length === 4 && ((a+b+c+d)/4 >= level) !== (a >= level)) cut.push(cut.shift());
        for (let h=0; h<cut.length; h++) {
          const key = cut[h];
          if (!links.has(key)) links.set(key, []);
          links.get(key).push(cut[h ^ 1]);
        }
      }
    }
    const result = [];
    for (const first of links.keys()) {
      const ring = [];
      let key = first;
      while (links.has(key)) {
        ring.push(vertices.get(key));
        const next = links.get(key).find(k => links.has(k));
        links.delete(key);
        key = next;
      }
      if (ring.length > 2) result.push(ring);
    }
    return result;
  }
  return thresholds(grid).map(rings);
}

export function plotScale(width, height, view, cmd) {
  const left = width < 420 ? 49 : 64, top = 16;
  const w = width - left - 17, h = height - top - 51;
  const sx = (cmd ? w : Math.min(w,h)) / view.spanX;
  const sy = cmd ? h/view.spanY : -sx;
  const midX = left + w/2, midY = top + h/2;
  return {left, top, w, h, sx, sy,
    px: x => midX + (x - view.x)*sx, py: y => midY + (y - view.y)*sy,
    x: px => view.x + (px - midX)/sx, y: py => view.y + (py - midY)/sy};
}

export function ticks(lo, hi, pixels) {
  const step = (hi-lo) / Math.max(2, Math.floor(pixels/66));
  const magnitude = 10**Math.floor(Math.log10(step));
  const delta = [1,2,2.5,5,10].find(k => k*magnitude >= step) * magnitude;
  const result = [];
  for (let k = Math.ceil(lo/delta); k <= Math.floor(hi/delta); k++) result.push(k*delta || 0);
  return result;
}

export function insidePolygon(x, y, path) {
  let inside = false;
  for (let i=0, j=path.length-1; i<path.length; j=i++) {
    const [x1,y1] = path[i], [x2,y2] = path[j];
    if ((y1 > y) !== (y2 > y) && x < (x2-x1)*(y-y1)/(y2-y1)+x1) inside = !inside;
  }
  return inside;
}
