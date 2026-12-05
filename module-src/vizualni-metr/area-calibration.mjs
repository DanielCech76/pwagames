import { depthPoint } from './geometry.mjs';
import { rectangleCameraDistance } from './plane.mjs';

// Compare multiplicative scale estimates. A cluster must include a majority of
// the eligible observations, and any two in that cluster must agree within 18%.
const agreement = 1.18;

export function compareArea(reference, view, manual, manualEnabled) {
  if (!view) return { pose: null, factor: null, issue: 'waiting' };
  const { points, calibration } = reference;
  const pose = rectangleCameraDistance(points, calibration.widthMeters, calibration.heightMeters, view, reference.orientationLocked);
  if (!pose) return { pose: null, factor: null, issue: 'pose' };
  const center = depthPoint(view, pose.point);
  const relative = center ? Math.hypot(...center.xyz) : null;
  const manualMeters = relative && manual?.factor ? relative * manual.factor : null;
  const differenceMeters = manualMeters == null ? null : Math.abs(pose.meters - manualMeters);
  const conflict = Boolean(manualEnabled && manualMeters && differenceMeters >= .15 && differenceMeters / manualMeters >= .20);
  const shortestSide = Math.min(...points.map((point, i) => {
    const next = points[(i + 1) % points.length];
    return Math.hypot((point.x - next.x) * view.width, (point.y - next.y) * view.height);
  }));
  const weight = Math.min(1, shortestSide / 45) / (1 + pose.rmsErrorPixels) * (center?.scaleRisk ? .5 : 1);
  return { pose, point: pose.point, relative, perspectiveMeters: pose.meters, manualMeters, differenceMeters,
    manualEnabled: Boolean(manualEnabled && manual?.factor), conflict, weight,
    factor: relative ? pose.meters / relative : null,
    issue: conflict ? 'manual' : !relative ? 'depth' : center.edge ? 'edge' : null };
}

export function fitAreas(areas) {
  const valid = areas.filter(area => area.enabled && !area.issue && area.factor > 0 && area.weight > 0)
    .sort((a, b) => a.factor - b.factor);
  let group = [], tied = false;
  for (const [i, first] of valid.entries()) {
    const cluster = valid.slice(i).filter(area => area.factor / first.factor <= agreement);
    if (cluster.length > group.length) {
      group = cluster;
      tied = false;
    } else if (cluster.length === group.length) tied = true;
  }
  const disagreement = valid.length > 1 && (tied || group.length <= valid.length / 2);
  const accepted = new Set(disagreement ? [] : group.map(area => area.id));
  const weight = group.reduce((sum, area) => sum + area.weight, 0);
  const factor = accepted.size ? Math.exp(group.reduce((sum, area) => sum + area.weight * Math.log(area.factor), 0) / weight) : null;
  return { factor, disagreement, used: accepted.size, areas: areas.map(area => ({ ...area, accepted: accepted.has(area.id),
    issue: !area.enabled ? 'disabled' : area.issue ?? (accepted.has(area.id) ? null : 'disagreement') })) };
}
