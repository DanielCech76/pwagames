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
