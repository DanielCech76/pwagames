const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const center = points => ({ x: average(points.map(p => p.x)), y: average(points.map(p => p.y)) });

function hull(points) {
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  function half(list) {
    const out = [];
    for (const point of list) {
      while (out.length > 1 && cross(out.at(-2), out.at(-1), point) <= 0) out.pop();
      out.push(point);
    }
    out.pop();
    return out;
  }
  return half(points).concat(half(points.reverse()));
}

function polygonArea(points) {
  return Math.abs(points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + p.x * q.y - p.y * q.x;
  }, 0)) / 2;
}

function rectangle(region) {
  const shape = hull(region);
  if (shape.length < 4) return null;
  const fullArea = polygonArea(shape);
  while (shape.length > 4) {
    const areas = shape.map((point, i) => Math.abs(cross(shape.at(i - 1), point, shape[(i + 1) % shape.length])));
    shape.splice(areas.indexOf(Math.min(...areas)), 1);
  }
  const area = polygonArea(shape);
  const fit = area / fullArea;
  if (fit < .86) return null;
  const sums = shape.map(point => point.x + point.y);
  const first = sums.indexOf(Math.min(...sums));
  return { points: shape.slice(first).concat(shape.slice(0, first)), fit, area };
}

function components(image, include) {
  const { width, height, data } = image;
  const total = width * height, visited = new Uint8Array(total), stack = new Int32Array(total);
  const result = [];
  for (let i = 0; i < total; i++) visited[i] = Number(include(data, i * 4));
  for (let i = 0; i < total; i++) {
    if (!visited[i]) continue;
    const boundary = [];
    let used = 1, count = 0, border = 0;
    stack[0] = i;
    visited[i] = 0;
    while (used) {
      const current = stack[--used];
      const x = current % width, y = Math.floor(current / width);
      count++;
      if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) border++;
      if (x && y && x + 1 < width && y + 1 < height) {
        const inner = [current - 1, current + 1, current - width, current + width]
          .every(next => include(data, next * 4));
        if (!inner) boundary.push({ x: x + .5, y: y + .5 });
      }
      if (x && visited[current - 1]) { visited[current - 1] = 0; stack[used++] = current - 1; }
      if (x + 1 < width && visited[current + 1]) { visited[current + 1] = 0; stack[used++] = current + 1; }
      if (y && visited[current - width]) { visited[current - width] = 0; stack[used++] = current - width; }
      if (y + 1 < height && visited[current + width]) { visited[current + width] = 0; stack[used++] = current + width; }
    }
    if (count < Math.max(70, total * .001) || count > total * .70 || border > 3 || boundary.length < 4) continue;
    const quad = rectangle(boundary);
    if (!quad || count / quad.area < .69 || count / quad.area > 1.22) continue;
    result.push({ ...quad, points: quad.points.map(p => ({ x: p.x / width, y: p.y / height })) });
  }
  return result;
}

function sampler(points) {
  const [a, b, c, d] = points;
  const dx1 = b.x - c.x, dy1 = b.y - c.y, dx2 = d.x - c.x, dy2 = d.y - c.y;
  const dx3 = a.x - b.x + c.x - d.x, dy3 = a.y - b.y + c.y - d.y;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-10) return null;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  return (u, v) => {
    const divisor = 1 + g * u + h * v;
    return { x: (a.x + u * (b.x - a.x + g * b.x) + v * (d.x - a.x + h * d.x)) / divisor,
      y: (a.y + u * (b.y - a.y + g * b.y) + v * (d.y - a.y + h * d.y)) / divisor };
  };
}

export function sampleArea(image, points, size = 8) {
  const sample = sampler(points);
  if (!sample) return null;
  const rgb = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = sample((x + .5) / size, (y + .5) / size);
      const ix = Math.floor(p.x * image.width), iy = Math.floor(p.y * image.height);
      if (ix < 0 || iy < 0 || ix >= image.width || iy >= image.height || !Number.isFinite(ix + iy)) return null;
      const i = (iy * image.width + ix) * 4;
      rgb.push(image.data[i], image.data[i + 1], image.data[i + 2]);
    }
  }
  return rgb;
}

function colorDistance(data, i, rgb) {
  return Math.hypot(data[i] - rgb[0], data[i + 1] - rgb[1], data[i + 2] - rgb[2]);
}

function appearanceError(actual, expected) {
  const bias = Math.min(42, Math.max(-42, average(actual.map((value, i) => value - expected[i]))));
  return average(actual.map((value, i) => Math.abs(value - bias - expected[i]))) + Math.abs(bias) * .17;
}

export function detectObjectArea(image, object, focus) {
  if (!object || object.kind !== 'rectangle') return { issue: 'unsupported' };
  const builtin = object.id === 'a4';
  const expected = object.appearance;
  if (!builtin && (!Array.isArray(expected) || expected.length !== 8 * 8 * 3)) return { issue: 'sample-needed' };
  const luminance = (data, i) => (data[i] * 2 + data[i + 1] * 5 + data[i + 2]) / 8;
  const spread = (data, i) => Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
  const masks = builtin ? [120, 157, 191, 220].map(cut => (data, i) =>
    luminance(data, i) > cut && spread(data, i) < 70) : [];
  if (builtin && focus) {
    const x = Math.min(image.width - 1, Math.max(0, Math.floor(focus.x * image.width)));
    const y = Math.min(image.height - 1, Math.max(0, Math.floor(focus.y * image.height)));
    const index = (y * image.width + x) * 4;
    const rgb = Array.from(image.data.slice(index, index + 3));
    if (luminance(rgb, 0) > 85 && spread(rgb, 0) < 70) {
      for (const threshold of [24, 42]) masks.push((data, i) => colorDistance(data, i, rgb) < threshold);
    }
  }
  if (!builtin) {
    const rgb = [0, 1, 2].map(channel => average(expected.filter((_, i) => i % 3 === channel)));
    for (const threshold of [28, 48, 69]) masks.push((data, i) => colorDistance(data, i, rgb) < threshold);
    for (const threshold of [91, 147, 195]) {
      masks.push((data, i) => luminance(data, i) > threshold);
      masks.push((data, i) => luminance(data, i) < threshold);
    }
  }
  const candidates = [];
  for (const mask of masks) {
    for (const candidate of components(image, mask)) {
      const mid = center(candidate.points);
      const proximity = focus ? Math.hypot(mid.x - focus.x, mid.y - focus.y) : 0;
      if (focus && candidate.points.some((point, i, corners) =>
        cross(point, corners[(i + 1) % corners.length], focus) < -.001)) continue;
      const variants = builtin ? [candidate.points] :
        candidate.points.map((_, i) => candidate.points.slice(i).concat(candidate.points.slice(0, i)));
      for (const points of variants) {
        const rgb = sampleArea(image, points);
        if (!rgb) continue;
        const error = builtin ? average(Array.from({ length: 64 }, (_, k) => spread(rgb, k * 3))) * .45 : appearanceError(rgb, expected);
        if (error <= (builtin ? 27 : 24)) candidates.push({ points, mid, score: error + (1 - candidate.fit) * 22 + proximity * 180 });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];
  if (!best) return { issue: 'not-found' };
  if (candidates.some(other => other.score - best.score < 5 && Math.hypot(other.mid.x - best.mid.x, other.mid.y - best.mid.y) > .055)) {
    return { issue: 'ambiguous' };
  }
  return { points: best.points };
}
