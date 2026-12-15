// Use the public XYZ or UVW marginal. The full 6-D determinant is not the
// normalizing constant of either of these 3-D densities.
export const number = value => typeof value === "number" || (typeof value === "string" && value.trim())
  ? Number(value) : NaN;
const suffix = axes => axes === "xyz" ? "pc" : "kms";

export function members(axes, rows) {
  return rows.map(row => {
    const pos = [...axes].map(key => number(row[key + "_" + suffix(axes)]));
    const likely = number(row.latest_bsigma_prob ?? row.banyan_prob) >= 90;
    return {pos, likely, row, raw: row.velocity_source === "raw",
      id: row.moca_oid, name: row.designation, color: likely ? "#ffbd65" : "#6cceff"};
  }).filter(star => star.pos.every(Number.isFinite));
}

function component(axes, row, diagonal) {
  const keys = [...axes];
  const weight = diagonal ? 1 : number(row.coeff_amplitude);
  const mean = keys.map(k => number(row[diagonal ? "avg_" + k + "_" + suffix(axes) : k + "_cen"]));
  const covariance = keys.map((a, i) => keys.map((b, j) => {
    if (!diagonal) return number(row[(i <= j ? a + b : b + a) + "_covar"]);
    const sd = number(row[a + "_stddev"]);
    return i !== j ? 0 : sd > 0 ? sd * sd : NaN;
  }));
  if (!(weight > 0) || ![weight, ...mean, ...covariance.flat()].every(Number.isFinite)) return null;

  // Factor C = LLᵀ once, rejecting singular or indefinite covariances.
  // The worker evaluates |L⁻¹(x − μ)|² without inverting a covariance.
  const a = Math.sqrt(covariance[0][0]);
  const b = covariance[1][0] / a, c = Math.sqrt(covariance[1][1] - b*b);
  const d = covariance[2][0] / a, e = (covariance[2][1] - d*b) / c;
  const f = Math.sqrt(covariance[2][2] - d*d - e*e);
  if (![a, c, f].every(v => v > 0 && Number.isFinite(v))) return null;
  const sigma = covariance.map((r, i) => Math.sqrt(r[i]));
  return {weight, mean, sigma, covariance, factor: [a,b,c,d,e,f], normalization: weight / (a*c*f)};
}

export function modelFor(axes, {components = [], averages = []}) {
  const parts = components.map(row => component(axes, row, false));
  // Never silently renormalize a model after dropping one of its components.
  if (parts.length && parts.every(Boolean)) return {parts, diagonal: false};
  const fallback = averages[0] && component(axes, averages[0], true);
  return {parts: fallback ? [fallback] : [], diagonal: true};
}

export function frame(stars, parts) {
  const origin = [0, 0, 0];
  const mass = parts.reduce((sum, p) => sum + p.weight, 0);
  const center = origin.map((_, i) => {
    if (mass) return parts.reduce((sum, p) => sum + p.weight * p.mean[i], 0) / mass;
    const values = stars.map(s => s.pos[i]).sort((a, b) => a - b);
    if (!values.length) return 0;
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  });
  const distance = (p, q) => Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]);
  const extent = (point, nSigma) => parts.reduce((max, p) =>
    Math.max(max, distance(point, p.mean) + nSigma * Math.max(...p.sigma)), 0);
  const radius = point => {
    const distances = stars.map(s => distance(point, s.pos)).sort((a, b) => a - b);
    return 1.1 * (distances[Math.floor(distances.length * .85)] || 0);
  };
  // Avoid letting a handful of distant candidates hide the cluster at opening.
  const spread = mass ? 3 * Math.sqrt(parts.reduce((sum, p) => sum +
    p.weight * (Math.max(...p.sigma) ** 2 + distance(p.mean, center) ** 2), 0) / mass) : radius(center);
  return {center, close: Math.max(.1, spread), wide: Math.max(1, radius(origin), extent(origin, 2)),
    fitExtent: parts.reduce((max, p) => Math.max(max, Math.hypot(...p.mean) + 5 * Math.hypot(...p.sigma)), 0)};
}
