import { distance } from './geometry.mjs';

function fit(samples) {
  const count = samples.length;
  const avg = key => samples.reduce((sum, p) => sum + p[key], 0) / count;
  const x = avg('x'), y = avg('y'), z = avg('z');
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const p of samples) {
    const dx = p.x - x, dy = p.y - y, dz = p.z - z;
    xx += dx * dx; xy += dx * dy; yy += dy * dy; xz += dx * dz; yz += dy * dz;
  }
  const det = xx * yy - xy * xy;
  if (det < 1e-6) return null;
  const a = (xz * yy - yz * xy) / det;
  const b = (yz * xx - xz * xy) / det;
  return (px, py) => z + a * (px - x) + b * (py - y);
}

function fitSurface(view, origin, tangent, side, inward, inset) {
  const { width, height, depth, intrinsics } = view;
  const [fx, , cx, , fy, cy] = intrinsics;
  const samples = new Map();
  for (let t = inset; t <= inset + 6; t++) {
    for (let n = 2; n <= 6; n++) {
      const x = Math.floor(origin.x + inward * tangent.x * t - side * tangent.y * n);
      const y = Math.floor(origin.y + inward * tangent.y * t + side * tangent.x * n);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const z = depth[y * width + x];
      if (z > 0 && Number.isFinite(z)) samples.set(y * width + x, { x: x + .5 - origin.x, y: y + .5 - origin.y, z: 1 / z });
    }
  }
  const values = [...samples.values()];
  if (values.length < 14) return null;
  const first = fit(values);
  if (!first) return null;
  const residual = (model, p) => Math.abs(model(p.x, p.y) / p.z - 1);
  const kept = values.filter(p => residual(first, p) < .07);
  if (kept.length < .76 * values.length) return null;
  const model = fit(kept);
  if (!model) return null;
  const inverse = model(0, 0);
  const sorted = kept.map(p => p.z).sort((a, b) => a - b);
  const central = sorted[Math.floor(sorted.length / 2)];
  const errors = values.map(p => residual(model, p)).sort((a, b) => a - b);
  const error = errors[Math.floor(errors.length * .85)];
  if (!(inverse > central * .67 && inverse < central * 1.5) || error > .075) return null;
  return { depth: 1 / inverse, error, inset, xyz(dx, dy) {
    const z = 1 / model(dx, dy);
    return [(origin.x + dx - cx) / fx * z, (origin.y + dy - cy) / fy * z, z];
  } };
}

export function edgeReferenceQuality(view, points, side) {
  if (points.length !== 2 || ![1, -1].includes(side)) return { issue: 'surface' };
  const [a, b] = points.map(p => ({ x: p.x * view.width, y: p.y * view.height }));
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(span > 4)) return { issue: 'degenerate' };
  const tangent = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
  function surface(origin, inward) {
    // At a corner the first strip can still cross the blurred silhouette in
    // the depth map. Try farther along the same edge while keeping that side.
    for (const inset of [1, 4, 7]) {
      if (inset > 1 && inset + 6 > span * .28) break;
      const patch = fitSurface(view, origin, tangent, side, inward, inset);
      if (patch) return patch;
    }
    return null;
  }
  const ends = [surface(a, 1), surface(b, -1)];
  const pointIndex = ends.findIndex(end => !end);
  if (pointIndex >= 0) return { issue: 'surface', pointIndex };
  const [first, last] = ends;
  const length = distance(first.xyz(0, 0), last.xyz(0, 0));
  const offsets = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(y => [x, y]));
  const lengths = offsets.flatMap(a => offsets.map(b => distance(first.xyz(...a), last.xyz(...b))));
  const min = Math.min(...lengths), max = Math.max(...lengths);
  const spread = min > 0 ? max / min - 1 : Infinity;
  if (!(length > 0) || !Number.isFinite(length) || !Number.isFinite(spread) || spread > .30) return { issue: 'unstable', spread };
  return { length, spread, uncertain: spread > .20 || ends.some(end => end.error > .035 || end.inset > 1),
    meanDepth: (first.depth + last.depth) / 2 };
}

export function preferredSurfaceSide(view, points) {
  if (!view) return 1;
  const left = edgeReferenceQuality(view, points, 1), right = edgeReferenceQuality(view, points, -1);
  if (right.length && (!left.length || right.meanDepth < left.meanDepth * .96)) return -1;
  return 1;
}
