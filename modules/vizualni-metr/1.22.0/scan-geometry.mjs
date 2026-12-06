import { sensorOrientationCandidates } from './scan-sensors.mjs';
import { validIntrinsics } from './camera-model.mjs';
import { cameraCenter, distance, project, ray, toCamera, toWorldDirection, triangulate } from './geometry.mjs';

const offsets = [[-4,-4],[0,-4],[4,-4],[-2,-2],[2,-2],[-4,0],[0,0],[4,0],[-2,2],[2,2],[-4,4],[0,4],[4,4]];
const radius = 4;
const channels = offsets.length;
const sub = (a,b) => a.map((n,i) => n-b[i]);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a.reduce((sum,n,i) => sum+n*b[i],0);

const descriptionCache=new WeakMap();

function describe(view) {
  const { gray, width, height } = view;
  const known=descriptionCache.get(gray);
  if (known?.width===width && known.height===height) return {...known,view,center:cameraCenter(view)};
  const stride = offsets.map(([x,y]) => x+y*width);
  const vectors = new Float32Array(gray.length*channels);
  const valid = new Uint8Array(gray.length);
  for (let y=radius;y<height-radius;y++) {
    for (let x=radius;x<width-radius;x++) {
      const index=y*width+x;
      let sum=0, squares=0;
      for (const delta of stride) {
        const value=gray[index+delta];
        sum+=value;
        squares+=value*value;
      }
      const energy=squares-sum*sum/channels;
      if (energy<480) continue;
      const inverse=1/Math.sqrt(energy), mean=sum/channels;
      for (let i=0;i<channels;i++) vectors[index*channels+i]=(gray[index+stride[i]]-mean)*inverse;
      valid[index]=1;
    }
  }
  descriptionCache.set(gray,{width,height,vectors,valid});
  return { view, vectors, valid, center:cameraCenter(view) };
}

function imageVector(view,[x,y,z]) {
  const [fx,,cx,,fy,cy]=view.intrinsics;
  return [fx*x+cx*z,fy*y+cy*z,z];
}

function matchingSetup(from,to) {
  const translation=toCamera(to.view,from.center);
  return { from,to, baseline:Math.hypot(...translation), epipole:imageVector(to.view,translation) };
}

function epipolarLine(setup,point) {
  const {from,to,epipole}=setup, a=from.view, b=to.view;
  const world=toWorldDirection(a,ray(point,a.intrinsics,a.width,a.height));
  const rotated=toCamera(b,world).map((value,i)=>value-b.extrinsics[4*i+3]);
  const [u,v,w]=cross(epipole,imageVector(b,rotated));
  const norm=Math.hypot(u,v);
  return norm>1e-10?[u/norm,v/norm,w/norm]:null;
}

function matchAlongLine(setup,x,y,band=1) {
  const {from,to}=setup, a=from.view, b=to.view;
  const start=y*a.width+x;
  if (!from.valid[start] || !(setup.baseline>1e-8)) return null;
  const line=epipolarLine(setup,normalized(a,{x,y}));
  if (!line) return null;
  const [lineX,lineY,lineC]=line;
  const horizontal=Math.abs(lineY)>=Math.abs(lineX);
  const end=(horizontal?b.width:b.height)-radius;
  const scores=setup.scores??=new Float32Array(Math.max(b.width,b.height));
  scores.fill(0,0,end);
  const vector=from.vectors, other=to.vectors;
  const index=start*channels;
  let best=-1, winner=-1, bestX, bestY;
  for (let step=radius;step<end;step++) {
    const orthogonal=Math.round(horizontal ? -(lineX*(step+.5)+lineC)/lineY-.5 :
      -(lineY*(step+.5)+lineC)/lineX-.5);
    for (let deviation=-band;deviation<=band;deviation++) {
      const tx=horizontal?step:orthogonal+deviation, ty=horizontal?orthogonal+deviation:step;
      if (tx<radius || ty<radius || tx>=b.width-radius || ty>=b.height-radius) continue;
      const pixel=ty*b.width+tx;
      if (!to.valid[pixel]) continue;
      const j=pixel*channels;
      let score=0;
      for (let i=0;i<channels;i++) score+=vector[index+i]*other[j+i];
      if (score>scores[step]) scores[step]=score;
      if (score>best) {best=score;winner=step;bestX=tx;bestY=ty;}
    }
  }
  if (best<(band>1?.91:.89) || scores.subarray(radius,end).some((score,i) => Math.abs(i+radius-winner)>3 && score>best-.06)) return null;
  return { x:bestX, y:bestY, score:best };
}

function normalized(view,pixel) {
  return { x:(pixel.x+.5)/view.width, y:(pixel.y+.5)/view.height };
}

function usablePose(view) {
  const m=view.extrinsics;
  if (!m || m.length!==12 || !Array.from(m).every(Number.isFinite) ||
      !validIntrinsics(view.intrinsics,view.width,view.height) || view.gray?.length!==view.width*view.height) return false;
  const rows=[0,4,8].map(i => Array.from(m.slice(i,i+3)));
  return Math.abs(dot(rows[0],cross(rows[1],rows[2]))-1)<.08 &&
    rows.every(row => Math.abs(Math.hypot(...row)-1)<.08);
}

function consensus(matches,first,pixel,agreement=.16) {
  let best=[];
  for (const candidate of matches) {
    const group=matches.filter(other => distance(candidate.xyz,other.xyz)<agreement*distance(candidate.xyz)).sort((a,b) => b.score-a.score);
    if (group.length>best.length) best=group;
  }
  if (best.length<2 || !best.some((a,i) => best.slice(i+1).some(b =>
    distance(a.center,b.center)>.22*Math.min(a.baseline,b.baseline)))) return null;
  const depths=best.map(point => point.xyz[2]).sort((a,b) => a-b);
  const median=(depths[Math.floor(depths.length/2)]+depths[Math.floor((depths.length-1)/2)])/2;
  const xyz=ray(normalized(first.view,pixel),first.view.intrinsics,first.view.width,first.view.height).map(value => value*median);
  const world=toWorldDirection(first.view,xyz).map((value,i) => value+first.center[i]);
  const inliers=best.filter(item => {
    const local=toCamera(item.target,world);
    if (local[2]<=0) return false;
    const projected=project(item.target,local);
    return Math.hypot((projected.x-item.match.x)*item.target.width,(projected.y-item.match.y)*item.target.height)<2.1;
  });
  return inliers.length>=2 ? {xyz,support:inliers.length,
    viewIds:[first.view.sequenceIndex,...inliers.map(item=>item.target.sequenceIndex)].filter(Number.isInteger)} : null;
}

function solveUpdate(matrix,rhs) {
  const rows=matrix.map((row,i)=>[...row,rhs[i]]);
  for (let column=0;column<rhs.length;column++) {
    let pick=column;
    for (let i=column+1;i<rhs.length;i++) if (Math.abs(rows[i][column])>Math.abs(rows[pick][column])) pick=i;
    [rows[column],rows[pick]]=[rows[pick],rows[column]];
    const pivot=rows[column][column];
    if (Math.abs(pivot)<1e-9) return null;
    rows[column]=rows[column].map(value=>value/pivot);
    for (let i=0;i<rhs.length;i++) if (i!==column) {
      const multiplier=rows[i][column];
      rows[i]=rows[i].map((value,j)=>value-multiplier*rows[column][j]);
    }
  }
  return rows.map(row=>row.at(-1));
}

function rotate([x,y,z],[a,b,c]) {
  const ax=y*Math.cos(a)-z*Math.sin(a), az=y*Math.sin(a)+z*Math.cos(a);
  const bx=x*Math.cos(b)+az*Math.sin(b), bz=-x*Math.sin(b)+az*Math.cos(b);
  return [bx*Math.cos(c)-ax*Math.sin(c),bx*Math.sin(c)+ax*Math.cos(c),bz];
}

function refineScanPose(first,target) {
  const initial=matchingSetup(first,target);
  if (!(initial.baseline>1e-8)) return target;
  const pairs=[];
  const image=first.view, other=target.view;
  for (let y=10;y<image.height-10;y+=15) {
    for (let x=10;x<image.width-10;x+=15) {
      const hit=matchAlongLine(initial,x,y,5);
      if (hit) pairs.push({reference:normalized(image,{x,y}),x:hit.x+.5,y:hit.y+.5});
    }
  }
  // With limited texture or spread, retain the original camera calibration.
  if (pairs.length<20 ||
      Math.max(...pairs.map(p=>p.x))-Math.min(...pairs.map(p=>p.x))<other.width*.35 ||
      Math.max(...pairs.map(p=>p.y))-Math.min(...pairs.map(p=>p.y))<other.height*.30) return target;
  const unit=vector=>{const n=Math.hypot(...vector);return vector.map(v=>v/n);};
  const baseline=distance(first.center,target.center);
  const direction=unit(sub(target.center,first.center));
  const tangent=unit(cross(direction,Math.abs(direction[1])<.9?[0,1,0]:[1,0,0]));
  const bitangent=cross(direction,tangent);
  const original=[0,4,8].map(i=>other.extrinsics.slice(i,i+3));
  function updated(params) {
    const bearing=unit(direction.map((s,i)=>s+tangent[i]*params[3]+bitangent[i]*params[4]));
    const center=bearing.map((v,i)=>first.center[i]+v*baseline);
    const rows=original.map(row=>rotate(row,params));
    const view={...other,extrinsics:rows.flatMap(row=>[...row,-dot(row,center)])};
    return {...target,view,center};
  }
  function residuals(params) {
    const setup=matchingSetup(first,updated(params));
    return pairs.map(pair=>{
      const line=epipolarLine(setup,pair.reference);
      return line?line[0]*pair.x+line[1]*pair.y+line[2]:30;
    });
  }
  const weights=[90,90,90,5,5];
  const error=(rs,params)=>rs.reduce((sum,r)=>sum+(Math.abs(r)>1.2?2.4*Math.abs(r)-1.44:r*r),0)+
    params.reduce((sum,n,i)=>sum+n*n*weights[i],0);
  let params=[0,0,0,0,0], current=residuals(params);
  const stable=current.filter(r=>Math.abs(r)<1.15).length;
  if (stable>=Math.max(14,pairs.length*.58)) return target;
  const start=error(current,params);
  for (let iteration=0;iteration<5;iteration++) {
    const jac=params.map((value,i)=>{
      const next=params.slice();
      next[i]=value+1e-4;
      return residuals(next).map((r,j)=>(r-current[j])/1e-4);
    });
    const influence=current.map(r=>Math.min(1,1.2/Math.max(1e-8,Math.abs(r))));
    const matrix=jac.map((column,i)=>jac.map((other,j)=>column.reduce((sum,n,k)=>
      sum+n*other[k]*influence[k],i===j?weights[i]:0)));
    const rhs=jac.map((column,i)=>column.reduce((sum,n,j)=>sum-n*current[j]*influence[j],-weights[i]*params[i]));
    const delta=solveUpdate(matrix,rhs);
    if (!delta || !delta.every(Number.isFinite)) break;
    const candidate=params.map((n,i)=>n+delta[i]);
    if (Math.hypot(...candidate.slice(0,3))>.12 || Math.hypot(...candidate.slice(3))>.26) break;
    const next=residuals(candidate);
    if (error(next,candidate)>=error(current,params)) break;
    params=candidate;
    current=next;
  }
  const improved=current.filter(r=>Math.abs(r)<1.9).length>=Math.max(18,pairs.length*.65);
  return improved && error(current,params)<start*.85 ? updated(params) : target;
}

function residualSummary(setup,pairs) {
  const values=pairs.map(({reference,x,y})=>{
    const line=epipolarLine(setup,reference);
    return line?Math.abs(line[0]*x+line[1]*y+line[2]):Infinity;
  }).sort((a,b)=>a-b);
  return {median:values[Math.floor(values.length*.5)], upper:values[Math.floor(values.length*.8)]};
}

export function aidScanViews(views) {
  const anchor=views.find(view=>(view.sensor?.orientation || view.sensor?.gyro) && usablePose(view));
  if (!anchor) return views;
  const from={view:anchor,center:cameraCenter(anchor)};
  let sourceDescriptors;
  return views.map(view=>{
    if (view===anchor || !view.sensor || !usablePose(view)) return view;
    const candidates=sensorOrientationCandidates(anchor.sensor,view.sensor,anchor.extrinsics);
    if (!candidates.length) return view;
    const center=cameraCenter(view);
    const initial=matchingSetup(from,{view,center});
    if (initial.baseline<1e-8) return view;
    const tracked=new Map(view.tracks?.map(track=>[track.id,track]));
    const pairs=(anchor.tracks??[]).flatMap(reference=>{
      const hit=tracked.get(reference.id);
      return hit?[{reference,x:hit.x*view.width,y:hit.y*view.height}]:[];
    });
    if (pairs.length<16) {
      sourceDescriptors??=describe(anchor);
      const full=matchingSetup(sourceDescriptors,describe(view));
      for (let y=12;y<anchor.height-12;y+=18) for (let x=12;x<anchor.width-12;x+=18) {
        const hit=matchAlongLine(full,x,y,5);
        if (hit) pairs.push({reference:normalized(anchor,{x,y}),x:hit.x+.5,y:hit.y+.5});
      }
    }
    const spread=key=>Math.max(...pairs.map(pair=>pair[key]))-Math.min(...pairs.map(pair=>pair[key]));
    if (pairs.length<16 || spread('x')<view.width*.30 || spread('y')<view.height*.27) return view;
    const before=residualSummary(initial,pairs);
    const rotation=[0,4,8].flatMap(index=>Array.from(view.extrinsics.slice(index,index+3)));
    let best=null;
    for (const candidate of candidates) {
      const correction=Math.hypot(...candidate.rotation.map((n,i)=>n-rotation[i]));
      if (correction>.4) continue;
      const rows=[0,3,6].map(index=>candidate.rotation.slice(index,index+3));
      const extrinsics=rows.flatMap(row=>[...row,-dot(row,center)]);
      const result={...view,extrinsics};
      const after=residualSummary(matchingSetup(from,{view:result,center}),pairs);
      if (after.upper>Math.min(3,before.upper+.15) || after.median+.10>=before.median ||
          best && after.median>=best.after.median) continue;
      best={result,after,candidate};
    }
    return best?{...best.result,sensorRotation:{source:best.candidate.source,screenMountDegrees:best.candidate.mountAngle,
      matches:pairs.length,medianErrorBeforePx:before.median,medianErrorAfterPx:best.after.median}}:view;
  });
}

export function reconstructScan(views,onProgress=()=>{},crop=[0,0,1,1],refinePoses=true,sampling={}) {
  if (views.length<3 || !usablePose(views[0])) return null;
  const [first,...rest]=[views[0],...views.slice(1).filter(usablePose)].map(describe);
  const pairs=rest.map(target=>refinePoses?refineScanPose(first,target):target).map(target => [matchingSetup(first,target),matchingSetup(target,first)]).filter(([pair]) => pair.baseline>1e-8);
  const {width,height,intrinsics}=first.view;
  const model={width,height,intrinsics,samples:[],views:1+pairs.length};
  if (pairs.length<2) return model;
  const step=sampling.step??Math.max(4,Math.round(Math.max(width,height)/78));
  const [left,top,right,bottom]=crop;
  const firstPixel=value=>Math.max(radius,radius+Math.ceil((value-radius)/step)*step);
  for (let y=firstPixel(top*height);y<Math.min(height-radius,bottom*height);y+=step) {
    onProgress(y/height);
    for (let x=firstPixel(left*width);x<Math.min(width-radius,right*width);x+=step) {
      const point=normalized(first.view,{x,y}), matches=[];
      for (const [forward,back] of pairs) {
        const hit=matchAlongLine(forward,x,y);
        if (!hit) continue;
        const check=matchAlongLine(back,hit.x,hit.y);
        if (!check || Math.hypot(check.x-x,check.y-y)>1.5) continue;
        const target=forward.to.view, correspondence=normalized(target,hit);
        const xyz=triangulate(first.view,point,target,correspondence);
        if (xyz) matches.push({ xyz, target, center:forward.to.center, baseline:forward.baseline, score:hit.score, match:correspondence });
      }
      const chosen=consensus(matches,first,{x,y},sampling.agreement);
      if (chosen) model.samples.push({...chosen,x,y,tone:first.view.gray[y*width+x]});
    }
  }
  // Persist feature identities seen during capture in addition to the regular surface samples.
  const tracked=pairs.map(([forward])=>({forward,byId:new Map(forward.to.view.tracks?.map(track=>[track.id,track]))}));
  for (const track of first.view.tracks??[]) {
    if (track.x<left || track.x>right || track.y<top || track.y>bottom) continue;
    const matches=[];
    for (const {forward,byId} of tracked) {
      const current=byId.get(track.id);
      if (!current) continue;
      const target=forward.to.view;
      const xyz=triangulate(first.view,track,target,current);
      if (xyz) matches.push({xyz,target,center:forward.to.center,baseline:forward.baseline,score:1,match:current});
    }
    const pixel={x:track.x*width-.5,y:track.y*height-.5};
    const chosen=consensus(matches,first,pixel);
    if (!chosen) continue;
    const x=Math.floor(track.x*width),y=Math.floor(track.y*height);
    model.samples.push({...chosen,x,y,tone:first.view.gray[y*width+x],trackId:track.id});
  }
  return {...model,step};
}
