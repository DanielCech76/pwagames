import test from 'node:test';
import assert from 'node:assert/strict';
import { contain, depthPoint, meterEstimate, seriesPoint, triangulate } from '../module-src/vizualni-metr/geometry.mjs';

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
