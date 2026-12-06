export const SCENES_KEY = 'scene-profiles-v1';

export function sceneSignature({ width, height, data }) {
  const pixels = Uint8Array.from({ length: width * height }, (_, i) =>
    Math.round((2 * data[i * 4] + 5 * data[i * 4 + 1] + data[i * 4 + 2]) / 8));
  return { width, height, gray: btoa(String.fromCharCode(...pixels)) };
}

export function readSceneProfiles(storage) {
  try {
    const profiles = JSON.parse(storage.getItem(SCENES_KEY) ?? '[]');
    return Array.isArray(profiles) ? profiles.filter(profile => profile?.id && profile.name &&
      profile.signature && Array.isArray(profile.areas) && Array.isArray(profile.ranges)) : [];
  } catch {
    return [];
  }
}

// Transfer metric observations only with nearly the same framing. A few
// pixels of translation can be corrected; rotation and rescaling are outside
// this check. Tile residuals catch local changes hidden by a global score.
export function matchScene(original, current) {
  if (original.width !== current.width || original.height !== current.height) return null;
  const { width, height } = original;
  const a = atob(original.gray), b = atob(current.gray);
  if (a.length !== width * height || a.length !== b.length || width < 24 || height < 24) return null;
  const samples = [];
  for (let y = 6; y < height - 6; y += 2) {
    for (let x = 6; x < width - 6; x += 2) {
      const tile = Math.min(3, Math.floor(4 * y / height)) * 4 + Math.min(3, Math.floor(4 * x / width));
      samples.push({ x, y, tile, light: a.charCodeAt(y * width + x) });
    }
  }
  const mean = samples.reduce((sum, sample) => sum + sample.light, 0) / samples.length;
  if (samples.reduce((sum, sample) => sum + Math.abs(sample.light - mean), 0) / samples.length < 14) return null;
  let best;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const differences = samples.map(({ x, y, light }) => b.charCodeAt((y + dy) * width + x + dx) - light);
      const bias = Math.max(-28, Math.min(28, differences.reduce((sum, value) => sum + value, 0) / differences.length));
      const sums = new Float64Array(16), counts = new Uint16Array(16);
      let total = 0;
      for (const [i, sample] of samples.entries()) {
        const error = Math.abs(differences[i] - bias);
        total += error;
        sums[sample.tile] += error;
        counts[sample.tile]++;
      }
      const error = total / samples.length;
      const worst = Math.max(...sums.map((value, i) => counts[i] ? value / counts[i] : 0));
      if (error <= 5 && worst <= 11 && (!best || error < best.error)) best = { x: dx / width, y: dy / height, error };
    }
  }
  return best ?? null;
}

export function moveScenePoint(point, shift) {
  const x = point.x + shift.x, y = point.y + shift.y;
  return x > .01 && x < .99 && y > .01 && y < .99 ? { x, y } : null;
}
