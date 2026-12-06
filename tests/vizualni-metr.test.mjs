import { fitAreas } from '../module-src/vizualni-metr/area-calibration.mjs';
import { sceneSignature, matchScene, moveScenePoint } from '../module-src/vizualni-metr/scene-profiles.mjs';
import { A4, readReferenceLibrary, storeReferenceObject } from '../module-src/vizualni-metr/reference-library.mjs';
import { calibrateRangeCurve, calibrateRanges, estimateWithRangeCurve, estimateWithRanges } from '../module-src/vizualni-metr/range-calibration.mjs';
import { snapEdge, snapRectangle } from '../module-src/vizualni-metr/edge-snap.mjs';
import { edgeReferenceQuality, preferredSurfaceSide } from '../module-src/vizualni-metr/edge-depth.mjs';
import { calibrateSegments, combineScales } from '../module-src/vizualni-metr/calibration.mjs';
import { createDepthMap } from '../module-src/vizualni-metr/depth-map.mjs';
import { calibratePlane, cameraPointOnPlane, imageFromPlane, planeArea, planeEstimate, planeVanishingPoints, projectPlaneSegment, rectangleCameraDistance } from '../module-src/vizualni-metr/plane.mjs';
import { detectObjectArea, sampleArea } from '../module-src/vizualni-metr/area-detect.mjs';
import { checkedInference, validIntrinsics } from '../module-src/vizualni-metr/camera-model.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { contain, depthPoint, meterEstimate, referenceQuality, repeatsReference, scaleSensitivity, seriesPoint, triangulate } from '../module-src/vizualni-metr/geometry.mjs';
import { imageBox, initialView, zoomAt } from '../module-src/vizualni-metr/viewport.mjs';
import { exportEntries, snapshotFrame } from '../module-src/vizualni-metr/export.mjs';

const w = 224;
const h = 168;
function view(shift = 0, depth = 4) {
  const pattern = (x, y) => ((Math.imul(x + 14, 238597) ^ Math.imul(y, 118713) ^ Math.imul(x * y, 39771)) >>> 5) & 255;
  return { width: w, height: h,
    depth: new Float32Array(w * h).fill(depth),
    gray: Uint8Array.from({ length: w * h }, (_, i) => pattern(i % w + shift * 50, Math.floor(i / w))),
    intrinsics: [200, 0, 112.5, 0, 200, 84.5, 0, 0, 1],
    extrinsics: [1, 0, 0, -shift, 0, 1, 0, 0, 0, 0, 1, 0] };
}
const center = { x: 112.5 / w, y: 84.5 / h };
const right = { x: 162.5 / w, y: 84.5 / h };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < .02, actual + ' is not near ' + expected);

test('maps saved points to the photo with empty space outside the image', () => {
  assert.deepEqual(contain(390, 320, 400, 200), { x: 0, y: 62.5, width: 390, height: 195 });
});

test('scales length and uses true camera-to-point distance away from the image center', () => {
  const image = view();
  const reference = { points: [center, right], meters: .5 };
  close(meterEstimate(point => depthPoint(image, point), [right], reference).meters, Math.hypot(2, .5));
  close(meterEstimate(point => depthPoint(image, point), [center, right], reference).meters, .5);
  assert.equal(meterEstimate(point => depthPoint(image, point), [center], null).meters, null);
  image.depth.fill(0);
  assert.equal(meterEstimate(point => depthPoint(image, point), [center], reference), null);
});

test('triangulates a point from matched rays and rejects views with zero parallax', () => {
  const first = view();
  const next = view(.2);
  const match = { x: center.x - 10 / w, y: center.y };
  close(triangulate(first, center, next, match)[2], 4);
  assert.equal(triangulate(first, center, first, center), null);
  assert.equal(triangulate(first, center, next, { ...match, y: .75 }), null);
});

test('tracks a textured point through three views and rejects an untextured frame', () => {
  const views = [view(), view(.2), view(.4)];
  close(seriesPoint(views, center).xyz[2], 4);
  views[2].gray.fill(0);
  assert.equal(seriesPoint(views, center), null);
});

test('pinch keeps the selected image point under a moving midpoint and bounds pan', () => {
  const size = { width: 400, height: 300, imageWidth: 800, imageHeight: 600 };
  const full = imageBox(size, initialView());
  const from = { x: 160, y: 120 };
  const to = { x: 180, y: 125 };
  const zoomed = imageBox(size, zoomAt(size, full, 2, from, to));
  close((to.x - zoomed.x) / zoomed.width, from.x / full.width);
  close((to.y - zoomed.y) / zoomed.height, from.y / full.height);
  const clipped = imageBox(size, zoomAt(size, zoomed, 25, to, { x: 10000, y: 10000 }));
  assert.deepEqual(clipped, { x: 0, y: 0, width: 3200, height: 2400 });
  assert.deepEqual(imageBox(size, zoomAt(size, zoomed, .1, to)), full);
});

test('export preserves capture order, metadata, prompt and little-endian depth buffers', async () => {
  const capture = { width: 5, height: 4, toBlob: callback => callback(new Blob([new Uint8Array([19, 20])])) };
  const viewData = { width: 2, height: 1, depth: Float32Array.of(1.25, 4.5),
    extrinsics: new Float32Array(12), intrinsics: new Float32Array(9) };
  const files = await exportEntries([{ image: capture, source: 'camera' }, { image: capture, source: 'file' }],
    { note: 'Známá vzdálenost 3 m', settings: { zoom: 2 } },
    { provider: 'CPU / WASM', ms: 14, preparation: 2, views: [viewData] });
  const decode = new TextDecoder();
  const data = JSON.parse(decode.decode(files['stav.json']));
  assert.deepEqual(data.frames.map(frame => [frame.path, frame.source]), [
    ['snimky/01.png', 'camera'], ['snimky/02.png', 'file']
  ]);
  assert.equal(data.note, 'Známá vzdálenost 3 m');
  assert.equal(data.settings.zoom, 2);
  assert.equal(data.analysis.series, null);
  const bytes = new DataView(files[data.analysis.single.views[0].path].buffer);
  assert.equal(bytes.getFloat32(0, true), 1.25);
  assert.equal(bytes.getFloat32(4, true), 4.5);
  assert.match(decode.decode(files['PROMPT.md']), /stav\.json/);
});

test('rejects the invalid camera matrix from the regression report and checks CPU fallback', async () => {
  const bad = { ...view(), width: 238, height: 322, intrinsics: [1, 0, 119, 0, 414.44, 161, 0, 0, 1] };
  assert.equal(validIntrinsics(bad.intrinsics, bad.width, bad.height), false);
  assert.equal(depthPoint(bad, center), null);
  const good = { ...bad, intrinsics: [272.56, 0, 119, 0, 301.56, 161, 0, 0, 1] };
  let runs = 0;
  let retried = false;
  const result = await checkedInference(() => {
    runs++;
    return [retried ? good : bad];
  }, error => {
    assert.equal(error.code, 'camera-geometry');
    retried = true;
  });
  assert.equal(result[0], good);
  assert.equal(runs, 2);
  await assert.rejects(checkedInference(() => [bad], () => {}), { code: 'camera-geometry' });
  assert.equal(triangulate(view(), center, bad, center), null);
});

test('flags broad depth changes around a scale anchor and withholds meters', () => {
  const image = view();
  const x = Math.floor(right.x * w), y = Math.floor(right.y * h);
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = 2; dx <= 3; dx++) image.depth[(y + dy) * w + x + dx] = 4.35;
  }
  const sample = point => depthPoint(image, point);
  const points = [center, right];
  const anchor = sample(right);
  assert.equal(anchor.edge, false);
  assert.equal(anchor.scaleRisk, true);
  assert.deepEqual(referenceQuality(sample, points), { issue: 'edge', pointIndex: 1 });
  assert.equal(meterEstimate(sample, [center], { points, meters: .5 }).meters, null);
});

test('independent check detects a near-duplicate of the calibration segment in both orders', () => {
  const ref = { points: [center, right] };
  const slightlyDifferent = { x: right.x + .003, y: right.y + .004 };
  assert.equal(repeatsReference([slightlyDifferent, center], ref, w, h), true);
  assert.equal(repeatsReference([right, { ...center, y: .2 }], ref, w, h), false);
});

test('rejects a scale sensitive to one map pixel even when neither anchor is on a depth edge', () => {
  const image = view();
  const closePoint = { x: center.x + 12 / w, y: center.y };
  const x = Math.floor(closePoint.x * w);
  const y = Math.floor(closePoint.y * h);
  image.depth[y * w + x + 1] = 4.12;
  const points = [center, closePoint];
  assert.ok(scaleSensitivity(image, points) > .2);
  assert.equal(referenceQuality(p => depthPoint(image, p), points, image).issue, 'unstable');
  const stable = referenceQuality(p => depthPoint(image, p), [center, right], image);
  assert.ok(stable.length > 0 && stable.spread < .2);
});

test('maps an oblique rectangle to meters and measures an independent diagonal on the plane', () => {
  function photo(x, y) {
    return { x: (.17 + .53 * x + .08 * y) / (1 + .26 * x + .11 * y),
      y: (.21 + .05 * x + .51 * y) / (1 + .26 * x + .11 * y) };
  }
  const corners = [photo(0, 0), photo(1, 0), photo(1, 1), photo(0, 1)];
  const plane = calibratePlane(corners, 2, 1.5);
  assert.ok(plane);
  const result = planeEstimate(plane, [photo(.1, .2), photo(.65, .75)]);
  close(result.meters, Math.hypot(1.1, .825));
  assert.equal(result.outside, false);
  assert.equal(planeEstimate(plane, [photo(.1, .2), photo(1.1, .4)]).outside, true);
  assert.equal(calibratePlane([corners[0], corners[2], corners[1], corners[3]], 2, 1.5), null);
  const horizon = { x: plane.origin.x - 1 / plane.matrix[6], y: plane.origin.y };
  assert.equal(planeEstimate(plane, [photo(.1, .2), horizon]).issue, 'projection');
  assert.equal(calibratePlane(corners, 0, 1.5), null);
});

test('independent scales need a consistent majority and retain an outlier for inspection', () => {
  const values = [1, 1.03, 1.6].map((factor, index) => ({ factor, index }));
  const result = combineScales(values);
  close(result.factor, 1.015);
  assert.deepEqual(result.segments.map(item => item.accepted), [true, true, false]);
  assert.equal(combineScales([values[0], values[2]]).issue, 'disagreement');
  assert.equal(combineScales([values[0]]).factor, 1);
});

test('manual matches in other frames set scale from the triangulated segment', () => {
  const views = [view(), view(.2), view(.4)];
  const points = [center, right];
  const matches = [10, 20].map(shift => points.map(p => ({ ...p, x: p.x - shift / w })));
  const result = calibrateSegments(views, [{ meters: .5, points, matches }]);
  close(result.factor, .5);
  assert.equal(calibrateSegments(views, [{ meters: .5, points, matches: [[], []] }]).factor, null);
  const mismatch = matches[1].map(point => ({ ...point, y: point.y + .2 }));
  assert.equal(calibrateSegments(views, [{ meters: .5, points, matches: [matches[0], mismatch] }]).factor, null);
});

test('annotates range along the camera ray, with metric color only when calibrated', () => {
  const image = view();
  const relative = createDepthMap(image);
  const metric = createDepthMap(image, 2);
  assert.equal(relative.metric, false);
  assert.equal(metric.metric, true);
  assert.ok(relative.far > relative.near);
  close(metric.far, 2 * relative.far);
  assert.deepEqual(metric.pixels, relative.pixels);
  image.depth.fill(0);
  assert.equal(createDepthMap(image), null);
});

test('snaps a rough segment to an image edge, preferring nearby supported endpoints', () => {
  const width = 300, height = 220;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = y >= 83 && y < 150 && x >= 72 && x < 228 ? 175 : 35;
      data.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  const points = [{ x: 68 / width, y: 80 / height }, { x: 233 / width, y: 86 / height }];
  const snapped = snapEdge({ width, height, data }, points);
  assert.ok(snapped);
  assert.deepEqual(snapped.corners, [true, true]);
  assert.ok(Math.abs(snapped.points[0].x * width - 72) < 4);
  assert.ok(Math.abs(snapped.points[1].x * width - 228) < 4);
  assert.ok(snapped.points.every(p => Math.abs(p.y * height - 83) < 4));
  data.fill(50);
  assert.equal(snapEdge({ width, height, data }, points), null);
});

test('one-sided depth estimates keep edge positions and allow different endpoint depths', () => {
  const image = view();
  const points = [{ x: .30, y: .5 }, { x: .70, y: .5 }];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      image.depth[y * w + x] = y < h / 2 ? 10 : 1 / (.275 - x * .00045);
    }
  }
  assert.equal(referenceQuality(p => depthPoint(image, p), points, image).issue, 'edge');
  const q = edgeReferenceQuality(image, points, 1);
  assert.ok(q.length > 1 && q.spread < .2);
  assert.equal(preferredSurfaceSide(image, points), 1);
  const a = { meters: .60, points, matches: [[], []], surfaceSide: 1 };
  close(calibrateSegments([image], [a]).factor, .6 / q.length);
  assert.equal(calibrateSegments([image], [{ ...a, surfaceSide: undefined }]).factor, null);
});

test('range anchors correct the shared scale independently of the automatic estimate', () => {
  const anchors = [{ point: { x: .3, y: .34 }, meters: 1.8 }, { point: { x: .25, y: .87 }, meters: .9 }];
  const raw = [1.0480275664, .5773356673];
  const result = calibrateRanges(point => ({ xyz: [0, 0, raw[anchors.findIndex(a => a.point === point)]] }),
    anchors, 3.329191584);
  close(result.segments[0].automaticMeters, 3.49);
  close(result.segments[1].automaticMeters, 1.92);
  close(result.segments[0].calibratedMeters, 1.72);
  close(result.segments[1].calibratedMeters, .95);
  const automatic = { relative: raw[0], meters: 3.49, scaleIssue: null };
  close(estimateWithRanges(automatic, result).meters, 1.72);
  assert.equal(automatic.meters, 3.49);
  const first = calibrateRanges(() => ({ xyz: [0, 0, raw[0]] }), anchors.slice(0, 1));
  assert.equal(first.segments[0].automaticMeters, null);
  close(estimateWithRanges({ relative: raw[0], meters: null }, first).meters, 1.8);
});

test('conflicting manual data still provides an approximate result and warns about residuals', () => {
  const anchors = [{ point: { x: .2, y: .5 }, meters: 1 }, { point: { x: .6, y: .5 }, meters: 3 }];
  const conflict = calibrateRanges(() => ({ xyz: [0, 0, 1] }), anchors, 2);
  assert.equal(conflict.issue, null);
  assert.equal(conflict.uncertain, true);
  assert.ok(conflict.largestDeviation > .7);
  close(estimateWithRanges({ relative: 1, meters: 2 }, conflict).meters, Math.sqrt(3));
  assert.equal(estimateWithRanges({ relative: 1, meters: 2 }, conflict).rangeUncertain, true);
  const missing = calibrateRanges(() => null, anchors, 2);
  assert.equal(missing.issue, 'unavailable');
  assert.equal(missing.segments[0].issue, 'depth');
});


test('manual kitchen anchors at the former rejection boundary remain the preferred estimate', () => {
  const anchors = [{ point: { x: .4185 }, meters: .9 }, { point: { x: .3501 }, meters: 1.8 }];
  const raw = [.6092964340726801, 1.4646199664827804];
  const result = calibrateRanges(point => ({ xyz: [0, 0, raw[anchors.findIndex(a => a.point === point)]] }),
    anchors, 2.6671585039691346);
  assert.ok(result.segments.every(item => item.accepted));
  assert.equal(result.uncertain, false);
  close(result.segments[0].calibratedMeters, .821);
  close(result.segments[1].calibratedMeters, 1.973);
  close(estimateWithRanges({ relative: 1.4440811538121823 }, result).meters, 1.946);
  const outlier = calibrateRanges(() => ({ xyz: [0, 0, 1] }), [.9, 1, 1.05, 50, 1.02].map(meters => ({ meters })));
  close(outlier.factor, 1.02);
  assert.equal(outlier.segments[3].highDeviation, true);
});

test('named reference dimensions round-trip in host storage independently of capture data', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  assert.deepEqual(readReferenceLibrary(storage), []);
  const rectangle = { name: ' Dvířka ', kind: 'rectangle', widthMeters: .5, heightMeters: .73 };
  const saved = storeReferenceObject(storage, [], rectangle, A4.id, 'door');
  assert.equal(saved.object.name, 'Dvířka');
  assert.deepEqual(readReferenceLibrary(storage), [{ ...rectangle, name: 'Dvířka', id: 'door' }]);
  assert.equal(storeReferenceObject(storage, saved.entries, rectangle, '', 'new').issue, 'name');
  const update = storeReferenceObject(storage, saved.entries, { ...rectangle, heightMeters: .74 }, 'door', 'fresh');
  assert.equal(update.object.id, 'door');
  assert.equal(readReferenceLibrary(storage)[0].heightMeters, .74);
  const segment = { name: 'Hrana', kind: 'segment', meters: .8325 };
  storeReferenceObject(storage, update.entries, segment, '', 'edge');
  assert.deepEqual(readReferenceLibrary(storage)[1], { ...segment, id: 'edge' });
});

test('finds four corners of an unmarked rectangle from its adjoining edges', () => {
  const width = 300, height = 220;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = y >= 63 && y < 150 && x >= 72 && x < 228 ? 175 : 35;
      data.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  const points = [[68, 61], [232, 65], [229, 153], [69, 149]].map(([x, y]) => ({ x: x / width, y: y / height }));
  const result = snapRectangle({ width, height, data }, points);
  assert.ok(result?.corners.every(Boolean));
  for (const [i, [x, y]] of [[72, 63], [228, 63], [228, 150], [72, 150]].entries()) {
    assert.ok(Math.hypot(result.points[i].x * width - x, result.points[i].y * height - y) < 4);
  }
  data.fill(50);
  assert.equal(snapRectangle({ width, height, data }, points), null);
});

test('computes metric camera range to a tilted rectangle and rejects incompatible proportions', () => {
  const view = { width: 238, height: 322, intrinsics: [290, 0, 119, 0, 292, 161, 0, 0, 1] };
  const t = [.2, -.1, 1.8];
  const angle = .35;
  const corners = [[-.25, -.365], [.25, -.365], [.25, .365], [-.25, .365]].map(([x,y]) => {
    const z = t[2] - x * Math.sin(angle);
    return { x: (119 + 290 * (t[0] + x * Math.cos(angle)) / z) / 238, y: (161 + 292 * (t[1] + y) / z) / 322 };
  });
  const result = rectangleCameraDistance(corners, .5, .73, view);
  close(result.meters, Math.hypot(...t));
  assert.ok(result.maxErrorPixels < .01);
  assert.equal(rectangleCameraDistance(corners, .33, .73, view), null);
  assert.equal(rectangleCameraDistance(corners, .5, .73, { ...view, intrinsics: [1, 0, 119, 0, 292, 161, 0, 0, 1] }), null);
});

test('proposes four A4 corners and uses a tap to distinguish two similar sheets', () => {
  const width = 300, height = 220;
  const data = new Uint8ClampedArray(width * height * 4);
  const a4 = { id: 'a4', kind: 'rectangle' };
  const paint = (left, top, right, bottom, rgb) => {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) data.set([...rgb, 255], 4 * (y * width + x));
    }
  };
  paint(0, 0, width, height, [83, 62, 42]);
  paint(30, 55, 93, 145, [235, 231, 221]);
  const image = { width, height, data };
  const first = detectObjectArea(image, a4);
  assert.equal(first.points.length, 4);
  close(first.points[0].x, 30.5 / width);
  paint(170, 55, 233, 145, [235, 231, 221]);
  assert.equal(detectObjectArea(image, a4).issue, 'ambiguous');
  const second = detectObjectArea(image, a4, { x: .66, y: .44 });
  close(second.points[0].x, 170.5 / width);
  assert.equal(detectObjectArea(image, a4, { x: .46, y: .44 }).issue, 'not-found');
});

test('recognizes a saved surface under translated perspective and requires a sample for legacy entries', () => {
  const width = 280, height = 200;
  const makeImage = (left, top, w, h) => {
    const data = new Uint8ClampedArray(width * height * 4).fill(220);
    for (let y = top; y < top + h; y++) {
      const offset = Math.floor((y - top) / 8);
      for (let x = left + offset; x < left + w + offset; x++) {
        const accent = x - left - offset > w / 2 ? 11 : 0;
        data.set([75 + accent, 115 + accent, 172, 255], 4 * (y * width + x));
      }
    }
    const corners = [[left, top], [left + w, top], [left + w + Math.floor(h / 8), top + h],
      [left + Math.floor(h / 8), top + h]].map(([x, y]) => ({ x: x / width, y: y / height }));
    return { image: { width, height, data }, corners };
  };
  const snapshot = makeImage(25, 30, 93, 106);
  const later = makeImage(115, 49, 88, 98);
  const object = { id: 'door', kind: 'rectangle' };
  assert.equal(detectObjectArea(later.image, object).issue, 'sample-needed');
  object.appearance = sampleArea(snapshot.image, snapshot.corners);
  const result = detectObjectArea(later.image, object);
  assert.equal(result.points.length, 4);
  assert.ok(Math.abs(result.points[0].x - later.corners[0].x) < .02);
});

test('fits both orientations of a small perspective A4 and picks the better projection', () => {
  const view = { width: 238, height: 322, intrinsics: [255.52, 0, 119, 0, 282.14, 161, 0, 0, 1] };
  const corners = [[.37483, .64388], [.45113, .58665], [.53519, .60417], [.46852, .66806]]
    .map(([x, y]) => ({ x, y }));
  const result = rectangleCameraDistance(corners, .21, .297, view);
  assert.ok(result?.rotated);
  assert.ok(Math.abs(result.meters - 2.228) < .01);
  assert.ok(result.maxErrorPixels < .3);
  assert.ok(result.alternatives.swapped.rmsErrorPixels < result.alternatives.declared.rmsErrorPixels);
  const turned = rectangleCameraDistance(corners, .297, .21, view);
  assert.equal(turned?.rotated, false);
  close(turned.meters, result.meters);
  close(result.point.x, .4589, .0001);
  close(result.point.y, .6231, .0001);
});

test('export reuses the captured PNG even if the corresponding canvas later becomes unavailable', async () => {
  const image = { width: 10, height: 8, toBlob: callback => callback(new Blob([Uint8Array.of(81, 92)])) };
  const snapshot = snapshotFrame(image);
  image.toBlob = () => { throw new Error('Canvas lost'); };
  const frame = { image, source: 'camera', snapshot };
  const files = await exportEntries([frame], {});
  assert.deepEqual(files['snimky/01.png'], Uint8Array.of(81, 92));
  await assert.rejects(exportEntries([{ ...frame, snapshot: Promise.resolve(null) }], {}), { code: 'snapshot' });
});

test('uses a weighted majority of independent object factors and withholds an ambiguous split', () => {
  const observations = [1.50, 1.53, 2.62].map((factor, id) => ({ id, factor, weight: 1, enabled: true }));
  const majority = fitAreas(observations);
  assert.equal(majority.used, 2);
  assert.equal(majority.disagreement, false);
  assert.ok(Math.abs(majority.factor - Math.sqrt(1.50 * 1.53)) < .001);
  assert.equal(majority.areas[2].issue, 'disagreement');
  const split = fitAreas([observations[0], observations[2]]);
  assert.equal(split.factor, null);
  assert.equal(split.disagreement, true);
  assert.equal(fitAreas([1, 1.1, 1.24].map((factor, id) =>
    ({ id, factor, weight: 1, enabled: true }))).factor, null);

  const manual = fitAreas([{ ...observations[0], issue: 'manual' }, { ...observations[1], enabled: false }]);
  assert.equal(manual.factor, null);
  assert.deepEqual(manual.areas.map(area => area.issue), ['manual', 'disabled']);
});

test('allows a small shift and exposure change for saved scenes and rejects changed framing or local content', () => {
  const width = 90, height = 68;
  function make(lightAt) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const value = lightAt(x, y);
        data.set([value, value, value, 255], (y * width + x) * 4);
      }
    }
    return sceneSignature({ width, height, data });
  }
  const texture = (x, y) => 35 + (x * 19 ^ y * 17) % 147;
  const original = make(texture);
  const shifted = make((x, y) => texture(x - 2, y + 1) + 9);
  const shift = matchScene(original, shifted);
  close(shift.x, 2 / width);
  close(shift.y, -1 / height);
  assert.deepEqual(moveScenePoint({ x: .5, y: .5 }, shift), { x: .5 + shift.x, y: .5 + shift.y });
  assert.equal(moveScenePoint({ x: .99, y: .5 }, shift), null);
  assert.equal(matchScene(original, make((x, y) => x < 42 && y < 28 ? 250 : texture(x, y))), null);
  assert.equal(matchScene(original, make((x, y) => texture(x - 8, y))), null);
});

test('measures a polygon on a slanted plane and reports lengths, perimeter and area', () => {
  const view = ([u, v]) => ({ x: (.2 + .48 * u + .08 * v) / (1 + .21 * u + .12 * v),
    y: (.17 + .13 * u + .69 * v) / (1 + .21 * u + .12 * v) });
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(view);
  const polygon = [[.1, .2], [.9, .2], [.9, .8], [.1, .8]].map(view);
  const plane = calibratePlane(corners, .5, .7);
  const result = planeArea(plane, polygon);
  close(result.squareMeters, .4 * .42);
  close(result.perimeter, 1.64);
  result.lengths.forEach((value, i) => close(value, i % 2 ? .42 : .4));
  close(planeArea(plane, polygon.toReversed()).squareMeters, result.squareMeters);
  const swapped = planeArea(calibratePlane(corners, .7, .5), polygon);
  close(swapped.lengths[0], .56);
  close(swapped.lengths[1], .30);
  close(swapped.squareMeters, result.squareMeters);
  assert.equal(planeArea(plane, [polygon[0], polygon[2], polygon[1], polygon[3]]).issue, 'outline');
  assert.equal(planeArea(plane, [polygon[0], polygon[1], polygon[0], polygon[3]]).issue, 'outline');
  const concave = [[0, 0], [1, 0], [.5, .5], [1, 1], [0, 1]].map(view);
  close(planeArea(plane, concave).squareMeters, .75 * .5 * .7);
});

test('respects a manually assigned width edge when estimating a rectangular pose', () => {
  const view = { width: 238, height: 322, intrinsics: [255.52, 0, 119, 0, 282.14, 161, 0, 0, 1] };
  const corners = [[.37483, .64388], [.45113, .58665], [.53519, .60417], [.46852, .66806]]
    .map(([x, y]) => ({ x, y }));
  const declared = rectangleCameraDistance(corners, .21, .297, view, true);
  assert.equal(declared?.rotated, false);
  assert.equal(declared?.alternatives.swapped, null);
  const automatic = rectangleCameraDistance(corners, .21, .297, view);
  assert.equal(automatic?.rotated, true);
  assert.ok(declared.rmsErrorPixels > automatic.rmsErrorPixels);
});

test('projects a metric grid with correct vanishing points and intersects a calibrated camera ray', () => {
  const view = { width: 320, height: 240, intrinsics: [290, 0, 160, 0, 290, 120, 0, 0, 1] };
  const theta = .4, cosine = Math.cos(theta), sine = Math.sin(theta);
  const corners = [[-.25, -.35], [.25, -.35], [.25, .35], [-.25, .35]].map(([x, y]) => ({
    x: (160 + 290 * x * cosine / (2 - x * sine)) / 320,
    y: (120 + 290 * y / (2 - x * sine)) / 240
  }));
  const plane = calibratePlane(corners, .5, .7);
  const image = imageFromPlane(plane, .25, .35);
  close(image.x, .5);
  close(image.y, .5);
  const [vx, vy] = planeVanishingPoints(corners);
  close(vx.x, (160 - 290 * cosine / sine) / 320);
  close(vx.y, .5);
  assert.equal(vy, null);
  const pose = rectangleCameraDistance(corners, .5, .7, view, true);
  const xyz = cameraPointOnPlane(view, pose.cameraFrame, image);
  close(xyz[2], 2);
  assert.equal(cameraPointOnPlane(view, pose.cameraFrame, vx), null);
});

test('uses measured distance points over guesses and retains a guess when the measurement has no depth', () => {
  const measured = { point: { x: .2, y: .1 }, meters: .8, source: 'measured' };
  const estimated = { point: { x: .3, y: .1 }, meters: 1.5 };
  const sample = point => ({ xyz: [0, 0, point.x === .2 ? .4 : .5] });
  const result = calibrateRanges(sample, [estimated, measured], 3);
  assert.equal(result.factor, 2);
  assert.equal(result.source, 'measured');
  assert.equal(result.segments[0].issue, 'measured-priority');
  assert.equal(result.segments[0].accepted, false);
  assert.equal(result.segments[1].accepted, true);
  assert.equal(calibrateRanges(point => point.x === .2 ? null : sample(point), [estimated, measured]).factor, 3);
});

test('draws free and axis-constrained segments in an oblique plane without changing the source points', () => {
  const plane = calibratePlane([{ x: .25, y: .3 }, { x: .7, y: .4 }, { x: .6, y: .8 }, { x: .2, y: .65 }], 1, .6);
  const a = imageFromPlane(plane, .15, .12);
  const b = imageFromPlane(plane, .55, .42);
  const x = projectPlaneSegment(plane, [a, b], 'x');
  const y = projectPlaneSegment(plane, [a, b], 'y');
  close(x.meters, .4);
  close(y.meters, .3);
  close(projectPlaneSegment(plane, [a, b]).meters, .5);
  close(x.coordinates[0].y, x.coordinates[1].y);
  close(y.coordinates[0].x, y.coordinates[1].x);
  assert.deepEqual(x.imagePoints[0], a);
  assert.notDeepEqual(x.imagePoints[1], b);
  assert.equal(projectPlaneSegment(plane, [a, a]), null);
});


test('camera range interpolates monotonically and excludes check points from both fits', () => {
  const anchors = [
    { point: 1.4, meters: 1.2 }, { point: 2.8, meters: 2.6 }, { point: 5, meters: 6.2 },
    { point: 3.9, meters: 4.7, source: 'measured', control: true }
  ];
  const sample = point => ({ xyz: [0, 0, point] });
  const shared = calibrateRanges(sample, anchors, 1);
  const curve = calibrateRangeCurve(shared);
  const estimate = value => estimateWithRangeCurve({ relative: value }, curve);
  assert.equal(curve.points.length, 3);
  assert.equal(shared.source, 'estimated');
  assert.equal(shared.segments[3].accepted, false);
  assert.equal(shared.factor, calibrateRanges(sample, anchors.slice(0, 3), 1).factor);
  assert.equal(estimate(3.9).rangeOutside, false);
  assert.ok(Math.abs(estimate(3.9).meters - 4.4) < 1e-10);
  assert.equal(estimate(1.4).meters, 1.2);
  assert.equal(estimate(5).meters, 6.2);
  assert.equal(estimate(6).rangeOutside, true);
  assert.ok(estimate(6).meters > 6.2);
  assert.equal(estimate(.5).rangeOutside, true);
  assert.ok(estimate(.5).meters > 0 && estimate(.5).meters < 1.2);
  assert.equal(estimate(0), null);
  const controlOnly = calibrateRanges(sample, anchors.slice(3), 1);
  assert.equal(controlOnly.factor, null);
  assert.equal(calibrateRangeCurve(controlOnly).issue, 'few-points');
});

test('curve requires depth separation and increasing meters, and prefers three measured points', () => {
  const points = [
    { point: 4, meters: 5, source: 'measured' },
    { point: 1, meters: 1, source: 'measured' },
    { point: 2, meters: 2.3, source: 'measured' },
    { point: 2.01, meters: 3.5, source: 'estimated' }
  ];
  const sample = point => ({ xyz: [0, 0, point] });
  const fit = references => calibrateRangeCurve(calibrateRanges(sample, references));
  assert.deepEqual(fit(points).points.map(point => point.index), [1, 2, 0]);
  assert.equal(fit(points).estimated, false);
  assert.deepEqual(fit(points.map(point => ({ ...point, source: 'estimated' }))).conflict, [2, 3]);
  const reversed = points.slice(0, 3);
  reversed[0] = { ...reversed[0], meters: 1.5 };
  assert.deepEqual(fit(reversed).conflict, [2, 0]);
  assert.equal(fit(points.slice(0, 2)).issue, 'few-points');
});

test('video geometry recovers separate depth layers without using monocular depth', async () => {
  const { reconstructScan } = await import('../module-src/vizualni-metr/scan-geometry.mjs');
  const width=180,height=112,f=120;
  let seed=13579;
  const patterns=Array.from({length:2},()=>Uint8Array.from({length:(width+40)*height},()=>{
    seed=(Math.imul(seed,1664525)+1013904223)|0;
    return seed>>>24;
  }));
  function view(index, position=index*.15) {
    const gray=Uint8Array.from({length:width*height},(_,i)=>{
      const x=i%width,y=Math.floor(i/width);
      const near=x+index*8<84;
      return patterns[near?0:1][y*(width+40)+x+index*(near?8:4)];
    });
    return {width,height,gray,depth:new Float32Array(gray.length).fill(.8),
      intrinsics:[f,0,width/2,0,f,height/2,0,0,1],extrinsics:[1,0,0,-position,0,1,0,0,0,0,1,0]};
  }
  const views=[0,1,2,3].map(index=>view(index));
  const result=reconstructScan(views);
  for (const [region,truth] of [[s=>s.x<59,2.25],[s=>s.x>103,4.5]]) {
    const recovered=result.samples.filter(region);
    assert.ok(recovered.length>80);
    assert.ok(recovered.filter(s=>Math.abs(s.xyz[2]-truth)<.09).length>.95*recovered.length);
  }
  assert.equal(reconstructScan(views.map((_,i)=>view(i,0))).samples.length,0);
  assert.equal(reconstructScan([view(0),view(1),view(1)]).samples.length,0);
  assert.equal(reconstructScan(views.map(v=>({...v,gray:new Uint8Array(v.gray.length)}))).samples.length,0);
});

test('3D scan measures known scale and rejects nonplanar or crossing area selections', async () => {
  const { scanArea, scanScale, closestScanSample } = await import('../module-src/vizualni-metr/scan-measure.mjs');
  const rectangle=[[0,0,4],[1.2,0,4],[1.2,.72,4],[0,.72,4]];
  assert.ok(Math.abs(scanArea(rectangle).squareMeters-.864)<1e-10);
  assert.equal(scanArea([rectangle[0],rectangle[2],rectangle[1],rectangle[3]]).issue,'outline');
  assert.equal(scanArea([...rectangle.slice(0,3),[0,.72,4.5]]).issue,'plane');
  assert.equal(scanScale(rectangle[0],rectangle[1],2.4),2);
  assert.equal(scanScale(rectangle[0],rectangle[0],1),null);
  const model={width:100,height:100,step:5,samples:[{x:50,y:50}]};
  assert.equal(closestScanSample(model,.505,.505),model.samples[0]);
  assert.equal(closestScanSample(model,.8,.9),null);
});

test('detailed scan keeps inference windows bounded and shares observations across all 50 frames', async () => {
  const { scanWindows, createScanFusion } = await import('../module-src/vizualni-metr/scan-fusion.mjs');
  const { scanCaptureSettings } = await import('../module-src/vizualni-metr/scan-capture.mjs');
  assert.deepEqual(scanCaptureSettings(2,50),{rate:2,limit:50,interval:500});
  assert.equal(scanCaptureSettings(0,50),null);
  assert.equal(scanCaptureSettings(2,51),null);
  const windows=scanWindows(50);
  assert.equal(windows[0][0],0);
  assert.equal(windows.at(-1)[1],50);
  assert.ok(windows.every(([start,end],i)=>end-start<=6 && (!i || windows[i-1][1]-start>=3)));
  function view(index, localOrigin, localScale) {
    return {width:180,height:120,index,scale:localScale,intrinsics:[160,0,90,0,160,60,0,0,1],
      extrinsics:[1,0,0,-(index-localOrigin)*localScale*.06,0,1,0,0,0,0,1,0]};
  }
  const reconstruct=([frame])=>{
    const f=frame.scale;
    return {step:4,samples:Array.from({length:9},(_,i)=>{
      const x=75+i%3*4,y=55+Math.floor(i/3)*4;
      return {x,y,support:2,tone:100,xyz:[(x-90)*f/80,(y-60)*f/80,2*f]};
    })};
  };
  const fusion=createScanFusion();
  for (const [start,end] of windows) {
    const localScale=start%4===0?1:1.55;
    const views=Array.from({length:end-start},(_,i)=>view(start+i,start,localScale));
    fusion.add(start,views,reconstruct);
  }
  const result=fusion.finish();
  assert.equal(result.views,50);
  assert.equal(result.skipped,0);
  assert.equal(result.imageSamples.length,9);
  assert.ok(result.triangles.length>70);
  assert.ok(result.samples.at(-1).xyz[0]>2.5);
  assert.ok(result.samples.every(point=>Math.abs(point.xyz[2]-2)<1e-8));
  assert.equal(result.imageSamples[0].x,75);
});

test('scan registers rotation and scale from shared views and leaves depth discontinuities open', async () => {
  const { registerScanWindow, scanTriangles } = await import('../module-src/vizualni-metr/scan-fusion.mjs');
  const view=(center,rows)=>({extrinsics:rows.flatMap(row=>[...row,-row.reduce((sum,n,i)=>sum+n*center[i],0)])});
  const identity=[[1,0,0],[0,1,0],[0,0,1]], rotation=[[0,1,0],[-1,0,0],[0,0,1]];
  const truth=([x,y,z])=>[3-2*y,4+2*x,5+2*z];
  const points=[[0,0,0],[1,.1,0],[2,.2,.1]];
  const transformation=registerScanWindow(points.map(point=>({local:view(point,identity),global:view(truth(point),rotation)})));
  assert.ok(transformation);
  const predicted=transformation.point([3,4,5]);
  assert.ok(Math.hypot(...predicted.map((n,i)=>n-truth([3,4,5])[i]))<1e-8);
  assert.equal(registerScanWindow(points.map(point=>({local:view(point,identity),global:view([0,0,0],identity)}))),null);
  const patch=[{x:0,y:0,xyz:[0,0,4]},{x:4,y:0,xyz:[.1,0,4]},
    {x:0,y:4,xyz:[0,.1,4]},{x:4,y:4,xyz:[.1,.1,8]}];
  assert.equal(scanTriangles(patch,4,[160,0,0,0,160,0,0,0,1]).length,0);
  assert.equal(scanTriangles(patch.slice(0,3),4,[160,0,0,0,160,0,0,0,1]).length,1);
});

test('only scale references contribute, and zoom and orbit stay fixed on the chosen origin', async () => {
  const { fitScanReferences, scanCoordinates } = await import('../module-src/vizualni-metr/scan-measure.mjs');
  const { scanProjection } = await import('../module-src/vizualni-metr/scan-display.mjs');
  const refs=[
    {id:1, raw:1, original:2, meters:2},
    {id:2, raw:2, original:4, meters:4},
    {id:3, raw:3, original:6, meters:15},
    {id:4, raw:4, original:8, meters:40, control:true}
  ];
  const fit=fitScanReferences(refs);
  assert.deepEqual(fit.accepted,[1,2]);
  assert.equal(fit.control,undefined);
  assert.ok(fit.conflict);
  assert.ok(Math.abs(fit.factor-2)<1e-12 && Math.abs(fit.photoFactor-1)<1e-12);
  assert.equal(fitScanReferences(refs.slice(1,3)).factor,null);
  assert.equal(fitScanReferences(refs.slice(-1)).factor,null);
  const origin=[.5,-.4,1.3];
  assert.deepEqual(scanCoordinates([1,-.9,2.3],origin,2).map(n=>Math.round(n)),[1,1,2]);
  const settings={width:400,height:300,origin,extent:5};
  const first=scanProjection({...settings,zoom:1,angle:0,pitch:.3});
  const rotated=scanProjection({...settings,zoom:2,angle:1.3,pitch:-.3});
  assert.deepEqual(first(origin),rotated(origin));
  assert.notDeepEqual(first([1,1,1]),rotated([1,1,1]));
});

test('live tracking keeps feature identities through translation and drops tracks when the scene disappears', async () => {
  const { createScanTracker } = await import('../module-src/vizualni-metr/scan-tracks.mjs');
  const width=110,height=84,stride=width+20;
  let hash=12345;
  const texture=Uint8Array.from({length:stride*height},()=>{
    hash=(Math.imul(hash,1664525)+1013904223)|0;
    return hash>>>24;
  });
  const image=shift=>({width,height,gray:Uint8Array.from({length:width*height},(_,i)=>
    texture[Math.floor(i/width)*stride+(i%width)+shift])});
  const tracker=createScanTracker(), first=tracker.add(image(0)), moved=tracker.add(image(4));
  assert.ok(first.added>40);
  assert.ok(moved.tracked>25);
  const old=new Map(first.points.map(p=>[p.id,p]));
  for (const point of moved.points.filter(point=>point.age===2)) {
    assert.ok(old.has(point.id));
    assert.ok(Math.abs((point.x-old.get(point.id).x)*width+4)<1.1);
  }
  const gone=tracker.add({width,height,gray:new Uint8Array(width*height)});
  assert.equal(gone.points.length,0);
  assert.equal(gone.lost,moved.points.length);
});

test('recorded camera translation moves projected cloud and occludes farther samples', async () => {
  const { projectScanPoints, scanFrameAt } = await import('../module-src/vizualni-metr/scan-replay.mjs');
  const { scanPly } = await import('../module-src/vizualni-metr/scan-export.mjs');
  const model={samples:[{xyz:[0,0,4],tone:100,support:3},{xyz:[0,0,2],tone:120,support:2}],triangles:[]};
  const camera={width:200,height:100,intrinsics:[100,0,100,0,100,50,0,0,1],
    extrinsics:[1,0,0,0,0,1,0,0,0,0,1,0],verified:true};
  const visible=projectScanPoints(model,camera);
  assert.equal(visible.length,1);
  assert.equal(visible[0].id,1);
  assert.equal(visible[0].x,.5);
  const moved={...camera,extrinsics:[1,0,0,-1,0,1,0,0,0,0,1,0]};
  assert.equal(projectScanPoints(model,moved).find(item=>item.id===1).x,.25);
  assert.equal(projectScanPoints(model,{...camera,verified:false}).length,0);
  const frames=[0,125,720].map(timeMs=>({timeMs}));
  assert.equal(scanFrameAt(frames,0),0);
  assert.equal(scanFrameAt(frames,719),1);
  assert.equal(scanFrameAt(frames,1000),2);
  assert.ok(scanPly(model,2).includes('0 0 8 100 100 100 3'));
});

test('scan fusion removes isolated points and preserves surviving observation IDs and camera metadata', async () => {
  const { createScanFusion } = await import('../module-src/vizualni-metr/scan-fusion.mjs');
  const views=[0,1,2].map(i=>({width:200,height:100,intrinsics:[100,0,100,0,100,50,0,0,1],
    extrinsics:[1,0,0,-i*.15,0,1,0,0,0,0,1,0]}));
  const fusion=createScanFusion();
  fusion.add(0,views,([first])=>{
    const i=first.sequenceIndex;
    const samples=Array.from({length:25},(_,j)=>{
      const x=76+4*(j%5),y=40+4*Math.floor(j/5);
      return {x,y,xyz:[(x-100)*.036-i*.15,(y-50)*.036,3.6],tone:120,support:2,viewIds:[0,1,2]};
    });
    samples.push({x:4,y:5,xyz:[4+i,6+i,9+i],tone:120,support:2,viewIds:[0,1,2]});
    return {samples,step:4};
  });
  const model=fusion.finish();
  assert.ok(model.pruned>=3);
  assert.ok(model.samples.every(sample=>sample.xyz[2]<4));
  assert.ok(model.observations.flatMap(frame=>frame.points).every(point=>point.id<model.samples.length));
  assert.equal(model.poses.length,3);
  assert.ok(model.poses.every(pose=>pose.verified));
  assert.ok(Math.abs(model.poses[2].position[0]-.30)<1e-8);
});

test('scan sensors synchronize raw readings, detect shake and bound relative gyro use', async () => {
  const {createScanSensors,isSensorShake,sensorOrientationCandidates}=await import('../module-src/vizualni-metr/scan-sensors.mjs');
  const host=new EventTarget();
  host.screen={orientation:{angle:0}};
  host.DeviceOrientationEvent={requestPermission:async()=>'denied'};
  host.DeviceMotionEvent={requestPermission:async()=>'granted'};
  let now=1000;
  const sensors=createScanSensors(host,()=>now);
  const emit=(type,data)=>{
    const event=Object.assign(new Event(type),data);
    Object.defineProperty(event,'timeStamp',{value:now});
    host.dispatchEvent(event);
  };
  await sensors.start();
  emit('deviceorientation',{alpha:0,beta:0,gamma:0});
  const motion={rotationRate:{alpha:180,beta:0,gamma:0},acceleration:{x:9,y:0,z:0},
    accelerationIncludingGravity:{x:9,y:0,z:9.8},interval:100};
  emit('devicemotion',motion);
  const first=sensors.sample(now);
  assert.equal(first.orientationIndex,null);
  assert.ok(isSensorShake(first));
  now+=100;
  emit('devicemotion',motion);
  const second=sensors.sample(now);
  const [prior]=sensorOrientationCandidates(first,second,view().extrinsics);
  assert.equal(prior.source,'gyroscope');
  close(prior.rotation[1],-Math.sin(Math.PI/10));
  assert.equal(second.motionIndex,1);
  assert.equal(sensors.sample(now+201),null);
  const data=sensors.snapshot(1010);
  assert.deepEqual(data.permissions,{orientation:'denied',motion:'granted'});
  assert.deepEqual(data.orientation,[]);
  assert.deepEqual(data.motion.map(entry=>entry.timeMs),[-10,90]);
  assert.deepEqual(data.motion[0].includingGravity,[9,0,9.8]);
  sensors.stop();
  now+=50;
  emit('devicemotion',motion);
  assert.equal(sensors.snapshot(1010).motion.length,2);
  await sensors.start();
  emit('devicemotion',motion);
  assert.deepEqual(sensorOrientationCandidates(second,sensors.sample(now),view().extrinsics),[]);
});

test('scan uses a verified sensor rotation while retaining the visually estimated camera position', async () => {
  const {aidScanViews}=await import('../module-src/vizualni-metr/scan-geometry.mjs');
  const {cameraCenter}=await import('../module-src/vizualni-metr/geometry.mjs');
  const width=320,height=240;
  const intrinsics=[220,0,160,0,220,120,0,0,1];
  const points=[-1.6,-.8,0,.8,1.6].flatMap(x=>[-1.2,-.6,0,.6,1.2].map(y=>[x,y,4+x*y*.1]));
  const tracks=offset=>points.map(([x,y,z],id)=>({id,x:(160+220*(x-offset)/z)/width,y:(120+220*y/z)/height}));
  const sensor={screenAngle:0,orientation:[1,0,0,0,1,0,0,0,1],absolute:false};
  const reference={width,height,intrinsics,gray:new Uint8Array(width*height),extrinsics:view().extrinsics,tracks:tracks(0),sensor};
  const c=Math.cos(.055),s=Math.sin(.055);
  const target={...reference,extrinsics:[c,-s,0,-.5*c,s,c,0,-.5*s,0,0,1,0],tracks:tracks(.5)};
  const [,refined]=aidScanViews([reference,target]);
  assert.equal(refined.sensorRotation.source,'deviceorientation');
  assert.ok(refined.sensorRotation.medianErrorBeforePx>1);
  assert.ok(refined.sensorRotation.medianErrorAfterPx<1e-8);
  cameraCenter(refined).forEach((value,i)=>close(value,cameraCenter(target)[i]));
  const wrong={...target,sensor:{...sensor,orientation:[-1,0,0,0,-1,0,0,0,1]}};
  assert.equal(aidScanViews([reference,wrong])[1],wrong);
});

test('scan ZIP links each camera frame to its original sensor readings and records applied rotation corrections', async () => {
  const {scanExportEntries}=await import('../module-src/vizualni-metr/scan-export.mjs');
  const image={width:4,height:3,toBlob:resolve=>resolve(new Blob(['test']))};
  const sensor={orientationIndex:0,motionIndex:0,screenAngle:90};
  const pose={position:[0,0,0],extrinsics:view().extrinsics,sensorRotation:{source:'gyroscope'}};
  const raw={orientation:[{timeMs:-4,angles:[12,50,-2]}],motion:[{timeMs:-1,rate:[0,0,0]}]};
  const entries=await scanExportEntries({
    sequence:[{index:0,timeMs:0,source:'camera',image,decision:'accept',geometryIndex:0,sensor}],
    poses:new Map([[0,pose]]),observations:new Map(),references:[],sensors:raw
  });
  const read=name=>JSON.parse(new TextDecoder().decode(entries[name]));
  const manifest=read('prulet.json');
  assert.equal(manifest.sensorTelemetry,'senzory.json');
  assert.deepEqual(manifest.frames[0].sensor,sensor);
  assert.deepEqual(manifest.frames[0].pose.sensorRotation,pose.sensorRotation);
  assert.deepEqual(read(manifest.sensorTelemetry).motion,raw.motion);
});

test('restored sensor samples keep their export indices and never provide a rotation across recording segments', async () => {
  const {createScanSensors,sensorOrientationCandidates}=await import('../module-src/vizualni-metr/scan-sensors.mjs');
  const host=new EventTarget();
  host.DeviceOrientationEvent={};
  let now=1000;
  const sensors=createScanSensors(host,()=>now);
  const orient=alpha=>{
    const event=Object.assign(new Event('deviceorientation'),{alpha,beta:30,gamma:1});
    Object.defineProperty(event,'timeStamp',{value:now});
    host.dispatchEvent(event);
  };
  await sensors.start();
  orient(10);
  const before=sensors.sample(now);
  const raw=sensors.snapshot(990);
  sensors.restore(raw,500,before.segment);
  assert.equal(sensors.sample(511),null);
  await sensors.start();
  now=1500;
  orient(12);
  const after=sensors.sample(now);
  assert.equal(after.orientationIndex,1);
  assert.deepEqual(sensorOrientationCandidates(before,after,view().extrinsics),[]);
  assert.deepEqual(sensors.snapshot(500).orientation.map(row=>[row.timeMs,row.segment]),[[10,1],[1000,2]]);
});

test('fusion resumes a structured-cloned checkpoint with the same trajectory, observations and mesh', async () => {
  const {createScanFusion}=await import('../module-src/vizualni-metr/scan-fusion.mjs');
  const views=Array.from({length:6},(_,i)=>view(i*.10));
  const synthetic=([anchor])=>{
    const samples=Array.from({length:25},(_,id)=>({
      xyz:[(id%5-2)*.045+anchor.extrinsics[3],(Math.floor(id/5)-2)*.045,3], x:(id%5+1)*.12,y:(Math.floor(id/5)+1)*.12,
      support:3,trackId:id,viewIds:[0,1,2],tone:120
    }));
    return {samples,step:4};
  };
  const continuous=createScanFusion();
  continuous.add(0,views.slice(0,5),synthetic);
  const resumed=createScanFusion(structuredClone(continuous.checkpoint()));
  continuous.add(2,views.slice(2),synthetic);
  resumed.add(2,views.slice(2),synthetic);
  const expected=continuous.finish();
  assert.ok(expected.samples.length>3);
  assert.deepEqual(resumed.finish(),expected);
});

test('detail alignment uses three original cameras and rejects a conflicting anchor', async () => {
  const {detailRegistration}=await import('../module-src/vizualni-metr/scan-detail.mjs');
  const pose=position=>({position,extrinsics:[1,0,0,-position[0],0,1,0,-position[1],0,0,1,-position[2]]});
  const region={center:[0,0,2],half:1};
  const anchors=[[0,0,0],[.5,0,0],[0,.4,0]].map(pose);
  const local=[[2,0,0],[3,0,0],[2,.8,0]].map(pose);
  const valid=detailRegistration(local,anchors,region);
  assert.ok(valid);
  valid.point([3,0,4]).forEach((value,i)=>assert.ok(Math.abs(value-[.5,0,2][i])<1e-8));
  assert.equal(detailRegistration([local[0],local[1],pose([1,-.8,0])],anchors,region),null);
  assert.equal(detailRegistration(local.slice(0,2),anchors,region),null);
});

test('accepting a detail only replaces supported geometry inside its region', async () => {
  const {mergeScanDetail}=await import('../module-src/vizualni-metr/scan-detail.mjs');
  const point=xyz=>({xyz});
  const model={samples:[[0,0,0],[.15,0,0],[.15,.15,0],[2,0,0],[2,.2,0],[2,.2,.2],[0,.7,0]].map(point),
    triangles:[[0,1,2],[3,4,5]],imageSamples:[{id:0,x:1,y:2},{id:3,x:2,y:3}],
    observations:[{index:4,points:[{id:0},{id:3}]}]};
  const samples=Array.from({length:27},(_,i)=>point([i%3*.065,Math.floor(i/3)%3*.065,.012+Math.floor(i/9)*.01]));
  const detail={aligned:true,samples,triangles:Array.from({length:9},(_,i)=>[i*3,i*3+1,i*3+2]),texturePoses:[]};
  const after=mergeScanDetail(model,detail,{center:[0,0,0],half:.9});
  assert.ok(after);
  assert.equal(model.samples.length,7);
  assert.ok(after.samples.includes(model.samples[3]));
  assert.ok(after.samples.includes(model.samples[6]));
  assert.ok(!after.samples.includes(model.samples[0]));
  assert.equal(after.imageSamples.length,1);
  assert.equal(after.samples[after.imageSamples[0].id],model.samples[3]);
  assert.equal(mergeScanDetail(model,{...detail,aligned:false},{center:[0,0,0],half:.9}),null);
});

test('region selection picks the frontmost surface within a triangle', async () => {
  const {pointOnScan}=await import('../module-src/vizualni-metr/scan-detail.mjs');
  const screenPoints=[[0,0,3],[10,0,3],[0,10,3],[0,0,1],[10,0,1],[0,10,1]];
  const meshPoints=screenPoints.map(xyz=>({xyz}));
  const hit=pointOnScan(2,2,{faces:[[0,1,2],[3,4,5]],screenPoints,meshPoints,rendered:[]});
  assert.deepEqual(hit,[2,2,1]);
});

test('coverage suggests an interior gap and a locally weak patch using the existing mesh',async()=>{
  const {scanCoverageHints}=await import('../module-src/vizualni-metr/scan-coverage.mjs');
  const poses=[0,1,2].map(index=>({index,verified:true,width:240,height:240,
    intrinsics:[240,0,120,0,240,120,0,0,1],
    extrinsics:[1,0,0,-index*.01,0,1,0,0,0,0,1,0]}));
  const records=poses.map(({index})=>({geometryIndex:index,image:true}));
  const samples=[],triangles=[];
  const id=(x,y)=>y*21+x;
  for(let y=0;y<=20;y++)for(let x=0;x<=20;x++){
    samples.push({xyz:[(x/20-.5)*4,(y/20-.5)*4,4],
      observations:x>=4&&x<=7&&y>=4&&y<=7?1:3});
  }
  for(let y=1;y<19;y++)for(let x=1;x<19;x++){
    if(x>=11&&x<14&&y>=11&&y<14)continue;
    triangles.push([id(x,y),id(x+1,y),id(x+1,y+1)],[id(x,y),id(x+1,y+1),id(x,y+1)]);
  }
  const model={samples,triangles,poses};
  const proposed=scanCoverageHints(model,records,6);
  assert.deepEqual(proposed.map(({kind})=>kind),['gap','weak']);
  assert.ok(proposed[0].center[0]>0 && proposed[0].center[1]>0);
  assert.ok(proposed[1].center[0]<0 && proposed[1].center[1]<0);
  const legacy={...model,samples:samples.map(({xyz})=>({xyz}))};
  assert.deepEqual(scanCoverageHints(legacy,records,6).map(({kind})=>kind),['gap']);
  assert.deepEqual(scanCoverageHints(model,records.slice(0,2),6),[]);
});

test('scan preview draws points when its face budget omits the corresponding triangles',async()=>{
  const {paintScan}=await import('../module-src/vizualni-metr/scan-display.mjs');
  const samples=[],triangles=[];
  const faceCount=3402;
  for(let i=0;i<faceCount;i++){
    const start=samples.length;
    for(const xyz of [[-.5,-.5,0],[.5,-.5,0],[.5,.5,0]]) samples.push({xyz,tone:120});
    triangles.push([start,start+1,start+2]);
  }
  // Also keep the points from an edge-on face selected for drawing.
  samples[2].xyz=[0,-.5,0];
  const calls={points:0,faces:0};
  const context={
    setTransform(){},fillRect(...args){if(args[2]===2.5)calls.points++;},
    beginPath(){},moveTo(){},lineTo(){},closePath(){},stroke(){},fill(){calls.faces++;},
    save(){},restore(){},setLineDash(){}
  };
  const canvas={clientWidth:400,clientHeight:400,getContext:()=>context};
  const previousWindow=globalThis.window;
  globalThis.window={devicePixelRatio:1};
  try {
    const projection=paintScan(canvas,{model:{samples,triangles},bounds:{extent:2},
      selected:[],references:[],angle:0,pitch:0,zoom:1,origin:[0,0,0],layer:'mesh',shown:'model',mode:'length'});
    assert.equal(calls.faces,faceCount/2-1);
    assert.equal(calls.points,(faceCount/2+1)*3);
    assert.equal(projection.faces.length,faceCount);
    assert.equal(projection.rendered.length,samples.length);
  } finally {
    if(previousWindow===undefined)delete globalThis.window;
    else globalThis.window=previousWindow;
  }
});

test('scan recovery runs for lost pose coverage and cannot replace a healthier reconstruction',async()=>{
  const {preferRecoveredScan,shouldRecoverScan}=await import('../module-src/vizualni-metr/scan-recovery.mjs');
  const model=(points,poses)=>({samples:new Array(points),poses:Array.from({length:poses},()=>({verified:true}))});
  assert.equal(shouldRecoverScan(model(8,1),16),true);
  assert.equal(shouldRecoverScan(model(920,3),16),true);
  assert.equal(shouldRecoverScan(model(920,12),16),false);
  assert.equal(preferRecoveredScan(model(8,1),model(450,15)),true);
  assert.equal(preferRecoveredScan(model(920,12),model(450,9)),false);
  assert.equal(preferRecoveredScan(model(920,12),model(450,14)),false);
  assert.equal(preferRecoveredScan(null,model(50,2)),false);
});
