import { cameraCenter, project, ray, toCamera, toWorldDirection } from './geometry.mjs';

const gridSize=48;
const minComponent=5;
const median=values=>values[Math.floor(values.length/2)];
const adjacent=(id,width,height)=>{
  const x=id%width,y=(id/width)|0;
  return [x>0?id-1:-1,x+1<width?id+1:-1,y>0?id-width:-1,y+1<height?id+width:-1];
};

function depthGrid(model,pose,width,height) {
  const size=width*height,depth=new Float32Array(size),weak=new Uint8Array(size);
  const projected=model.samples.map(({xyz,observations})=>{
    const point=toCamera(pose,xyz);
    if(!(point[2]>1e-5))return null;
    const {x,y}=project(pose,point);
    return [x*width,y*height,1/point[2],observations===1];
  });
  for (const [a,b,c] of model.triangles) {
    const p=projected[a],q=projected[b],r=projected[c];
    if(!p||!q||!r)continue;
    const left=Math.max(0,Math.ceil(Math.min(p[0],q[0],r[0])-.5));
    const right=Math.min(width-1,Math.floor(Math.max(p[0],q[0],r[0])-.5));
    const top=Math.max(0,Math.ceil(Math.min(p[1],q[1],r[1])-.5));
    const bottom=Math.min(height-1,Math.floor(Math.max(p[1],q[1],r[1])-.5));
    const det=(q[1]-r[1])*(p[0]-r[0])+(r[0]-q[0])*(p[1]-r[1]);
    if(Math.abs(det)<1e-8)continue;
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const u=((q[1]-r[1])*(x+.5-r[0])+(r[0]-q[0])*(y+.5-r[1]))/det;
      const v=((r[1]-p[1])*(x+.5-r[0])+(p[0]-r[0])*(y+.5-r[1]))/det;
      const w=1-u-v;
      if(u<0||v<0||w<0)continue;
      const current=u*p[2]+v*q[2]+w*r[2],id=y*width+x;
      if(current<=depth[id])continue;
      depth[id]=current;
      weak[id]=p[3]&&q[3]&&r[3]?1:0;
    }
  }
  return {depth,weak};
}

function components(flags,width,height) {
  const visited=new Uint8Array(flags.length),out=[];
  for(let id=0;id<flags.length;id++){
    if(!flags[id]||visited[id])continue;
    const group=[id],perimeter=new Set();
    let external=false;
    visited[id]=1;
    for(let p=0;p<group.length;p++)for(const peer of adjacent(group[p],width,height)){
      if(peer<0){external=true;continue;}
      if(!flags[peer])perimeter.add(peer);
      else if(!visited[peer]){visited[peer]=1;group.push(peer);}
    }
    out.push({group,perimeter:[...perimeter],external});
  }
  return out;
}

function proposals(model,pose,extent) {
  const aspect=pose.width/pose.height;
  const width=Math.max(12,Math.round(gridSize*Math.min(1,aspect)));
  const height=Math.max(12,Math.round(gridSize*Math.min(1,1/aspect)));
  const {depth,weak}=depthGrid(model,pose,width,height);
  const camera=cameraCenter(pose);
  const out=[];
  const flags=Array.from(depth,d=>!d);
  for(const [kind,bits] of [['gap',flags],['weak',weak]])for(const {group,perimeter,external} of components(bits,width,height)){
    if(group.length<minComponent || group.length>width*height*.11||external)continue;
    const neighborhood=(kind==='gap'?perimeter:group).map(id=>depth[id]).filter(Boolean).map(d=>1/d).sort((a,b)=>a-b);
    if(neighborhood.length<5)continue;
    const z=median(neighborhood);
    // Depth jumps at silhouettes do not make a safe anchor for an inferred gap.
    if(kind==='gap'&&(neighborhood[Math.floor(neighborhood.length*.85)]-neighborhood[Math.floor(neighborhood.length*.15)])/z>.18)continue;
    const xs=group.map(id=>id%width),ys=group.map(id=>(id/width)|0);
    const u=(xs.reduce((a,b)=>a+b)/xs.length+.5)/width;
    const v=(ys.reduce((a,b)=>a+b)/ys.length+.5)/height;
    const direction=ray({x:u,y:v},pose.intrinsics,pose.width,pose.height);
    const center=toWorldDirection(pose,direction.map(value=>value*z)).map((value,i)=>value+camera[i]);
    const half=Math.min(extent*.20,Math.max(extent*.04,z*.7*Math.max(
      (Math.max(...xs)-Math.min(...xs)+1)*pose.width/width/pose.intrinsics[0],
      (Math.max(...ys)-Math.min(...ys)+1)*pose.height/height/pose.intrinsics[4])));
    out.push({center,half,kind,cells:group.length});
  }
  return out;
}

/** Cheap coverage hints from existing faces. A missing patch is a proposal, never a reconstructed surface. */
export function scanCoverageHints(model,records,extent) {
  if(!(extent>0)||!model.triangles?.length)return [];
  const usable=new Set(records.filter(frame=>frame.image).map(frame=>frame.geometryIndex));
  const cameras=(model.poses??[]).filter(pose=>pose.verified&&usable.has(pose.index)&&pose.width>0&&pose.height>0&&
    pose.intrinsics?.[0]>0&&pose.intrinsics?.[4]>0);
  if(cameras.length<3)return [];
  const shortlist=[.20,.50,.80].map(position=>cameras[Math.floor(position*(cameras.length-1))]);
  const all=[...new Set(shortlist)].flatMap(pose=>proposals(model,pose,extent));
  all.sort((a,b)=>Number(b.kind==='gap')-Number(a.kind==='gap')||b.cells-a.cells);
  const chosen=[];
  for(const candidate of all){
    if(chosen.some(other=>Math.hypot(...other.center.map((v,i)=>v-candidate.center[i]))<Math.max(other.half,candidate.half)))continue;
    chosen.push(candidate);
    if(chosen.length>=12)break;
  }
  return chosen;
}
