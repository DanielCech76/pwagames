import { distance } from './geometry.mjs';
import { polygonArea } from './plane.mjs';

const sub = (a,b) => a.map((n,i) => n-b[i]);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a.reduce((sum,n,i) => sum+n*b[i],0);
const normalized = vector => {
  const size=Math.hypot(...vector);
  return size>0 ? vector.map(n=>n/size) : null;
};

export function scanArea(points) {
  if (points.length<3) return null;
  const origin=points[0], offsets=points.map(point=>sub(point,origin));
  const longest=offsets.reduce((a,b)=>Math.hypot(...a)>Math.hypot(...b)?a:b);
  const x=normalized(longest);
  if (!x) return {issue:'outline'};
  const normals=offsets.map(point=>cross(x,point));
  const widest=normals.reduce((a,b)=>Math.hypot(...a)>Math.hypot(...b)?a:b);
  const normal=normalized(widest);
  if (!normal) return {issue:'outline'};
  const span=Math.hypot(...longest);
  if (offsets.some(point=>Math.abs(dot(point,normal))>.035*span)) return {issue:'plane'};
  const y=cross(normal,x);
  return polygonArea(offsets.map(point=>({x:dot(point,x),y:dot(point,y)})));
}

export function scanScale(a,b,meters) {
  if (!(meters>0 && Number.isFinite(meters)) || !a || !b) return null;
  const span=distance(a,b);
  return span>0 && Number.isFinite(meters/span) ? meters/span : null;
}

export function closestScanSample(model,x,y) {
  const xPixel=x*model.width-.5, yPixel=y*model.height-.5;
  let best=null, nearest=(model.step*1.45)**2;
  for (const sample of model.samples) {
    const square=(sample.x-xPixel)**2+(sample.y-yPixel)**2;
    if (square>=nearest) continue;
    nearest=square;
    best=sample;
  }
  return best;
}
