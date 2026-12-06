import { reconstructScan } from './scan-geometry.mjs';
import { scanTriangles } from './scan-fusion.mjs';
import { cameraCenter, distance, project, toCamera, toWorldDirection, triangulate } from './geometry.mjs';

const dot=(a,b)=>a.reduce((sum,n,i)=>sum+n*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>a.map(n=>n/Math.hypot(...a));
const transpose=a=>a[0].map((_,i)=>a.map(row=>row[i]));
const multiply=(a,b)=>{const columns=transpose(b);return a.map(row=>columns.map(col=>dot(row,col)));};
const origin=[1,0,0,0,0,1,0,0,0,0,1,0];

function eigen(cv,rows) {
  const size=rows.length;
  const matrix=cv.matFromArray(size,size,cv.CV_64FC1,rows.flat()), values=new cv.Mat(), vectors=new cv.Mat();
  try {
    if (!cv.eigen(matrix,values,vectors)) return null;
    return Array.from({length:size},(_,i)=>Array.from(vectors.data64F.subarray(i*size,(i+1)*size)));
  } finally { matrix.delete();values.delete();vectors.delete(); }
}

function essential(cv,pairs) {
  const ata=Array.from({length:9},()=>new Array(9).fill(0));
  for (const {a:[x,y],b:[u,v]} of pairs) {
    const row=[u*x,u*y,u,v*x,v*y,v,x,y,1];
    for (let i=0;i<9;i++) for (let j=i;j<9;j++) ata[i][j]+=row[i]*row[j];
  }
  for (let i=0;i<9;i++) for (let j=0;j<i;j++) ata[i][j]=ata[j][i];
  const e=eigen(cv,ata)?.at(-1);
  return e?[e.slice(0,3),e.slice(3,6),e.slice(6,9)]:null;
}

function essentialPoses(cv,e) {
  const et=transpose(e);
  const vectors=eigen(cv,multiply(et,e));
  if (!vectors) return [];
  const [a,b]=vectors, c=cross(a,b);
  const u=unit(e.map(row=>dot(row,a))), v=unit(e.map(row=>dot(row,b)));
  const w=cross(u,v);
  // U and V are oriented bases. Their third columns are defined by the other two.
  const source=transpose([a,b,c]);
  const rotations=[multiply(transpose([v,u.map(n=>-n),w]),transpose(source)),
    multiply(transpose([v.map(n=>-n),u,w]),transpose(source))];
  return rotations.flatMap(r=>[-1,1].map(sign=>r.flatMap((row,i)=>[...row,sign*w[i]])));
}

function solveNormal(matrix,right) {
  const size=right.length;
  const rows=matrix.map((row,i)=>[...row,right[i]]);
  for(let i=0;i<size;i++){
    let best=i;
    for(let n=i+1;n<size;n++)if(Math.abs(rows[n][i])>Math.abs(rows[best][i]))best=n;
    [rows[i],rows[best]]=[rows[best],rows[i]];
    const pivot=rows[i][i];
    if(Math.abs(pivot)<1e-14)return null;
    rows[i]=rows[i].map(value=>value/pivot);
    for(let j=0;j<size;j++)if(j!==i){
      const scale=rows[j][i];
      rows[j]=rows[j].map((value,k)=>value-scale*rows[i][k]);
    }
  }
  return rows.map(row=>row[size]);
}

function refineTwoView(extrinsics,pairs) {
  let r=[0,4,8].map(i=>extrinsics.slice(i,i+3)), t=[extrinsics[3],extrinsics[7],extrinsics[11]];
  function residual(rotation,shift,{a,b}) {
    const ra=rotation.map(row=>dot(row,a));
    const bCrossT=cross(b,shift);
    const gradient=cross(shift,ra);
    const denominator=Math.hypot(gradient[0],gradient[1],...transpose(rotation).slice(0,2).map(row=>dot(row,bCrossT)));
    return dot(b,gradient)/Math.max(1e-8,denominator);
  }
  function change(rotation,shift,delta) {
    const [x,y,z,dx,dy,dz]=delta;
    const rows=multiply([[1,-z,y],[z,1,-x],[-y,x,1]],rotation);
    const first=unit(rows[0]), third=unit(cross(first,rows[1]));
    return [[first,cross(third,first),third],unit([shift[0]+dx,shift[1]+dy,shift[2]+dz])];
  }
  const score=values=>values.reduce((sum,n)=>sum+Math.min(n*n,.0001),0);
  let current=pairs.map(pair=>residual(r,t,pair));
  for(let step=0;step<12;step++) {
    const derivatives=Array.from({length:6},(_,i)=>{
      const [rr,tt]=change(r,t,Array.from({length:6},(_,j)=>i===j?1e-5:0));
      return pairs.map((pair,j)=>(residual(rr,tt,pair)-current[j])*1e5);
    });
    const weights=current.map(n=>Math.min(1,.004/Math.max(1e-8,Math.abs(n))));
    const ata=derivatives.map((a,i)=>derivatives.map((b,j)=>a.reduce((sum,n,k)=>sum+n*b[k]*weights[k],i===j?.0001:0)));
    const rhs=derivatives.map(col=>-col.reduce((sum,n,j)=>sum+n*current[j]*weights[j],0));
    const delta=solveNormal(ata,rhs);
    if(!delta || Math.hypot(...delta)<1e-7)break;
    const length=Math.hypot(...delta);
    const [rr,tt]=change(r,t,delta.map(n=>n*Math.min(1,.15/length)));
    const next=pairs.map(pair=>residual(rr,tt,pair));
    if(score(next)>=score(current))break;
    r=rr;t=tt;current=next;
  }
  return r.flatMap((row,i)=>[...row,t[i]]);
}

function verifiedTwoView(cv,first,second,matches) {
  const [fx,,cx,,fy,cy]=first.intrinsics;
  const normalize=({x,y})=>[(x*first.width-cx)/fx,(y*first.height-cy)/fy,1];
  const pairs=matches.map(([a,b])=>({a:normalize(first.keys[a]),b:normalize(second.keys[b]),ids:[a,b]}));
  if (pairs.length<26) return null;
  let random=937, best=[];
  const max=(1.6/Math.min(fx,fy))**2;
  for (let i=0;i<260;i++) {
    const sample=new Set();
    while(sample.size<8) {
      random=(Math.imul(random,1664525)+1013904223)>>>0;
      sample.add(Math.floor(random/4294967296*pairs.length));
    }
    const e=essential(cv,[...sample].map(index=>pairs[index]));
    if (!e) continue;
    const et=transpose(e);
    const inliers=pairs.filter(({a,b})=>{
      const ea=e.map(row=>dot(row,a)), eb=et.map(row=>dot(row,b));
      const denom=ea[0]**2+ea[1]**2+eb[0]**2+eb[1]**2;
      return dot(b,ea)**2<max*denom;
    });
    if (inliers.length>best.length) best=inliers;
    if (best.length>pairs.length*.92 && i>=30) break;
  }
  if (best.length<Math.max(24,pairs.length*.43)) return null;
  const e=essential(cv,best);
  if (!e) return null;
  const base={...first,extrinsics:origin};
  const options=essentialPoses(cv,e).map(initial=>{
    const extrinsics=refineTwoView(initial,best);
    const current={...second,extrinsics};
    const points=best.flatMap(({ids:[i,j]})=>{
      const xyz=triangulate(base,first.keys[i],current,second.keys[j]);
      return xyz && distance(xyz)<120?[{i,j,xyz}]:[];
    });
    return {extrinsics,points};
  }).sort((a,b)=>b.points.length-a.points.length);
  const top=options[0];
  return top && top.points.length>=Math.max(22,best.length*.57) &&
    top.points.length>(options[1]?.points.length??0)*2?top:null;
}

function pixels(point,frame) {
  return [point.x*frame.width,point.y*frame.height];
}

function acceptedPose(cv,frame,pairs,k,distortion) {
  if (pairs.length<16) return null;
  const objects=cv.matFromArray(pairs.length,1,cv.CV_32FC3,pairs.flatMap(row=>row.point.xyz));
  const image=cv.matFromArray(pairs.length,1,cv.CV_32FC2,pairs.flatMap(row=>pixels(frame.keys[row.id],frame)));
  const rv=new cv.Mat(),tv=new cv.Mat(),inliers=new cv.Mat(),r=new cv.Mat();
  try {
    if (!cv.solvePnPRansac(objects,image,k,distortion,rv,tv,false,220,2.4,.995,inliers,cv.SOLVEPNP_EPNP)) return null;
    const accepted=Array.from(inliers.data32S,i=>pairs[i]);
    if (accepted.length<Math.max(13,pairs.length*.42)) return null;
    const spread=new Set(accepted.map(({id})=>{const {x,y}=frame.keys[id];return (x*7|0)+','+(y*9|0);}));
    if (spread.size<6) return null;
    if (cv.solvePnPRefineLM) {
      const o=cv.matFromArray(accepted.length,1,cv.CV_32FC3,accepted.flatMap(row=>row.point.xyz));
      const p=cv.matFromArray(accepted.length,1,cv.CV_32FC2,accepted.flatMap(row=>pixels(frame.keys[row.id],frame)));
      try{cv.solvePnPRefineLM(o,p,k,distortion,rv,tv);}finally{o.delete();p.delete();}
    }
    cv.Rodrigues(rv,r);
    const extrinsics=[0,1,2].flatMap(i=>[...r.data64F.subarray(i*3,i*3+3),tv.data64F[i]]);
    if (!extrinsics.every(Number.isFinite)) return null;
    const view={...frame,extrinsics};
    const confirmed=accepted.filter(({id,point})=>reprojection(view,point.xyz,frame.keys[id])<2.8);
    return confirmed.length>=Math.max(13,accepted.length*.8)?{extrinsics,confirmed}:null;
  } finally { for (const m of [objects,image,rv,tv,inliers,r]) m.delete(); }
}

function reprojection(view,xyz,point) {
  const local=toCamera(view,xyz);
  if (!(local[2]>0)) return Infinity;
  const q=project(view,local);
  return Math.hypot((q.x-point.x)*view.width,(q.y-point.y)*view.height);
}

function match(cv,matcher,a,b) {
  if (a.desc.rows<2 || b.desc.rows<2) return [];
  const nearest=(from,to)=>{
    const matches=new cv.DMatchVectorVector(), out=new Map();
    try {
      matcher.knnMatch(from.desc,to.desc,matches,2);
      for(let i=0;i<matches.size();i++){
        const pair=matches.get(i);
        try {
          if (pair.size()!==2) continue;
          const a=pair.get(0),b=pair.get(1);
          if(a.distance<.79*b.distance && a.distance<145)out.set(a.queryIdx,[a.trainIdx,a.distance]);
        } finally {pair.delete();}
      }
    } finally {matches.delete();}
    return out;
  };
  const reverse=nearest(b,a);
  return [...nearest(a,b)].flatMap(([id,[peer,d]])=>reverse.get(peer)?.[0]===id?[[id,peer,d]]:[]);
}

function uniformCalibration(width,height,hint) {
  if (hint?.intrinsics?.[0]>0 && hint.intrinsics[4]>0 && hint.width>0 && hint.height>0) {
    const [fx,,cx,,fy,cy]=hint.intrinsics;
    return [fx*width/hint.width,0,cx*width/hint.width,0,fy*height/hint.height,cy*height/hint.height,0,0,1];
  }
  const f=Math.max(width,height)*.70;
  return [f,0,width/2,0,f,height/2,0,0,1];
}

function describeFrame(cv,detector,mask,input,intrinsics) {
  const {width,height,index,data}=input;
  const gray=new Uint8Array(width*height);
  for(let i=0;i<gray.length;i++)gray[i]=(77*data[i*4]+150*data[i*4+1]+29*data[i*4+2])>>8;
  const img=cv.matFromArray(height,width,cv.CV_8UC1,gray), keys=new cv.KeyPointVector(), desc=new cv.Mat();
  try {
    detector.detectAndCompute(img,mask,keys,desc);
    return {width,height,index,gray,intrinsics,keys:Array.from({length:keys.size()},(_,i)=>{
      const {x,y}=keys.get(i).pt;
      return {x:x/width,y:y/height};
    }),desc,landmarks:new Map(),extrinsics:null};
  } catch(error) { desc.delete();throw error; }
  finally { img.delete();keys.delete(); }
}

function addObservation(point,frame,id) {
  if (point.views.has(frame.index)) return;
  point.views.set(frame.index,id);
  frame.landmarks.set(id,point);
}

function newPoint(xyz,a,i,b,j,points) {
  const point={xyz,views:new Map()};
  addObservation(point,a,i);
  addObservation(point,b,j);
  points.push(point);
}

function bundle(frames,points,nativeWidth,nativeHeight) {
  const located=frames.filter(frame=>frame.extrinsics);
  const map=new Map(located.map(frame=>[frame.index,frame]));
  const viable=points.filter(point=>point.views.size>=3);
  const selected=viable.length>=70?viable:points;
  const first=located[0], camera=cameraCenter(first);
  const worldBasis=[0,4,8].map(i=>first.extrinsics.slice(i,i+3));
  const extrinsicsFor=frame=>{
    const m=Array.from(frame.extrinsics);
    const shift=toCamera(frame,camera);
    return [0,1,2].flatMap(i=>[...worldBasis.map(axis=>dot(m.slice(i*4,i*4+3),axis)),shift[i]]);
  };
  const nativeK=frame=>uniformCalibration(nativeWidth,nativeHeight,frame);
  const observations=new Map(located.map(frame=>[frame.index,[]]));
  const samples=selected.map(({xyz,views},id)=>{
    let tone=0,x,y;
    for(const [index,key] of views){
      const frame=map.get(index), p=frame.keys[key];
      const px=Math.floor(p.x*frame.width),py=Math.floor(p.y*frame.height);
      tone+=frame.gray[py*frame.width+px]??128;
      const mark={id,x:Math.floor(p.x*nativeWidth),y:Math.floor(p.y*nativeHeight)};
      observations.get(index).push(mark);
      if(index===first.index)({x,y}=mark);
    }
    return {id,xyz:toCamera(first,xyz),tone:Math.round(tone/views.size),support:views.size,observations:views.size,x,y};
  });
  const imageSamples=samples.filter(row=>Number.isFinite(row.x));
  return {method:'akaze',referenceIndex:first.index,width:nativeWidth,height:nativeHeight,intrinsics:nativeK(first),step:5,
    samples,triangles:[],imageSamples,views:located.length,joined:0,skipped:frames.length-located.length,pruned:points.length-samples.length,
    poses:located.map(frame=>{
      const pose={index:frame.index,width:nativeWidth,height:nativeHeight,intrinsics:nativeK(frame),extrinsics:extrinsicsFor(frame)};
      const support=observations.get(frame.index).length;
      return {...pose,position:cameraCenter(pose),support,verified:support>=12};
    }),
    observations:[...observations].map(([index,points])=>({index,points}))};
}

export async function recoverScan(cv,inputs,hint,progress=()=>{}) {
  const detector=new cv.AKAZE(), mask=new cv.Mat(), matcher=new cv.BFMatcher(cv.NORM_HAMMING,false);
  detector.setThreshold(.00055);
  const {width,height}=inputs[0];
  const calibration=uniformCalibration(width,height,hint);
  const k=cv.matFromArray(3,3,cv.CV_64FC1,calibration), distortion=new cv.Mat();
  const frames=[], pairs=new Map(), points=[];
  function between(a,b) {
    const key=Math.min(a.index,b.index)+':'+Math.max(a.index,b.index);
    if(!pairs.has(key))pairs.set(key,a.index<b.index?match(cv,matcher,a,b):match(cv,matcher,b,a));
    const matches=pairs.get(key);
    return a.index<b.index?matches:matches.map(([x,y,d])=>[y,x,d]);
  }
  try {
    for(const input of inputs)frames.push(describeFrame(cv,detector,mask,input,calibration));
    const choices=[];
    for (let i=0;i<frames.length;i++) for (const span of [1,2,3]) {
      const a=frames[i],b=frames[i+span];
      if (!b) continue;
      const links=between(a,b);
      if (links.length>=26) choices.push({a,b,links,score:links.length*Math.sqrt(span)});
    }
    choices.sort((a,b)=>b.score-a.score);
    let initial=null;
    for(const choice of choices.slice(0,14)){
      const seed=verifiedTwoView(cv,choice.a,choice.b,choice.links);
      if(seed&&(!initial||seed.points.length>initial.seed.points.length))initial={...choice,seed};
      if(initial?.seed.points.length>=100)break;
    }
    if(!initial)return null;
    const {a,b,seed}=initial;
    a.extrinsics=origin;
    b.extrinsics=seed.extrinsics;
    for(const {i,j,xyz} of seed.points)newPoint(xyz,a,i,b,j,points);
    let remaining=frames.filter(frame=>!frame.extrinsics);
    for(let attempt=0;remaining.length && attempt<5;attempt++){
      const count=remaining.length;
      remaining.sort((a,b)=>nearest(a)-nearest(b));
      for(const frame of remaining) {
        const neighbors=frames.filter(other=>other.extrinsics).sort((a,b)=>Math.abs(a.index-frame.index)-Math.abs(b.index-frame.index)).slice(0,attempt===0?5:12);
        const candidates=new Map(), links=[];
        for(const other of neighbors) {
          const shared=between(frame,other);
          links.push({other,shared});
          for(const [i,j,d] of shared){
            const point=other.landmarks.get(j);
            if(point && (!candidates.has(i)||candidates.get(i).d>d))candidates.set(i,{id:i,point,d});
          }
        }
        const solved=acceptedPose(cv,frame,[...candidates.values()],k,distortion);
        if(!solved)continue;
        frame.extrinsics=solved.extrinsics;
        for(const {id,point} of solved.confirmed)addObservation(point,frame,id);
        for(const {other,shared} of links) for(const [i,j] of shared) {
          const x=frame.landmarks.get(i), y=other.landmarks.get(j);
          if(x && !y && reprojection(other,x.xyz,other.keys[j])<1.6){addObservation(x,other,j);continue;}
          if(y && !x && reprojection(frame,y.xyz,frame.keys[i])<1.6){addObservation(y,frame,i);continue;}
          if(x || y)continue;
          const local=triangulate(frame,frame.keys[i],other,other.keys[j]);
          if(!local)continue;
          const center=cameraCenter(frame);
          const xyz=toWorldDirection(frame,local).map((value,k)=>value+center[k]);
          if (distance(xyz)<160) newPoint(xyz,frame,i,other,j,points);
        }
        progress(frames.filter(item=>item.extrinsics).length,frames.length);
      }
      remaining=remaining.filter(frame=>!frame.extrinsics);
      if(remaining.length===count && attempt>0)break;
    }
    function nearest(frame){return Math.min(...frames.filter(item=>item.extrinsics).map(item=>Math.abs(item.index-frame.index)));}
    const model=bundle(frames,points,width,height);
    return model.poses.filter(pose=>pose.verified).length>=3 && model.samples.length>=45?model:null;
  } finally {
    for(const frame of frames)frame.desc.delete();
    for(const item of [detector,mask,matcher,k,distortion])item.delete();
  }
}

export function shouldRecoverScan(model,count) {
  const verified=model?.poses?.filter(pose=>pose.verified).length??0;
  return count>=3 && ((model?.samples.length??0)<Math.max(45,count*6) || verified<Math.max(3,Math.ceil(count*.5)));
}

export function preferRecoveredScan(previous,recovered) {
  if(!recovered)return false;
  const before=previous?.poses?.filter(pose=>pose.verified).length??0;
  const after=recovered.poses.filter(pose=>pose.verified).length;
  return after>=Math.max(3,before) && recovered.samples.length>=Math.max(45,(previous?.samples.length??0)*.8) &&
    (after>before || recovered.samples.length>(previous?.samples.length??0));
}

function spatialMatches(samples,voxel) {
  const bins=new Map();
  const cell=xyz=>xyz.map(value=>Math.floor(value/voxel));
  const add=(xyz,id)=>{
    const key=cell(xyz).join(',');
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key).push(id);
  };
  samples.forEach(({xyz},id)=>add(xyz,id));
  return {
    add,
    nearby(xyz) {
      const [x,y,z]=cell(xyz);
      let nearest=null,limit=voxel;
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){
        for(const id of bins.get([x+dx,y+dy,z+dz].join(','))??[]){
          const gap=distance(xyz,samples[id].xyz);
          if(gap<limit){nearest=id;limit=gap;}
        }
      }
      return nearest;
    }
  };
}

export function densifyRecoveredScan(model,inputs,progress=()=>{},sampling={}) {
  const source=new Map(inputs.map(frame=>[frame.index,frame]));
  const marks=new Map((model.observations??=[]).map(row=>[row.index,row.points]));
  const poses=model.poses.filter(pose=>pose.verified && source.has(pose.index));
  const byIndex=new Map(poses.map(pose=>[pose.index,pose]));
  const existingImageSamples=model.imageSamples??=model.samples.filter(sample=>Number.isFinite(sample.x) && Number.isFinite(sample.y));
  for (const pose of poses) if (!marks.has(pose.index)) {
    const points=[];
    marks.set(pose.index,points);
    model.observations.push({index:pose.index,points});
  }
  const sets=new Map([...marks].map(([key,points])=>[key,new Set(points.map(point=>point.id))]));
  const anchors=sampling.indices?sampling.indices.map(index=>byIndex.get(index)).filter(Boolean):
    poses.filter((_,i)=>!(i%Math.max(1,Math.floor(poses.length/5)))).slice(0,6);
  const views=new Map();
  const spatial=sampling.voxel>0?spatialMatches(model.samples,sampling.voxel):null;
  const faces=spatial?new Set(model.triangles.map(triangle=>triangle.slice().sort((a,b)=>a-b).join(','))):null;
  function view(pose) {
    if (views.has(pose.index)) return views.get(pose.index);
    const input=source.get(pose.index);
    const ratio=(sampling.longEdge??322)/Math.max(input.width,input.height);
    const width=Math.round(input.width*ratio),height=Math.round(input.height*ratio);
    const gray=new Uint8Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=4*(Math.floor(y*input.height/height)*input.width+Math.floor(x*input.width/width));
      gray[y*width+x]=(77*input.data[i]+150*input.data[i+1]+29*input.data[i+2])>>8;
    }
    const result={...pose,width,height,gray,intrinsics:uniformCalibration(width,height,pose),sequenceIndex:pose.index};
    views.set(pose.index,result);
    return result;
  }
  for(const [index,anchor] of anchors.entries()) {
    progress(index+1,anchors.length);
    const own=sets.get(anchor.index);
    const neighbors=poses.filter(pose=>pose!==anchor && Math.abs(pose.index-anchor.index)<=8).map(pose=>({
      pose,common:marks.get(pose.index).reduce((count,point)=>count+Number(own.has(point.id)),0)
    })).filter(({common})=>common>=14).sort((a,b)=>b.common-a.common).slice(0,sampling.neighbors??4);
    if(neighbors.length<2)continue;
    const first=view(anchor);
    const geometry=reconstructScan([first,...neighbors.map(({pose})=>view(pose))],undefined,undefined,false,sampling);
    if(!geometry?.samples.length)continue;
    const origin=cameraCenter(first);
    const mapped=geometry.samples.map(entry=>{
      const xyz=toWorldDirection(first,entry.xyz).map((value,k)=>value+origin[k]);
      const old=spatial?.nearby(xyz);
      if(old!=null)return old;
      if(spatial && model.samples.length>=50000)return null;
      const id=model.samples.length;
      const x=Math.floor((entry.x+.5)*model.width/first.width),y=Math.floor((entry.y+.5)*model.height/first.height);
      const isReference=anchor.index===(model.referenceIndex??0);
      const sample={id,xyz,tone:entry.tone,support:entry.support,observations:entry.viewIds.length,
        ...(isReference?{x,y}:{})};
      model.samples.push(sample);
      spatial?.add(xyz,id);
      if(isReference)existingImageSamples.push(sample);
      for(const viewId of entry.viewIds) {
        const pose=byIndex.get(viewId), local=toCamera(pose,xyz), q=project(pose,local);
        if(local[2]>0 && q.x>=0 && q.x<1 && q.y>=0 && q.y<1)marks.get(viewId).push({
          id,x:Math.floor(q.x*pose.width),y:Math.floor(q.y*pose.height)
        });
      }
      return id;
    });
    for(const face of scanTriangles(geometry.samples,geometry.step,first.intrinsics)){
      const triangle=face.map(i=>mapped[i]);
      if(spatial){
        if(triangle.includes(null) || new Set(triangle).size<3)continue;
        const key=triangle.slice().sort((a,b)=>a-b).join(',');
        if(faces.has(key))continue;
        faces.add(key);
      }
      model.triangles.push(triangle);
    }
  }
  return model;
}
