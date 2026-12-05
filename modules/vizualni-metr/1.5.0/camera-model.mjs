export function validIntrinsics(k, width, height) {
  if (k.length !== 9 || !Array.from(k).every(Number.isFinite) || !(width > 0 && height > 0)) return false;
  const [fx, , cx, , fy, cy] = k;
  const focalRatio = fx / fy;
  // DA3 returns an approximately square-pixel camera in the resized image.
  // Allow some anisotropy from resizing to the network's input grid and from prediction.
  return fx >= width * .18 && fx <= width * 10 &&
    fy >= height * .18 && fy <= height * 10 &&
    focalRatio >= .65 && focalRatio <= 1.55 &&
    cx >= 0 && cx < width && cy >= 0 && cy < height;
}

export function checkViews(views) {
  const invalid = views.find(view => !validIntrinsics(view.intrinsics, view.width, view.height));
  if (invalid) {
    const k = invalid.intrinsics;
    const message = 'Neplatné parametry kamery (fx=' + Number(k[0]).toFixed(2) + ' px, fy=' +
      Number(k[4]).toFixed(2) + ' px při ' + invalid.width + ' × ' + invalid.height + ').';
    throw Object.assign(new Error(message), { code: 'camera-geometry' });
  }
  if (views.some(view => !view.depth.some(value => value > 0 && Number.isFinite(value)))) {
    throw new Error('Model nevrátil použitelnou hloubku.');
  }
  return views;
}

export async function checkedInference(run, retryOnCpu) {
  try {
    return checkViews(await run());
  } catch (error) {
    if (!retryOnCpu) throw error;
    await retryOnCpu(error);
    return checkViews(await run());
  }
}
