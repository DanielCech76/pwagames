import test from 'node:test';
import assert from 'node:assert/strict';
import { contain, depthPoint, meterEstimate, seriesPoint, triangulate } from '../module-src/vizualni-metr/geometry.mjs';
import { imageBox, initialView, zoomAt } from '../module-src/vizualni-metr/viewport.mjs';
import { exportEntries } from '../module-src/vizualni-metr/export.mjs';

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
