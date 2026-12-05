const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const dot = (a, b) => a.x * b.x + a.y * b.y;
const move = (a, v, t) => ({ x: a.x + v.x * t, y: a.y + v.y * t });

export function snapEdge({ width, height, data }, points) {
  if (points.length !== 2) return null;
  const [a, b] = points.map(p => ({ x: p.x * width, y: p.y * height }));
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 22) return null;
  const axis = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const normal = { x: -axis.y, y: axis.x };
  const radius = Math.max(4, Math.min(24, Math.round(length * .14), Math.round(Math.max(width, height) * .028)));
  const luminance = new Float32Array(width * height);
  for (let i = 0; i < luminance.length; i++) {
    luminance[i] = (77 * data[4 * i] + 150 * data[4 * i + 1] + 29 * data[4 * i + 2]) / 256;
  }
  function shade(p) {
    const x = clamp(p.x - .5, 0, width - 1), y = clamp(p.y - .5, 0, height - 1);
    const ix = Math.floor(x), iy = Math.floor(y);
    const nextX = Math.min(ix + 1, width - 1), nextY = Math.min(iy + 1, height - 1);
    const dx = x - ix, dy = y - iy;
    const top = luminance[iy * width + ix] * (1 - dx) + luminance[iy * width + nextX] * dx;
    const bottom = luminance[nextY * width + ix] * (1 - dx) + luminance[nextY * width + nextX] * dx;
    return top * (1 - dy) + bottom * dy;
  }
  function across(p, direction, width = 2) {
    return shade(move(p, direction, width)) - shade(move(p, direction, -width));
  }
  function evaluate(offsetA, offsetB) {
    const first = move(a, normal, offsetA), last = move(b, normal, offsetB);
    const segment = { x: last.x - first.x, y: last.y - first.y };
    const magnitude = Math.hypot(segment.x, segment.y);
    const lineNormal = { x: -segment.y / magnitude, y: segment.x / magnitude };
    let strength = 0, agreement = 0, visible = 0;
    for (let i = 1; i < 20; i++) {
      const response = across(move(first, segment, .08 + .84 * i / 20), lineNormal);
      strength += Math.min(54, Math.abs(response));
      agreement += clamp(response, -30, 30);
      if (Math.abs(response) >= 13) visible++;
    }
    const score = strength / 19 + .2 * Math.abs(agreement) / 19 - .58 * (Math.abs(offsetA) + Math.abs(offsetB));
    return { first, last, offsetA, offsetB, score, visible };
  }
  let best;
  for (let a = -radius; a <= radius; a += 2) {
    for (let b = -radius; b <= radius; b += 2) {
      if (Math.abs(a - b) > length * .18) continue;
      const candidate = evaluate(a, b);
      if (!best || candidate.score > best.score) best = candidate;
    }
  }
  const coarse = best;
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      const candidate = evaluate(coarse.offsetA + a, coarse.offsetB + b);
      if (candidate.score > best.score) best = candidate;
    }
  }
  if (best.visible < 10 || best.score < 11) return null;

  const span = { x: best.last.x - best.first.x, y: best.last.y - best.first.y };
  const spanLength = Math.hypot(span.x, span.y);
  const tangent = { x: span.x / spanLength, y: span.y / spanLength };
  const cross = { x: -tangent.y, y: tangent.x };
  function endpoint(origin, inward) {
    let candidate = null;
    const alternatives = [];
    for (let step = -Math.ceil(radius * .75); step <= Math.ceil(radius * .75); step++) {
      const p = move(origin, tangent, step);
      if (p.x < 4 || p.x >= width - 4 || p.y < 4 || p.y >= height - 4) continue;
      const incoming = [3, 5, 8].reduce((sum, n) => sum + Math.abs(across(move(p, tangent, n * inward), cross)), 0) / 3;
      const outgoing = [3, 5, 8].reduce((sum, n) => sum + Math.abs(across(move(p, tangent, -n * inward), cross)), 0) / 3;
      const crossing = [-6, -4, 4, 6].map(n => Math.abs(across(move(p, cross, n), tangent)));
      const transverse = Math.max((crossing[0] + crossing[1]) / 2, (crossing[2] + crossing[3]) / 2);
      const score = .64 * Math.max(0, incoming - outgoing) + .36 * Math.min(55, transverse) - .45 * Math.abs(step);
      if (incoming < 12 || transverse < 13 || incoming < outgoing + 5 || score < 9) continue;
      const item = { p, step, score };
      alternatives.push(item);
      if (!candidate || score > candidate.score) candidate = item;
    }
    const distinct = candidate && !alternatives.some(other =>
      Math.abs(other.step - candidate.step) > 5 && other.score > candidate.score - 2);
    return distinct ? { point: candidate.p, corner: true } : { point: origin, corner: false };
  }
  const ends = [endpoint(best.first, 1), endpoint(best.last, -1)];
  if (dot({ x: ends[1].point.x - ends[0].point.x, y: ends[1].point.y - ends[0].point.y }, tangent) < spanLength * .55) return null;
  return { points: ends.map(({ point }) => ({ x: point.x / width, y: point.y / height })),
    corners: ends.map(item => item.corner) };
}

export function snapRectangle(image, points) {
  if (points.length !== 4) return null;
  const sides = points.map((point, i) => snapEdge(image, [point, points[(i + 1) % 4]])?.points);
  // A corner can be inferred only when both of its adjoining edges were found.
  if (sides.filter(Boolean).length < 2) return null;
  const proposed = points.map((point, i) => {
    const previous = sides[(i + 3) % 4], current = sides[i];
    if (!previous || !current) return null;
    const [a, b] = previous, [c, d] = current;
    const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y;
    const det = ux * vy - uy * vx;
    const norm = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (!(norm > 0) || Math.abs(det) < .16 * norm) return null;
    const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / det;
    const x = a.x + t * ux, y = a.y + t * uy;
    if (x < 0 || x >= 1 || y < 0 || y >= 1 || Math.hypot(
      (x - point.x) * image.width, (y - point.y) * image.height
    ) > .03 * Math.max(image.width, image.height)) return null;
    return { x, y };
  });
  return proposed.some(Boolean) ?
    { points: proposed.map((point, i) => point ?? points[i]), corners: proposed.map(Boolean) } : null;
}
