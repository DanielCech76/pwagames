const palette = [
  [14, 43, 134], [20, 113, 190], [42, 168, 141], [162, 199, 61], [255, 207, 53], [246, 94, 32]
];

export function createDepthMap(view, factor) {
  const { width, height, depth, intrinsics } = view;
  const [fx, , cx, , fy, cy] = intrinsics;
  const distances = new Float32Array(depth.length);
  const sorted = [];
  for (let i = 0; i < depth.length; i++) {
    const z = depth[i];
    if (!Number.isFinite(z) || z <= 0) continue;
    const x = (i % width + .5 - cx) / fx;
    const y = (Math.floor(i / width) + .5 - cy) / fy;
    const range = z * Math.hypot(x, y, 1) * (factor ?? 1);
    distances[i] = range;
    sorted.push(range);
  }
  if (!sorted.length) return null;
  sorted.sort((a, b) => a - b);
  const near = sorted[Math.floor((sorted.length - 1) * .02)];
  const far = sorted[Math.ceil((sorted.length - 1) * .98)];
  const pixels = new Uint8ClampedArray(depth.length * 4);
  for (let i = 0; i < distances.length; i++) {
    if (!distances[i]) continue;
    const t = far > near ? Math.max(0, Math.min(1, (distances[i] - near) / (far - near))) : .5;
    const lane = t * (palette.length - 1);
    const lo = Math.floor(lane), hi = Math.min(lo + 1, palette.length - 1);
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = palette[lo][c] + (palette[hi][c] - palette[lo][c]) * (lane - lo);
    pixels[i * 4 + 3] = 255;
  }
  return { pixels, width, height, near, far, metric: Boolean(factor) };
}
