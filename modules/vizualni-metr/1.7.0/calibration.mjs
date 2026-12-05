import { edgeReferenceQuality } from './edge-depth.mjs';
import { depthPoint, distance, referenceQuality, triangulate } from './geometry.mjs';

const tolerance = .2;
const midpoint = (a, b) => a.map((value, i) => (value + b[i]) / 2);
const close = (a, b) => Math.max(a, b) / Math.min(a, b) <= 1 + tolerance;

function manualPoint(views, segment, pointIndex) {
  const first = segment.points[pointIndex];
  const rays = views.slice(1).map((view, i) => {
    const pair = segment.matches[i];
    return pair?.length === 2 ? triangulate(views[0], first, view, pair[pointIndex]) : null;
  });
  const expected = segment.matches.filter(pair => pair?.length === 2).length;
  const valid = rays.filter(Boolean);
  if (!valid.length || valid.length !== expected) return null;
  if (valid.length === 2 && distance(valid[0], valid[1]) > tolerance * distance(valid[0])) return null;
  return valid.length === 2 ? midpoint(...valid) : valid[0];
}

export function combineScales(segments) {
  const candidates = segments.filter(segment => Number.isFinite(segment.factor) && segment.factor > 0);
  const sorted = candidates.map(segment => segment.factor).sort((a, b) => a - b);
  if (!sorted.length) return { factor: null, segments, issue: 'unavailable' };
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : Math.sqrt(sorted[middle - 1] * sorted[middle]);
  const accepted = candidates.filter(segment => close(segment.factor, median));
  if (accepted.length <= candidates.length / 2 ||
      !close(Math.min(...accepted.map(item => item.factor)), Math.max(...accepted.map(item => item.factor)))) {
    return { factor: null, segments, issue: 'disagreement' };
  }
  const factor = accepted.reduce((sum, segment) => sum + segment.factor, 0) / accepted.length;
  return { factor, issue: null, segments: segments.map(segment => ({
    ...segment,
    accepted: accepted.includes(segment),
    deviation: segment.factor ? factor / segment.factor - 1 : null
  })) };
}

export function calibrateSegments(views, references) {
  if (!views?.length || !references.length) return null;
  const first = views[0];
  return combineScales(references.map((segment, index) => {
    const details = { index, meters: segment.meters };
    if (views.length === 1) {
      const quality = segment.surfaceSide ?
        edgeReferenceQuality(first, segment.points, segment.surfaceSide) :
        referenceQuality(point => depthPoint(first, point), segment.points, first);
      return quality.length ? { ...details, factor: segment.meters / quality.length, spread: quality.spread, uncertain: Boolean(quality.uncertain) } :
        { ...details, issue: quality.issue, pointIndex: quality.pointIndex, spread: quality.spread };
    }
    const a = manualPoint(views, segment, 0), b = manualPoint(views, segment, 1);
    const length = a && b ? distance(a, b) : 0;
    return length > 0 ? { ...details, factor: segment.meters / length } : { ...details, issue: 'matches' };
  }));
}

export function calibratedEstimate(sample, points, calibration) {
  const values = points.map(sample);
  if (values.some(value => !value)) return null;
  const relative = distance(values[0].xyz, values[1]?.xyz);
  const meters = calibration?.factor ? relative * calibration.factor : null;
  return { relative, meters, edge: values.some(value => value.edge),
    scaleIssue: calibration?.issue ?? null };
}
