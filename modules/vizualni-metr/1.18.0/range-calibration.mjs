import { distance } from './geometry.mjs';

const deviationWarning = .1;

export function calibrateRanges(sample, references, automaticFactor) {
  if (!sample || !references.length) return null;
  const inputs = references.map((reference, index) => {
    const point = sample(reference.point);
    const raw = point ? distance(point.xyz) : null;
    const valid = raw > 0 && Number.isFinite(raw);
    const ratio = valid ? reference.meters / raw : null;
    const factor = ratio > 0 && Number.isFinite(ratio) ? ratio : null;
    return {
      index, meters: reference.meters, control: reference.control === true, source: reference.source === 'measured' ? 'measured' : 'estimated', raw: valid ? raw : null,
      automaticMeters: valid && automaticFactor ? raw * automaticFactor : null,
      factor,
      issue: factor ? null : valid ? 'range' : 'depth',
      edge: Boolean(point?.edge)
    };
  });
  const measured = inputs.filter(item => !item.control && item.factor && item.source === 'measured');
  const useMeasured = measured.length > 0;
  const sorted = (useMeasured ? measured : inputs.filter(item => !item.control)).map(item => item.factor).filter(Boolean).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  // A geometric midpoint balances multiplicative scale differences. The
  // median keeps a single extreme input from dominating larger point sets.
  const factor = !sorted.length ? null : sorted.length % 2 ? sorted[mid] :
    Math.exp((Math.log(sorted[mid - 1]) + Math.log(sorted[mid])) / 2);
  const segments = inputs.map(item => {
    const calibratedMeters = item.factor && factor ? item.raw * factor : null;
    const deviation = calibratedMeters != null ? calibratedMeters / item.meters - 1 : null;
    return { ...item, accepted: Boolean(!item.control && item.factor && factor && (!useMeasured || item.source === 'measured')),
      issue: item.issue ?? (item.control ? null : useMeasured && item.source !== 'measured' ? 'measured-priority' : null), calibratedMeters, deviation,
      highDeviation: deviation != null && Math.abs(deviation) > deviationWarning };
  });
  const largestDeviation = segments.reduce((max, item) => Math.max(max, item.accepted ? Math.abs(item.deviation ?? 0) : 0), 0);
  return { factor, source: useMeasured ? 'measured' : 'estimated', segments, largestDeviation: factor ? largestDeviation : null,
    uncertain: Boolean(factor && (sorted.length < 2 || segments.some(item => !item.control && (item.accepted && (item.highDeviation || item.edge) ||
      item.issue && item.issue !== 'measured-priority' && (!useMeasured || item.source === 'measured'))))),
    issue: factor ? null : 'unavailable' };
}

export function estimateWithRanges(estimate, range) {
  if (!estimate || !range?.factor) return null;
  const meters = estimate.relative * range.factor;
  return Number.isFinite(meters) ? { ...estimate, meters, scaleIssue: null, rangeUncertain: range.uncertain } : null;
}

const minimumCurvePoints = 3;
const minimumDepthSeparation = .02;

export function calibrateRangeCurve(range) {
  const valid = range?.segments.filter(point => !point.control && point.factor) ?? [];
  const measured = valid.filter(point => point.source === 'measured');
  const points = (measured.length >= minimumCurvePoints ? measured : valid).slice().sort((a, b) => a.raw - b.raw);
  if (points.length < minimumCurvePoints) return { points: [], issue: 'few-points' };
  const problem = points.findIndex((point, index) => {
    const previous = points[index - 1];
    return previous && ((point.raw - previous.raw) / point.raw < minimumDepthSeparation || point.meters <= previous.meters);
  });
  if (problem >= 0) return { points: [], issue: 'conflict', conflict: points.slice(problem - 1, problem + 1).map(point => point.index) };
  return { points, issue: null, estimated: points.some(point => point.source === 'estimated'),
    uncertain: points.some(point => point.edge) };
}

export function estimateWithRangeCurve(estimate, curve) {
  if (!curve?.points.length || !(estimate?.relative > 0) || !Number.isFinite(estimate.relative)) return null;
  const raw = estimate.relative;
  const first = curve.points[0], last = curve.points.at(-1);
  const outside = raw < first.raw || raw > last.raw;
  let meters;
  if (outside) {
    // Continue with the nearest endpoint's scale so the correction stays positive and continuous.
    const endpoint = raw < first.raw ? first : last;
    meters = raw * endpoint.factor;
  } else {
    const index = curve.points.findIndex(point => point.raw >= raw);
    if (index === 0) meters = first.meters;
    else {
      const left = curve.points[index - 1], right = curve.points[index];
      meters = left.meters + (right.meters - left.meters) * ((raw - left.raw) / (right.raw - left.raw));
    }
  }
  return Number.isFinite(meters) ? { ...estimate, meters, scaleIssue: null,
    rangeCurve: true, rangeOutside: outside, rangeUncertain: curve.uncertain } : null;
}
