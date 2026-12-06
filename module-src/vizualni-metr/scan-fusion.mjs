import { cameraCenter, distance, toCamera, toWorldDirection } from './geometry.mjs';

export const scanWindowSize = 6;
const axes = [[1,0,0],[0,1,0],[0,0,1]];
const add = (a,b) => a.map((v,i)=>v+b[i]);
const sub = (a,b) => a.map((v,i)=>v-b[i]);
const mul = (a,s) => a.map(v=>v*s);
const dot = (a,b) => a.reduce((sum,v,i)=>sum+v*b[i],0);
const rotate = (columns,v) => columns.reduce((result,column,i)=>add(result,mul(column,v[i])),[0,0,0]);
const median = values => {
  const sorted=values.slice().sort((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
};

export function scanWindows(length) {
  const windows=[];
  // Four shared views leave two for recovery if an intervening window cannot be registered.
  for (let start=0;start+2<length;start+=2) {
    const end=Math.min(start+scanWindowSize,length);
    windows.push([start,end]);
    if (end===length) break;
  }
  return windows;
}

function viewRotation(view) {
  return [0,4,8].map(i=>Array.from(view.extrinsics.slice(i,i+3)));
}

export function transformView(view, transform) {
  const center=transform.point(cameraCenter(view));
  const rows=viewRotation(view).map(row=>rotate(transform.rotation,row));
  return {extrinsics:rows.flatMap(row=>[...row,-dot(row,center)]),position:center,
    intrinsics:Array.from(view.intrinsics??[]),width:view.width,height:view.height,
    ...(view.sensorRotation?{sensorRotation:view.sensorRotation}:{})};
}

function usable(view) {
  if (!view?.extrinsics || view.extrinsics.length!==12 || !Array.from(view.extrinsics).every(Number.isFinite)) return false;
  const rows=viewRotation(view);
  return rows.every((row,i)=>Math.abs(dot(row,row)-1)<.08 && rows.slice(i+1).every(other=>Math.abs(dot(row,other))<.08));
}

export function registerScanWindow(pairs) {
  pairs=pairs.filter(({local,global})=>usable(local)&&usable(global));
  if (pairs.length<2) return null;
  const positions=pairs.map(({local,global})=>({a:cameraCenter(local),b:cameraCenter(global)}));
  const differences=positions.flatMap(({a,b},i)=>positions.slice(i+1).map(next=>[sub(next.a,a),sub(next.b,b)]));
  const longestA=Math.max(...differences.map(([da])=>Math.hypot(...da)));
  const longestB=Math.max(...differences.map(([,db])=>Math.hypot(...db)));
  if (!(longestA>1e-6 && longestB>1e-6)) return null;
  const baselines=differences.filter(([a,b])=>Math.hypot(...a)>.24*longestA && Math.hypot(...b)>.24*longestB);
  let best=null;
  for (const {local,global} of pairs) {
    const translation=toCamera(local,[0,0,0]);
    const rotation=axes.map(axis=>toWorldDirection(global,sub(toCamera(local,axis),translation)));
    const scales=baselines.map(([a,b])=>dot(rotate(rotation,a),b)/dot(a,a)).filter(scale=>scale>0);
    if (!scales.length || scales.length<.7*baselines.length) continue;
    const scale=median(scales);
    if (!Number.isFinite(scale)) continue;
    const shifts=positions.map(({a,b})=>sub(b,mul(rotate(rotation,a),scale)));
    const shift=axes.map((_,i)=>median(shifts.map(value=>value[i])));
    const point=value=>add(mul(rotate(rotation,value),scale),shift);
    const positionError=Math.max(...positions.map(({a,b})=>distance(point(a),b)))/longestB;
    const orientationError=Math.max(...pairs.map(({local,global})=>Math.max(...axes.map(axis=>
      distance(rotate(rotation,toWorldDirection(local,axis)),toWorldDirection(global,axis))))));
    const error=positionError+orientationError;
    if (positionError>.21 || orientationError>.19 || !Number.isFinite(error)) continue;
    if (!best || error<best.error) best={rotation,point,error,scale};
  }
  return best;
}

function anchorTransform(view) {
  const zero=toCamera(view,[0,0,0]);
  return {rotation:axes.map(axis=>sub(toCamera(view,axis),zero)),point:point=>toCamera(view,point)};
}

export function scanTriangles(samples,step,intrinsics) {
  if (!(step>0)) return [];
  const byPixel=new Map(samples.flatMap((point,index)=>point.trackId==null?[[point.x+','+point.y,index]]:[]));
  const triangles=[];
  const focal=Math.min(intrinsics[0],intrinsics[4]);
  for (const [a,{x,y,trackId}] of samples.entries()) {
    if (trackId!=null) continue;
    const b=byPixel.get((x+step)+','+y);
    const c=byPixel.get(x+','+(y+step));
    const d=byPixel.get((x+step)+','+(y+step));
    // Require neighboring verified samples and a short edge in 3D before covering a cell.
    const options=d===undefined ? [[a,b,c]] : [[a,b,d],[a,d,c]];
    for (const triangle of options) {
      if (triangle.some(index=>index===undefined)) continue;
      const points=triangle.map(index=>samples[index].xyz);
      const near=Math.min(...points.map(point=>point[2]));
      const edgeLimit=3.0*near*step/focal;
      const edges=points.map((point,i)=>distance(point,points[(i+1)%3]));
      if (edges.every(edge=>edge<=edgeLimit)) triangles.push(triangle);
    }
  }
  return triangles;
}

export function createScanFusion(checkpoint={}) {
  const {poses=new Map(), buckets=new Map(), samples=[], triangles=[], faces=new Set(), fusedFrames=new Set(),
    imageSamples=[], observations=new Map(), evidence=new Map(), trackIds=new Map()}=checkpoint;
  let {first,voxel,joined=0,skipped=0,pruned=0,step=4}=checkpoint;
  const pointLimit=50000;
  function prune(final) {
    if (samples.length<24 || !voxel) return;
    const bin=voxel*4.4;
    const buckets3d=new Map();
    const cell=point=>point.map(value=>Math.floor(value/bin));
    const key=(x,y,z)=>x+','+y+','+z;
    for (const [i,sample] of samples.entries()) {
      const code=key(...cell(sample.xyz));
      if (!buckets3d.has(code)) buckets3d.set(code,[]);
      buckets3d.get(code).push(i);
    }
    const surface=new Set(triangles.flat());
    const mapping=new Int32Array(samples.length).fill(-1);
    let count=0;
    for (const [i,point] of samples.entries()) {
      const [x,y,z]=cell(point.xyz);
      let nearby=0;
      for (let dz=-1;dz<=1 && nearby<3;dz++) for (let dy=-1;dy<=1 && nearby<3;dy++) for (let dx=-1;dx<=1 && nearby<3;dx++) {
        const neighbors=buckets3d.get(key(x+dx,y+dy,z+dz))??[];
        for (const other of neighbors) {
          if (other!==i && distance(point.xyz,samples[other].xyz)<bin && ++nearby>=3) break;
        }
      }
      const retained=!final && joined-point.lastWindow<2 || surface.has(i) ||
        nearby>=3 || nearby>=1 && point.observations>=2;
      if (retained) mapping[i]=count++;
    }
    if (count===samples.length) return;
    pruned+=samples.length-count;
    for (let i=0;i<samples.length;i++) if (mapping[i]>=0) samples[mapping[i]]=samples[i];
    samples.length=count;
    buckets.clear();
    for (const [frame,points] of evidence) evidence.set(frame,new Set([...points].map(id=>mapping[id]).filter(id=>id>=0)));
    for (const [track,id] of trackIds) {
      if (mapping[id]>=0) trackIds.set(track,mapping[id]);
      else trackIds.delete(track);
    }
    samples.forEach((point,i)=>buckets.set(key(...point.xyz.map(value=>Math.floor(value/voxel))),i));
    const remap=marks=>marks.filter(mark=>mapping[mark.id]>=0).map(mark=>({...mark,id:mapping[mark.id]}));
    const firstMarks=remap(imageSamples);
    imageSamples.length=0;
    imageSamples.push(...firstMarks);
    for (const [index,marks] of observations) observations.set(index,remap(marks));
    const kept=triangles.filter(face=>face.every(i=>mapping[i]>=0)).map(face=>face.map(i=>mapping[i]));
    triangles.length=0;
    triangles.push(...kept);
    faces.clear();
    kept.forEach(face=>faces.add(face.slice().sort((x,y)=>x-y).join(',')));
  }

  function trajectory() {
    return [...poses].sort(([a],[b])=>a-b).map(([index,pose])=>{
      const support=evidence.get(index)?.size??0;
      return {index,...pose,support,verified:support>=8};
    });
  }

  return {
    add(start,views,reconstruct,onAnchor=()=>{}) {
      views=views.map((view,i)=>({...view,sequenceIndex:start+i}));
      const pairs=views.flatMap((local,i)=>poses.has(start+i)?[{local,global:poses.get(start+i)}]:[]);
      if (!first && (start!==0 || !usable(views[0]))) { skipped++;return; }
      const transform=first?registerScanWindow(pairs):anchorTransform(views[0]);
      if (!transform) { skipped++;return; }
      joined++;
      first??={width:views[0].width,height:views[0].height,intrinsics:views[0].intrinsics};
      views.forEach((view,i)=>{
        if (usable(view) && !poses.has(start+i)) poses.set(start+i,transformView(view,transform));
      });
      const order=[...new Set([0,Math.floor(views.length/2),views.length-1,...views.map((_,i)=>i)])];
      const pending=order.filter(anchor=>!fusedFrames.has(start+anchor)).slice(0,3);
      for (const index of pending) {
        onAnchor();
        const view=views[index];
        const geometry=reconstruct([view,...views.filter((_,i)=>i!==index)]);
        if (!geometry?.samples.length) continue;
        fusedFrames.add(start+index);
        const camera=cameraCenter(view);
        const world=geometry.samples.map(sample=>transform.point(add(camera,toWorldDirection(view,sample.xyz))));
        voxel??=Math.max(1e-7,median(world.map(point=>Math.hypot(...point)))*.006);
        if (start+index===0) step=geometry.step;
        const frameIndex=start+index;
        const frameObservations=[];
        const mapped=world.map((xyz,i)=>{
          const observation=geometry.samples[i];
          if (!xyz.every(Number.isFinite)) return null;
          const key=xyz.map(value=>Math.floor(value/voxel)).join(',');
          let id=buckets.get(key);
          const tracked=trackIds.get(observation.trackId);
          if (tracked!==undefined) {
            if (distance(samples[tracked].xyz,xyz)>Math.max(voxel*3.2,distance(xyz)*.028)) return null;
            id=tracked;
          }
          const isFirst=start+index===0;
          if (id===undefined) {
            if (samples.length>=pointLimit) return null;
            id=samples.length;
            samples.push({xyz,tone:observation.tone,support:observation.support,weight:observation.support,
              observations:1,lastFrame:frameIndex,lastWindow:joined});
            buckets.set(key,id);
          } else {
            const point=samples[id];
            const weight=Math.min(24,point.weight)+observation.support;
            point.xyz=add(point.xyz,mul(sub(xyz,point.xyz),observation.support/weight));
            point.weight=weight;
            point.support=Math.max(point.support,observation.support);
            if (point.lastFrame!==frameIndex) point.observations++;
            point.lastFrame=frameIndex;
            point.lastWindow=joined;
          }
          const {x,y,trackId}=observation;
          if (trackId!=null) trackIds.set(trackId,id);
          frameObservations.push({x,y,id,...(trackId==null?{}:{trackId})});
          for (const frame of observation.viewIds??[]) {
            if (!evidence.has(frame)) evidence.set(frame,new Set());
            evidence.get(frame).add(id);
          }
          if (isFirst) {
            // Keep a first-image correspondence for comparison and for references selected on the photo.
            samples[id].x=x;
            samples[id].y=y;
            imageSamples.push({x,y,id});
          }
          return id;
        });
        observations.set(frameIndex,frameObservations);
        for (const patch of scanTriangles(geometry.samples,geometry.step,view.intrinsics)) {
          const face=patch.map(i=>mapped[i]);
          if (face.includes(null) || new Set(face).size!==3 || triangles.length>=90000) continue;
          const key=face.slice().sort((a,b)=>a-b).join(',');
          if (faces.has(key)) continue;
          faces.add(key);
          triangles.push(face);
        }
      }
      if (joined%2===0 && samples.length>=400) prune(false);
    },
    checkpoint() {
      return {poses,buckets,samples,triangles,faces,fusedFrames,imageSamples,observations,evidence,trackIds,
        first,voxel,joined,skipped,pruned,step};
    },
    progress() { return {points:samples.length,pruned,joined,skipped,poses:trajectory()}; },
    finish() {
      if (!first) return null;
      prune(true);
      return {width:first.width,height:first.height,intrinsics:first.intrinsics,step,samples,triangles,
        imageSamples:imageSamples.map(({id,x,y})=>({...samples[id],x,y,id})),
        views:poses.size,joined,skipped,anchors:fusedFrames.size,pruned,poses:trajectory(),
        observations:[...observations].map(([index,points])=>({index,points}))};
    }
  };
}
