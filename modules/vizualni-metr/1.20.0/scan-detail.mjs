import { cameraCenter, project, toCamera, toWorldDirection } from './geometry.mjs';
import { registerScanWindow, scanTriangles, transformView } from './scan-fusion.mjs';
import { reconstructScan } from './scan-geometry.mjs';

const norm=v=>Math.hypot(...v);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const sum=(a,b)=>a.map((v,i)=>v+b[i]);

export const inDetail=(point,region,factor=1)=>point.every((value,i)=>Math.abs(value-region.center[i])<=region.half*factor);

export function detailOutline(view,region) {
  const local=[-1,1].flatMap(x=>[-1,1].flatMap(y=>[-1,1].map(z=>
    toCamera(view,[x,y,z].map((v,i)=>region.center[i]+region.half*v)))));
  const pixels=local.filter(p=>p[2]>1e-4).map(p=>project(view,p));
  if (!pixels.length) return null;
  const min=key=>Math.max(0,Math.min(...pixels.map(p=>p[key])));
  const max=key=>Math.min(1,Math.max(...pixels.map(p=>p[key])));
  const bounds=[min('x'),min('y'),max('x'),max('y')];
  return bounds[0]<bounds[2] && bounds[1]<bounds[3]?bounds:null;
}

export function detailAnchors(model,region,records) {
  const available=new Set(records.filter(frame=>frame.image).map(frame=>frame.geometryIndex));
  const options=[];
  for (const pose of model.poses??[]) {
    if (!pose.verified || !available.has(pose.index)) continue;
    const local=toCamera(pose,region.center);
    const p=local[2]>0 && project(pose,local);
    if (!p || p.x<.025 || p.x>.975 || p.y<.025 || p.y>.975) continue;
    const score=Math.hypot(p.x-.5,p.y-.5)+.1*norm(local)/Math.max(region.half,.0001);
    options.push({pose,score});
  }
  options.sort((a,b)=>a.score-b.score);
  const picked=options.slice(0,1).map(item=>item.pose);
  while (picked.length && picked.length<3) {
    const next=options.filter(({pose})=>!picked.includes(pose)).map(item=>({...item,
      separation:Math.min(...picked.map(pose=>norm(sub(pose.position,item.pose.position))))}))
      .filter(item=>item.separation>region.half*.09)
      .sort((a,b)=>b.separation/(1+b.score)-a.separation/(1+a.score))[0];
    if (!next) break;
    picked.push(next.pose);
  }
  return picked.length===3?picked:[];
}

export function detailRegistration(views,anchors,region) {
  if (anchors.length!==3 || views.length<anchors.length ||
      Math.max(...anchors.map(a=>norm(sub(a.position,anchors[0].position))))<region.half*.17) return null;
  const match=registerScanWindow(anchors.map((global,i)=>({local:views[i],global})));
  return match && match.scale>=.05 && match.scale<=20?match:null;
}

export function reconstructDetail(views,anchors,region) {
  const transform=detailRegistration(views,anchors,region);
  if (!transform) return {aligned:false,samples:[],triangles:[]};
  const samples=[],triangles=[];
  const novel=views.slice(anchors.length).filter(view=>view.textureKey!=null);
  const viewsInScene=views.map(view=>({...transformView(view,transform),textureKey:view.textureKey}));
  for (const view of novel) {
    const sceneView=viewsInScene[views.indexOf(view)];
    const crop=detailOutline(sceneView,{...region,half:region.half*1.14});
    if (!crop) continue;
    const geometry=reconstructScan([view,...views.filter(other=>other!==view)],undefined,crop);
    if (!geometry) continue;
    const camera=cameraCenter(view);
    const mapped=geometry.samples.map(sample=>{
      const xyz=transform.point(sum(camera,toWorldDirection(view,sample.xyz)));
      if (!inDetail(xyz,region) || !xyz.every(Number.isFinite)) return -1;
      const index=samples.length;
      samples.push({...sample,xyz,textureKey:view.textureKey});
      return index;
    });
    for (const triangle of scanTriangles(geometry.samples,geometry.step,view.intrinsics)) {
      const face=triangle.map(id=>mapped[id]);
      if (face.every(id=>id>=0)) triangles.push(face);
    }
  }
  const textures=new Set(triangles.flatMap(face=>face.map(id=>samples[id].textureKey)));
  return {aligned:true,samples,triangles,texturePoses:viewsInScene.filter(view=>textures.has(view.textureKey))};
}

export function combineDetail(previous,addition,region) {
  if (!previous) return addition;
  const samples=previous.samples.slice(),triangles=previous.triangles.slice();
  const step=Math.max(region.half/90,1e-7);
  const key=p=>p.map(value=>Math.floor(value/step)).join(',');
  const known=new Map(samples.map((point,i)=>[key(point.xyz),i]));
  const mapped=addition.samples.map(point=>{
    const location=key(point.xyz);
    if (!known.has(location)) {known.set(location,samples.length);samples.push(point);}
    return known.get(location);
  });
  const faces=new Set(triangles.map(triangle=>triangle.slice().sort((a,b)=>a-b).join(',')));
  for (const triangle of addition.triangles) {
    const face=triangle.map(index=>mapped[index]);
    const id=face.slice().sort((a,b)=>a-b).join(',');
    if (new Set(face).size===3 && !faces.has(id)) {faces.add(id);triangles.push(face);}
  }
  return {aligned:true,samples,triangles,texturePoses:[...previous.texturePoses,...addition.texturePoses]};
}

export function mergeScanDetail(model,detail,region) {
  if (!detail?.aligned || detail.samples.length<24 || detail.triangles.length<8) return null;
  const supported=new Set(detail.triangles.flat());
  const step=Math.max(region.half/13,1e-7), bin=p=>p.map(value=>Math.floor(value/step));
  const occupied=new Map();
  for (const id of supported) {
    const sample=detail.samples[id],key=bin(sample.xyz).join(',');
    if (!occupied.has(key)) occupied.set(key,[]);
    occupied.get(key).push(sample.xyz);
  }
  const covered=xyz=>{
    if (!inDetail(xyz,region)) return false;
    const [x,y,z]=bin(xyz);
    for (let a=-1;a<=1;a++) for (let b=-1;b<=1;b++) for (let c=-1;c<=1;c++) {
      if (occupied.get([x+a,y+b,z+c].join(','))?.some(p=>norm(sub(p,xyz))<=step)) return true;
    }
    return false;
  };
  const perimeter=new Set();
  for (const face of model.triangles??[]) {
    if (face.some(id=>!inDetail(model.samples[id].xyz,region))) face.forEach(id=>perimeter.add(id));
  }
  const ids=new Map(), samples=[];
  model.samples.forEach((point,id)=>{
    if (perimeter.has(id) || !covered(point.xyz)) {ids.set(id,samples.length);samples.push(point);}
  });
  const mapMarks=marks=>marks.filter(mark=>ids.has(mark.id)).map(mark=>({...mark,id:ids.get(mark.id)}));
  const triangles=(model.triangles??[]).filter(face=>face.every(id=>ids.has(id))).map(face=>face.map(id=>ids.get(id)));
  const offset=samples.length;
  return {...model,samples:[...samples,...detail.samples],
    triangles:[...triangles,...detail.triangles.map(face=>face.map(id=>id+offset))],
    imageSamples:mapMarks(model.imageSamples??[]),
    observations:(model.observations??[]).map(view=>({...view,points:mapMarks(view.points)})),
    texturePoses:[...(model.texturePoses??[]),...detail.texturePoses]};
}

/** Intersect the orthographic view with the frontmost rendered triangle. */
export function pointOnScan(x,y,{faces,screenPoints,meshPoints,rendered}) {
  let nearest=Infinity, point=null;
  for (const [a,b,c] of faces) {
    const [p,q,r]=[screenPoints[a],screenPoints[b],screenPoints[c]];
    const d=(q[1]-r[1])*(p[0]-r[0])+(r[0]-q[0])*(p[1]-r[1]);
    if (Math.abs(d)<1e-8) continue;
    const u=((q[1]-r[1])*(x-r[0])+(r[0]-q[0])*(y-r[1]))/d;
    const v=((r[1]-p[1])*(x-r[0])+(p[0]-r[0])*(y-r[1]))/d;
    const w=1-u-v;
    if (Math.min(u,v,w)<0) continue;
    const z=u*p[2]+v*q[2]+w*r[2];
    if (z>=nearest) continue;
    nearest=z;
    point=meshPoints[a].xyz.map((value,i)=>value*u+meshPoints[b].xyz[i]*v+meshPoints[c].xyz[i]*w);
  }
  if (point) return point;
  nearest=22;
  for (const {sample,screen} of rendered) {
    const distance=Math.hypot(x-screen[0],y-screen[1]);
    if (distance<nearest) {nearest=distance;point=sample.xyz;}
  }
  return point;
}
