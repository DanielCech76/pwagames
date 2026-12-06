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
      index, meters: reference.meters, source: reference.source === 'measured' ? 'measured' : 'estimated', raw: valid ? raw : null,
      automaticMeters: valid && automaticFactor ? raw * automaticFactor : null,
      factor,
      issue: factor ? null : valid ? 'range' : 'depth',
      edge: Boolean(point?.edge)
    };
  });
  const measured = inputs.filter(item => item.factor && item.source === 'measured');
  const useMeasured = measured.length > 0;
  const sorted = (useMeasured ? measured : inputs).map(item => item.factor).filter(Boolean).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  // A geometric midpoint balances multiplicative scale differences. The
  // median keeps a single extreme input from dominating larger point sets.
  const factor = !sorted.length ? null : sorted.length % 2 ? sorted[mid] :
    Math.exp((Math.log(sorted[mid - 1]) + Math.log(sorted[mid])) / 2);
  const segments = inputs.map(item => {
    const calibratedMeters = item.factor && factor ? item.raw * factor : null;
    const deviation = calibratedMeters != null ? calibratedMeters / item.meters - 1 : null;
    return { ...item, accepted: Boolean(item.factor && factor && (!useMeasured || item.source === 'measured')),
      issue: item.issue ?? (useMeasured && item.source !== 'measured' ? 'measured-priority' : null), calibratedMeters, deviation,
      highDeviation: deviation != null && Math.abs(deviation) > deviationWarning };
  });
  const largestDeviation = segments.reduce((max, item) => Math.max(max, item.accepted ? Math.abs(item.deviation ?? 0) : 0), 0);
  return { factor, source: useMeasured ? 'measured' : 'estimated', segments, largestDeviation: factor ? largestDeviation : null,
    uncertain: Boolean(factor && (sorted.length < 2 || segments.some(item => item.accepted && (item.highDeviation || item.edge) ||
      item.issue && item.issue !== 'measured-priority' && (!useMeasured || item.source === 'measured')))),
    issue: factor ? null : 'unavailable' };
}

export function estimateWithRanges(estimate, range) {
  if (!estimate || !range?.factor) return null;
  const meters = estimate.relative * range.factor;
  return Number.isFinite(meters) ? { ...estimate, meters, scaleIssue: null, rangeUncertain: range.uncertain } : null;
}
