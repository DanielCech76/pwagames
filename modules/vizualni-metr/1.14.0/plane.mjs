import { validIntrinsics } from './camera-model.mjs';

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function solve(rows) {
  const size = rows.length;
  for (let col = 0; col < size; col++) {
    let pivot = col;
    for (let row = col + 1; row < size; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    const divisor = rows[pivot][col];
    if (Math.abs(divisor) < 1e-10) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    rows[col] = rows[col].map(value => value / divisor);
    for (let row = 0; row < size; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      rows[row] = rows[row].map((value, i) => value - factor * rows[col][i]);
    }
  }
  return rows.map(row => row[size]);
}

export function calibratePlane(points, widthMeters, heightMeters) {
  if (points.length !== 4 || !(widthMeters > 0 && heightMeters > 0) ||
      !Number.isFinite(widthMeters) || !Number.isFinite(heightMeters)) return null;
  // The entered order follows the outline. Either winding is valid.
  const turns = points.map((a, i) => cross(a, points[(i + 1) % 4], points[(i + 2) % 4]));
  if (!turns.every(turn => turn > .001) && !turns.every(turn => turn < -.001)) return null;
  const origin = { x: points.reduce((sum, p) => sum + p.x / 4, 0), y: points.reduce((sum, p) => sum + p.y / 4, 0) };
  // Solve the projective transform to a unit rectangle. Centering the source
  // lets us use a denominator of 1 at the centroid even with strong perspective.
  const target = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const rows = points.flatMap((point, i) => {
    const x = point.x - origin.x, y = point.y - origin.y;
    const [u, v] = target[i];
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  const matrix = solve(rows);
  if (!matrix || !matrix.every(Number.isFinite)) return null;
  const plane = { origin, matrix, widthMeters, heightMeters };
  if (points.some(point => !projectOnPlane(plane, point))) return null;
  return plane;
}

export function projectOnPlane(plane, point) {
  const x = point.x - plane.origin.x, y = point.y - plane.origin.y;
  const [a, b, c, d, e, f, g, h] = plane.matrix;
  const denominator = 1 + g * x + h * y;
  if (!(denominator > .02)) return null;
  const u = (a * x + b * y + c) / denominator;
  const v = (d * x + e * y + f) / denominator;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  const tolerance = 1e-7;
  return { x: u * plane.widthMeters, y: v * plane.heightMeters,
    outside: u < -tolerance || v < -tolerance || u > 1 + tolerance || v > 1 + tolerance };
}

export function planeEstimate(plane, points) {
  if (!plane || points.length !== 2) return null;
  const [a, b] = points.map(point => projectOnPlane(plane, point));
  if (!a || !b) return { meters: null, issue: 'projection' };
  return { meters: Math.hypot(a.x - b.x, a.y - b.y), outside: a.outside || b.outside };
}

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const unit = v => v.map(value => value / Math.hypot(...v));
const vectorCross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];

function rotate(vector, rotation) {
  const angle = Math.hypot(...rotation);
  if (!angle) return vector;
  const axis = rotation.map(value => value / angle);
  const sine = Math.sin(angle), cosine = Math.cos(angle), along = dot(axis, vector);
  const perpendicular = vectorCross(axis, vector);
  return vector.map((value, i) => value * cosine + perpendicular[i] * sine + axis[i] * along * (1 - cosine));
}

function refinePose(seed, residuals) {
  const cost = values => values ? dot(values, values) : Infinity;
  function adjust(pose, delta) {
    return { axes: pose.axes.map(axis => rotate(axis, delta.slice(0, 3))),
      translation: pose.translation.map((value, i) => value + delta[3 + i]) };
  }
  let pose = seed;
  let error = residuals(pose);
  if (!error) return null;
  let damping = .001;
  const step = .00001;
  for (let iteration = 0; iteration < 35; iteration++) {
    const gradients = Array.from({ length: 6 }, (_, index) => {
      const delta = Array(6).fill(0);
      delta[index] = step;
      const moved = residuals(adjust(pose, delta));
      return moved?.map((value, i) => (value - error[i]) / step);
    });
    if (gradients.some(column => !column)) break;
    const equations = gradients.map((column, i) => [
      ...gradients.map((other, j) => dot(column, other) * (i === j ? 1 + damping : 1)),
      -dot(column, error)
    ]);
    const delta = solve(equations);
    if (!delta || Math.hypot(...delta) < 1e-8) break;
    const proposed = adjust(pose, delta);
    const nextError = residuals(proposed);
    if (cost(nextError) < cost(error)) {
      pose = proposed;
      error = nextError;
      damping = Math.max(1e-7, damping / 3);
    } else {
      damping *= 5;
    }
  }
  return { ...pose, error, cost: cost(error) };
}

function fitRectangle(pixels, widthMeters, heightMeters, intrinsics) {
  const [fx, , cx, , fy, cy] = intrinsics;
  const length = Math.max(widthMeters, heightMeters);
  const hw = widthMeters / (2 * length), hh = heightMeters / (2 * length);
  const rectangle = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const rows = rectangle.flatMap(([x, y], i) => {
    const u = (pixels[i].x - cx) / fx, v = (pixels[i].y - cy) / fy;
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  const matrix = solve(rows);
  if (!matrix || !matrix.every(Number.isFinite)) return null;
  const [a, b, c, d, e, f, g, h] = matrix;
  const first = [a, d, g], second = [b, e, h];
  const axial = 2 / (Math.hypot(...first) + Math.hypot(...second));
  const translation = [axial * c, axial * f, axial];
  const ray = unit(translation);

  function axes(x, y) {
    const first = unit(x);
    const across = dot(first, y);
    return [first, unit(y.map((value, i) => value - across * first[i]))];
  }

  function residuals({ axes: [xAxis, yAxis], translation }) {
    const projected = rectangle.map(([x, y]) => translation.map((value, i) => value + x * xAxis[i] + y * yAxis[i]));
    if (projected.some(camera => !(camera[2] > 0))) return null;
    return projected.flatMap(([x, y, z], i) => [fx * x / z + cx - pixels[i].x, fy * y / z + cy - pixels[i].y]);
  }

  // The homography seeds a rigid fit. Reflect the tilt about the viewing direction
  // as a second starting point for the other plausible pose of a planar target.
  const primary = axes(first, second);
  const reflected = primary.map(axis => {
    const along = dot(ray, axis);
    return axis.map((value, i) => value - 2 * along * ray[i]);
  });
  const fit = [primary, reflected].map(axes => refinePose({ axes, translation }, residuals))
    .filter(Boolean).sort((a, b) => a.cost - b.cost)[0];
  if (!fit || !Number.isFinite(fit.cost)) return null;
  const maxErrorPixels = Math.max(...rectangle.map((_, i) => Math.hypot(fit.error[2 * i], fit.error[2 * i + 1])));
  return { meters: Math.hypot(...fit.translation) * length, maxErrorPixels, rmsErrorPixels: Math.sqrt(fit.cost / 4),
    cameraFrame: { center: fit.translation.map(value => value * length), axes: fit.axes,
      normal: vectorCross(...fit.axes) } };
}

export function rectangleCameraDistance(points, widthMeters, heightMeters, view, orientationLocked = false) {
  const plane = view && calibratePlane(points, widthMeters, heightMeters);
  if (!plane) return null;
  const { intrinsics, width, height } = view;
  if (!validIntrinsics(intrinsics, width, height)) return null;
  const pixels = points.map(point => ({ x: point.x * width, y: point.y * height }));
  const shortest = Math.min(...pixels.map((p, i) => {
    const next = pixels[(i + 1) % pixels.length];
    return Math.hypot(next.x - p.x, next.y - p.y);
  }));
  if (shortest < 6) return null;
  const [a, b, c, d, e, f, g, h] = plane.matrix;
  const center = solve([[a - g / 2, b - h / 2, .5 - c], [d - g / 2, e - h / 2, .5 - f]]);
  if (!center) return null;
  const point = { x: center[0] + plane.origin.x, y: center[1] + plane.origin.y };
  const declared = fitRectangle(pixels, widthMeters, heightMeters, intrinsics);
  const swapped = orientationLocked || widthMeters === heightMeters ? null : fitRectangle(pixels, heightMeters, widthMeters, intrinsics);
  const tolerance = Math.max(1.8, shortest * .12);
  const usable = fit => fit && fit.maxErrorPixels <= tolerance;
  const rotated = Boolean(usable(swapped) && (!usable(declared) || swapped.rmsErrorPixels + .25 < declared.rmsErrorPixels));
  const best = rotated ? swapped : declared;
  if (!usable(best)) return null;
  return { ...best, point, rotated, alternatives: { declared, swapped } };
}

export function planeArea(plane, points) {
  if (!plane || points.length < 3) return null;
  const polygon = points.map(point => projectOnPlane(plane, point));
  if (polygon.some(point => !point)) return { issue: 'projection' };
  return polygonArea(polygon);
}

export function polygonArea(polygon) {
  if (polygon.length < 3) return null;
  const edges = polygon.map((point, i) => [point, polygon[(i + 1) % polygon.length]]);
  const lengths = edges.map(([a, b]) => Math.hypot(a.x - b.x, a.y - b.y));
  const tolerance = 1e-8;
  if (lengths.some(length => length <= tolerance)) return { issue: 'outline' };
  const onEdge = (p, a, b) => p.x >= Math.min(a.x, b.x) - tolerance && p.x <= Math.max(a.x, b.x) + tolerance &&
    p.y >= Math.min(a.y, b.y) - tolerance && p.y <= Math.max(a.y, b.y) + tolerance;
  function intersects([a, b], [c, d]) {
    const abC = cross(a, b, c), abD = cross(a, b, d);
    const cdA = cross(c, d, a), cdB = cross(c, d, b);
    if (abC * abD < 0 && cdA * cdB < 0) return true;
    return Math.abs(abC) <= tolerance && onEdge(c, a, b) || Math.abs(abD) <= tolerance && onEdge(d, a, b) ||
      Math.abs(cdA) <= tolerance && onEdge(a, c, d) || Math.abs(cdB) <= tolerance && onEdge(b, c, d);
  }
  for (const [i, edge] of edges.entries()) {
    const [a, b] = edge, c = edges[(i + 1) % edges.length][1];
    if (Math.abs(cross(a, b, c)) <= tolerance && (onEdge(a, b, c) || onEdge(c, a, b))) return { issue: 'outline' };
    if (edges.slice(i + 2).some((other, offset) =>
      !(i === 0 && i + 2 + offset === edges.length - 1) && intersects(edge, other))) return { issue: 'outline' };
  }
  const squareMeters = Math.abs(edges.reduce((sum, [a, b]) => sum + a.x * b.y - a.y * b.x, 0)) / 2;
  if (!(squareMeters > tolerance) || !Number.isFinite(squareMeters)) return { issue: 'outline' };
  return { squareMeters, lengths, perimeter: lengths.reduce((sum, length) => sum + length, 0),
    outside: polygon.some(point => point.outside) };
}

export function imageFromPlane(plane, x, y) {
  const u = x / plane.widthMeters, v = y / plane.heightMeters;
  const [a, b, c, d, e, f, g, h] = plane.matrix;
  const solution = solve([[a - u * g, b - u * h, u - c], [d - v * g, e - v * h, v - f]]);
  if (!solution) return null;
  const point = { x: plane.origin.x + solution[0], y: plane.origin.y + solution[1] };
  return projectOnPlane(plane, point) ? point : null;
}

export function planeVanishingPoints(points) {
  const [a, b, c, d] = points.map(point => [point.x, point.y, 1]);
  return [[a, b, d, c], [a, d, b, c]].map(([p, q, r, s]) => {
    const [x, y, w] = vectorCross(vectorCross(p, q), vectorCross(r, s));
    return Math.abs(w) >= 1e-8 ? { x: x / w, y: y / w } : null;
  });
}

export function cameraPointOnPlane(view, cameraFrame, point) {
  if (!view || !cameraFrame || !validIntrinsics(view.intrinsics, view.width, view.height)) return null;
  const [fx, , cx, , fy, cy] = view.intrinsics;
  const ray = [(point.x * view.width - cx) / fx, (point.y * view.height - cy) / fy, 1];
  const slope = dot(ray, cameraFrame.normal);
  if (Math.abs(slope) < 1e-5) return null;
  const depth = dot(cameraFrame.center, cameraFrame.normal) / slope;
  return depth > 0 && Number.isFinite(depth) ? ray.map(value => value * depth) : null;
}

export function projectPlaneSegment(plane, points, direction = 'free') {
  if (!plane || points.length !== 2) return null;
  const [a, b] = points.map(point => projectOnPlane(plane, point));
  if (!a || !b) return null;
  const x = direction === 'y' ? a.x : b.x;
  const y = direction === 'x' ? a.y : b.y;
  const meters = Math.hypot(x - a.x, y - a.y);
  if (!(meters > 1e-5)) return null;
  const end = direction === 'free' ? points[1] : imageFromPlane(plane, x, y);
  if (!end) return null;
  return { meters, imagePoints: [points[0], end], coordinates: [{ x: a.x, y: a.y, z: 0 }, { x, y, z: 0 }] };
}
