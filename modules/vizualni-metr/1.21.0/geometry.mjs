import { validIntrinsics } from './camera-model.mjs';

const add = (a, b) => a.map((v, i) => v + b[i]);
const subtract = (a, b) => a.map((v, i) => v - b[i]);
const multiply = (a, s) => a.map(v => v * s);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const norm = vector => Math.hypot(...vector);
const unit = vector => multiply(vector, 1 / norm(vector));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export const distance = (a, b = [0, 0, 0]) => norm(subtract(a, b));

export function contain(width, height, imageWidth, imageHeight) {
  const ratio = Math.min(width / imageWidth, height / imageHeight);
  return { x: (width - imageWidth * ratio) / 2, y: (height - imageHeight * ratio) / 2,
    width: imageWidth * ratio, height: imageHeight * ratio };
}

export function ray(point, k, width, height) {
  return [(point.x * width - k[2]) / k[0], (point.y * height - k[5]) / k[4], 1];
}

export function depthPoint(view, point) {
  const { width, height, depth, intrinsics } = view;
  const x = clamp(Math.floor(point.x * width), 0, width - 1);
  const y = clamp(Math.floor(point.y * height), 0, height - 1);
  const z = depth[y * width + x];
  if (!(Number.isFinite(z) && z > 0) || !validIntrinsics(intrinsics, width, height)) return null;
  const neighbors = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const value = depth[clamp(y + dy, 0, height - 1) * width + clamp(x + dx, 0, width - 1)];
      if (value > 0 && Number.isFinite(value)) neighbors.push(value);
    }
  }
  const wider = [];
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const value = depth[clamp(y + dy, 0, height - 1) * width + clamp(x + dx, 0, width - 1)];
      if (value > 0 && Number.isFinite(value)) wider.push(value);
    }
  }
  wider.sort((a, b) => a - b);
  const low = wider[Math.round((wider.length - 1) * .1)];
  const high = wider[Math.round((wider.length - 1) * .9)];
  const edge = (Math.max(...neighbors) - Math.min(...neighbors)) / z > .18;
  return { xyz: multiply(ray(point, intrinsics, width, height), z),
    edge, scaleRisk: edge || wider.length < 40 || (high - low) / z > .055 };
}

export function toWorldDirection(view, v) {
  const m = view.extrinsics;
  return [0, 1, 2].map(i => m[i] * v[0] + m[i + 4] * v[1] + m[i + 8] * v[2]);
}

export function cameraCenter(view) {
  return multiply(toWorldDirection(view, [view.extrinsics[3], view.extrinsics[7], view.extrinsics[11]]), -1);
}

export function toCamera(view, world) {
  const m = view.extrinsics;
  return [0, 4, 8].map(i => m[i] * world[0] + m[i + 1] * world[1] + m[i + 2] * world[2] + m[i + 3]);
}

export function project(view, camera) {
  const k = view.intrinsics;
  return { x: (camera[0] * k[0] / camera[2] + k[2]) / view.width,
    y: (camera[1] * k[4] / camera[2] + k[5]) / view.height };
}

export function triangulate(first, point, second, match) {
  if (![first, second].every(view => validIntrinsics(view.intrinsics, view.width, view.height))) return null;
  const a = cameraCenter(first), b = cameraCenter(second);
  const u = unit(toWorldDirection(first, ray(point, first.intrinsics, first.width, first.height)));
  const v = unit(toWorldDirection(second, ray(match, second.intrinsics, second.width, second.height)));
  const w = subtract(a, b), cosine = dot(u, v), denominator = 1 - cosine ** 2;
  if (denominator < .0003 || cosine <= 0) return null;
  const d = dot(u, w), e = dot(v, w);
  const t = (cosine * e - d) / denominator;
  const s = (e - cosine * d) / denominator;
  if (!(t > 0 && s > 0)) return null;
  const left = add(a, multiply(u, t)), right = add(b, multiply(v, s));
  const world = multiply(add(left, right), .5);
  for (const [view, expected] of [[first, point], [second, match]]) {
    const camera = toCamera(view, world);
    if (!(camera[2] > 0)) return null;
    const projected = project(view, camera);
    if (Math.hypot((projected.x - expected.x) * view.width, (projected.y - expected.y) * view.height) > 2.2) return null;
  }
  return toCamera(first, world);
}

const patchRadius = 4;
function patch(image, x, y) {
  const { width, height, gray } = image;
  if (x < patchRadius || y < patchRadius || x >= width - patchRadius || y >= height - patchRadius) return null;
  const pixels = [];
  for (let dy = -patchRadius; dy <= patchRadius; dy += 2) {
    for (let dx = -patchRadius; dx <= patchRadius; dx += 2) {
      pixels.push(gray[(y + dy) * width + x + dx]);
    }
  }
  const mean = pixels.reduce((sum, v) => sum + v, 0) / pixels.length;
  const centered = pixels.map(v => v - mean);
  const energy = norm(centered);
  return energy >= 32 ? multiply(centered, 1 / energy) : null;
}

function track(source, target, point, prediction, radius) {
  const pattern = patch(source, Math.floor(point.x * source.width), Math.floor(point.y * source.height));
  if (!pattern) return null;
  const x = Math.floor(prediction.x * target.width);
  const y = Math.floor(prediction.y * target.height);
  const candidates = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const test = patch(target, x + dx, y + dy);
      if (!test) continue;
      const score = dot(pattern, test);
      if (score >= .77) candidates.push({ x: x + dx, y: y + dy, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score < .84) return null;
  if (candidates.some(other => other.score > best.score - .045 && Math.hypot(best.x - other.x, best.y - other.y) > 3)) return null;
  return { x: (best.x + .5) / target.width, y: (best.y + .5) / target.height };
}

export function suggestCorrespondence(first, second, point) {
  const initial = depthPoint(first, point);
  if (!initial) return null;
  const world = add(cameraCenter(first), toWorldDirection(first, initial.xyz));
  const camera = toCamera(second, world);
  if (!(camera[2] > 0)) return null;
  const prediction = project(second, camera);
  if (!Number.isFinite(prediction.x) || !Number.isFinite(prediction.y)) return null;
  const match = track(first, second, point, prediction, 12);
  if (!match) return null;
  const back = track(second, first, match, point, 5);
  return back && Math.hypot((back.x - point.x) * first.width, (back.y - point.y) * first.height) <= 2.5 ? match : null;
}

export function seriesPoint(views, point) {
  const [first, ...others] = views;
  const initial = depthPoint(first, point);
  if (!initial) return null;
  const estimates = [];
  for (const second of others) {
    const match = suggestCorrespondence(first, second, point);
    if (!match) continue;
    const xyz = triangulate(first, point, second, match);
    if (!xyz || xyz[2] / initial.xyz[2] < .45 || xyz[2] / initial.xyz[2] > 2.2) continue;
    estimates.push(xyz);
  }
  if (estimates.length !== others.length || estimates.length < 2) return null;
  if (distance(estimates[0], estimates[1]) > .22 * norm(estimates[0])) return null;
  return { xyz: multiply(add(estimates[0], estimates[1]), .5), edge: initial.edge, scaleRisk: initial.scaleRisk };
}

// A one-cell change in selection is plausible even when screen coordinates are exact.
export function scaleSensitivity(view, points) {
  const { width, height, intrinsics, depth } = view;
  if (!validIntrinsics(intrinsics, width, height)) return null;
  function candidates(point) {
    const samples = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const p = { x: point.x + dx / width, y: point.y + dy / height };
        if (p.x < 0 || p.x >= 1 || p.y < 0 || p.y >= 1) continue;
        const z = depth[Math.floor(p.y * height) * width + Math.floor(p.x * width)];
        if (z > 0 && Number.isFinite(z)) samples.push(multiply(ray(p, intrinsics, width, height), z));
      }
    }
    return samples;
  }
  const [first, second] = points.map(candidates);
  if (first.length < 5 || second.length < 5) return null;
  const lengths = first.flatMap(a => second.map(b => distance(a, b)));
  const shortest = Math.min(...lengths);
  const longest = Math.max(...lengths);
  if (!Number.isFinite(shortest) || !Number.isFinite(longest)) return null;
  return shortest > 0 ? longest / shortest - 1 : Infinity;
}

export function referenceQuality(sample, points, view) {
  const anchors = points.map(sample);
  const pointIndex = anchors.findIndex(item => !item || item.scaleRisk);
  if (pointIndex >= 0) return { issue: anchors[pointIndex] ? 'edge' : 'missing', pointIndex };
  const length = distance(anchors[0].xyz, anchors[1].xyz);
  if (!(length > 0)) return { issue: 'degenerate' };
  const spread = view ? scaleSensitivity(view, points) : null;
  if (view && spread === null) return { issue: 'sensitivity-missing' };
  return spread > .20 ? { issue: 'unstable', spread } : { length, spread };
}

export function meterEstimate(sample, points, reference, view) {
  if (!points.length) return null;
  const selected = points.map(sample);
  if (selected.some(item => !item)) return null;
  const result = distance(selected[0].xyz, selected[1]?.xyz);
  const quality = reference ? referenceQuality(sample, reference.points, view) : {};
  const meters = quality.length ? result * (reference.meters / quality.length) : null;
  return { relative: result, meters: Number.isFinite(meters) ? meters : null,
    edge: selected.some(item => item.edge), scaleIssue: quality.issue ?? null, scaleSpread: quality.spread ?? null };
}

export function repeatsReference(points, reference, width, height) {
  if (points.length !== 2 || !reference) return false;
  const tolerance = Math.max(width, height) * .015;
  const near = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height) <= tolerance;
  const [a, b] = points;
  const [r, s] = reference.points;
  return (near(a, r) && near(b, s)) || (near(a, s) && near(b, r));
}
