// Contours of the complete marginal mixture on the same 56³ lattice as the
// original report. A worker builds the wireframe once per opened plot.
const n = 56;
const axes = [0, 1, 2];

function grid(parts) {
  const lower = axes.map(i => Math.min(...parts.map(p => p.mean[i] - 5 * p.sigma[i])));
  const upper = axes.map(i => Math.max(...parts.map(p => p.mean[i] + 5 * p.sigma[i])));
  const step = axes.map(i => (upper[i] - lower[i]) / (n - 1));
  const density = new Float32Array(n ** 3);
  for (const {mean, factor, normalization} of parts) {
    const [a,b,c,d,e,f] = factor;
    let index = 0;
    for (let k = 0; k < n; k++) {
      const dz = lower[2] + k * step[2] - mean[2];
      for (let j = 0; j < n; j++) {
        const dy = lower[1] + j * step[1] - mean[1];
        for (let i = 0; i < n; i++) {
          const x = (lower[0] + i * step[0] - mean[0]) / a;
          const y = (dy - b*x) / c;
          const z = (dz - d*x - e*y) / f;
          density[index++] += normalization * Math.exp(-.5 * (x*x + y*y + z*z));
        }
      }
    }
  }
  return {density, lower, step};
}

export function thresholds(density) {
  // All cells have the same volume, which divides out of each mass fraction.
  const sorted = density.slice().sort();
  const mass = sorted.reduce((sum, value) => sum + value, 0);
  let sum = 0, i = sorted.length;
  return [.68, .95, .99].map(fraction => {
    while (i > 0 && sum < mass * fraction) sum += sorted[--i];
    return sorted[i];
  });
}

// Marching squares on parallel planes in each direction. Interpolate crossings
// on cell edges and disambiguate a saddle using the density at its center.
function wireframe({density, lower, step}, level) {
  const lines = [], stride = [1, n, n*n], point = [0,0,0];
  for (const z of axes) {
    const x = (z+1)%3, y = (z+2)%3;
    const sx = stride[x], sy = stride[y];
    for (let k = 1; k < n-1; k += 3) {
      point[z] = lower[z] + k*step[z];
      for (let j = 0; j < n-1; j++) {
        for (let i = 0; i < n-1; i++) {
          const index = k*stride[z] + j*sy + i*sx;
          const a = density[index], b = density[index+sx];
          const c = density[index+sx+sy], d = density[index+sy];
          if (Math.max(a,b,c,d) < level || Math.min(a,b,c,d) >= level) continue;
          const edges = [];
          if ((a >= level) !== (b >= level)) edges.push([(level-a)/(b-a), 0]);
          if ((b >= level) !== (c >= level)) edges.push([1, (level-b)/(c-b)]);
          if ((c >= level) !== (d >= level)) edges.push([(level-d)/(c-d), 1]);
          if ((d >= level) !== (a >= level)) edges.push([0, (level-a)/(d-a)]);
          if (edges.length === 4 && ((a+b+c+d)/4 >= level) !== (a >= level)) edges.push(edges.shift());
          for (const [dx,dy] of edges) {
            point[x] = lower[x] + (i+dx)*step[x];
            point[y] = lower[y] + (j+dy)*step[y];
            lines.push(...point);
          }
        }
      }
    }
  }
  return new Float32Array(lines);
}

export function contours(parts) {
  const field = grid(parts);
  return thresholds(field.density).map(level => wireframe(field, level));
}
