import { combineScales } from './calibration.mjs';
import { distance } from './geometry.mjs';

export function calibrateRanges(sample, references, automaticFactor) {
  if (!sample || !references.length) return null;
  const inputs = references.map((reference, index) => {
    const point = sample(reference.point);
    const raw = point ? distance(point.xyz) : null;
    const valid = raw > 0 && Number.isFinite(raw);
    return {
      index, meters: reference.meters, raw: valid ? raw : null,
      automaticMeters: valid && automaticFactor ? raw * automaticFactor : null,
      factor: valid ? reference.meters / raw : null,
      issue: valid ? null : 'depth',
      edge: Boolean(point?.edge)
    };
  });
  const result = combineScales(inputs);
  return { ...result, segments: result.segments.map(item => ({
    ...item, calibratedMeters: item.raw && result.factor ? item.raw * result.factor : null
  })) };
}

export function estimateWithRanges(estimate, range) {
  if (!estimate || !range?.factor) return null;
  const meters = estimate.relative * range.factor;
  return Number.isFinite(meters) ? { ...estimate, meters, scaleIssue: null } : null;
}
