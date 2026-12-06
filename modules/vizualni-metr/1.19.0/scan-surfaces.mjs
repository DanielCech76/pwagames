import { project, toCamera } from './geometry.mjs';

const sub=(a,b)=>a.map((n,i)=>n-b[i]);
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=p=>Math.hypot(...p);
const unit=p=>{const span=norm(p);return span>1e-10?p.map(x=>x/span):null;};

export function faceNormal(points) {
  return unit(cross(sub(points[1],points[0]),sub(points[2],points[0])));
}

/** Fill small gaps in well-supported planes. The measured samples retain their original coordinates. */
export function scanSurfaces(model,extent) {
  const measured=model.samples, source=model.triangles??[];
  const result={points:measured,faces:source,planes:0};
  if (source.length<12 || measured.length<35 || !(extent>0)) return result;
  const stride=Math.max(1,Math.ceil(source.length/240));
  const probes=measured.filter((_,i)=>i%Math.max(1,Math.ceil(measured.length/4500))===0);
  const tolerance=extent*.007;
  const candidates=[];
  for (let i=0;i<source.length;i+=stride) {
    const points=source[i].map(index=>measured[index].xyz), normal=faceNormal(points);
    if (!normal) continue;
    const level=dot(normal,points[0]), support=probes.filter(point=>Math.abs(dot(normal,point.xyz)-level)<=tolerance);
    if (support.length>=Math.max(24,probes.length*.055)) candidates.push({normal,level,count:support.length});
  }
  candidates.sort((a,b)=>b.count-a.count);
  const planes=[];
  for (const candidate of candidates) {
    if (planes.some(p=>Math.abs(dot(p.normal,candidate.normal))>.97 &&
        Math.abs(p.level-Math.sign(dot(p.normal,candidate.normal))*candidate.level)<tolerance*3)) continue;
    planes.push(candidate);
    if (planes.length>=8) break;
  }
  if (!planes.length) return result;
  const members=measured.map(({xyz})=>planes.findIndex(plane=>Math.abs(dot(xyz,plane.normal)-plane.level)<=tolerance));
  const points=measured.map((point,index)=>{
    const plane=planes[members[index]];
    if (!plane) return point;
    const residual=dot(point.xyz,plane.normal)-plane.level;
    return {...point,xyz:point.xyz.map((x,i)=>x-residual*plane.normal[i])};
  });
  const faces=source.slice();
  const keys=new Set(faces.map(face=>face.slice().sort((a,b)=>a-b).join(',')));
  const step=Math.max(extent/76,1e-8);
  planes.forEach((plane,which)=>{
    const right=unit(cross(plane.normal,Math.abs(plane.normal[1])<.9?[0,1,0]:[1,0,0]));
    const up=cross(right,plane.normal), bins=new Map();
    const key=(x,y)=>x+','+y;
    points.forEach(({xyz},id)=>{
      if (members[id]!==which) return;
      const a=dot(xyz,right)/step,b=dot(xyz,up)/step,x=Math.round(a),y=Math.round(b);
      const score=Math.hypot(a-x,b-y), k=key(x,y);
      if (!bins.has(k) || score<bins.get(k).score) bins.set(k,{x,y,id,score});
    });
    for (const {x,y,id} of bins.values()) {
      const a=bins.get(key(x+1,y))?.id,b=bins.get(key(x,y+1))?.id,d=bins.get(key(x+1,y+1))?.id;
      for (const face of [[id,a,b],[a,d,b]]) {
        if (face.some(i=>i==null) || !face.every((i,k)=>norm(sub(points[i].xyz,points[face[(k+1)%3]].xyz))<step*2.7)) continue;
        const id=face.slice().sort((p,q)=>p-q).join(',');
        if (!keys.has(id)) {keys.add(id);faces.push(face);}
      }
    }
  });
  return {points,faces,planes:planes.length};
}

export function scanTextureSources(model,records,details) {
  const frames=new Map(records.map(frame=>[frame.geometryIndex,frame.image]));
  const votes=new Map();
  for (const observation of model.observations??[]) {
    for (const {id} of observation.points) {
      if (!votes.has(id)) votes.set(id,new Set());
      votes.get(id).add(observation.index);
    }
  }
  const sources=new Map();
  for (const pose of model.poses??[]) if (pose.verified && frames.has(pose.index)) {
    sources.set(pose.index,{pose,image:frames.get(pose.index)});
  }
  for (const pose of model.texturePoses??[]) if (details.has(pose.textureKey)) {
    sources.set(pose.textureKey,{pose,image:details.get(pose.textureKey)});
  }
  return {sources,votes};
}

export function faceTexture(triangle,points,{sources,votes}) {
  const ids=new Map();
  for (const id of triangle) {
    const textureKey=points[id].textureKey;
    if (textureKey!=null) ids.set(textureKey,(ids.get(textureKey)??0)+3);
    for (const key of votes.get(id)??[]) ids.set(key,(ids.get(key)??0)+1);
  }
  let best=null,high=0;
  const xyz=triangle.map(id=>points[id].xyz), normal=faceNormal(xyz);
  if (!normal) return null;
  for (const [key,support] of ids) {
    const {pose,image}=sources.get(key)??{};
    if (!pose || !image?.width) continue;
    const alignment=Math.abs(dot(normal,unit(sub(xyz[0],pose.position))??[0,0,0]));
    if (alignment<.12) continue;
    const local=xyz.map(point=>toCamera(pose,point));
    if (local.some(point=>point[2]<=0)) continue;
    const footprint=local.map(point=>project(pose,point));
    if (footprint.some(({x,y})=>x<0 || y<0 || x>1 || y>1)) continue;
    const score=support*alignment/Math.sqrt(local[0][2]);
    if (score>high) {
      high=score;
      best={image,uv:footprint.map(({x,y})=>[x*image.width,y*image.height])};
    }
  }
  return best;
}
