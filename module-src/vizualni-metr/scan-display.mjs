import { faceNormal, faceTexture } from './scan-surfaces.mjs';
import { createDepthMap, depthColor } from './depth-map.mjs';
import { contain, distance } from './geometry.mjs';

const rgb=channels=>'rgb('+channels.map(Math.round).join(',')+')';

export function scanDepthLayers(model,photoView,factor,photoFactor) {
  const imageSamples=model.imageSamples??model.samples;
  const ranges=(imageSamples.length?imageSamples:model.samples).map(sample=>distance(sample.xyz)*(factor??1)).sort((a,b)=>a-b);
  const near=ranges[Math.floor(ranges.length*.03)], far=ranges[Math.floor((ranges.length-1)*.97)];
  const canvas=document.createElement('canvas');
  canvas.width=model.width;
  canvas.height=model.height;
  const context=canvas.getContext('2d');
  // Give empty cells a distinct appearance. Supported samples overwrite only their own cell.
  context.fillStyle='#153e4540';
  context.fillRect(0,0,canvas.width,canvas.height);
  context.strokeStyle='#ebfbf38c';
  for (let x=-canvas.height;x<canvas.width;x+=7) {
    context.beginPath();
    context.moveTo(x,canvas.height);
    context.lineTo(x+canvas.height,0);
    context.stroke();
  }
  for (const sample of imageSamples) {
    context.fillStyle=rgb(depthColor(distance(sample.xyz)*(factor??1),near,far));
    const offset=Math.floor(model.step/2);
    context.fillRect(sample.x-offset,sample.y-offset,model.step,model.step);
  }
  const raw=photoView && createDepthMap(photoView,photoFactor,factor && photoFactor ? {near,far} : undefined);
  const photo=document.createElement('canvas');
  if (raw) {
    photo.width=raw.width;
    photo.height=raw.height;
    photo.getContext('2d').putImageData(new ImageData(raw.pixels,raw.width,raw.height),0,0);
  }
  return {scan:canvas,photo:raw ? photo : null,near,far,photoNear:raw?.near,photoFar:raw?.far};
}

export function scanBounds(model) {
  const limits=[0,1,2].map(axis=>{
    const sorted=model.samples.map(point=>point.xyz[axis]).sort((a,b)=>a-b);
    return [sorted[Math.floor(sorted.length*.025)],sorted[Math.floor((sorted.length-1)*.975)]];
  });
  const center=limits.map(([min,max])=>(min+max)/2);
  const extent=Math.max(1e-8,Math.hypot(...limits.map(([min,max])=>max-min)));
  return {center,extent};
}

function drawPath(ctx,positions,close=false) {
  ctx.beginPath();
  positions.forEach(([x,y],i)=>i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
  if (close) {ctx.closePath();ctx.fill();}
  ctx.stroke();
}

function showMeasurement(ctx,vertices,title,w,h) {
  if (!vertices.length || title==='—' || !title) return;
  const [x,y]=vertices.reduce(([x,y],[a,b])=>[x+a/vertices.length,y+b/vertices.length],[0,0]);
  ctx.font='600 12px system-ui';
  const width=ctx.measureText(title).width+14;
  const left=Math.max(29,Math.min(w-width-4,x-width/2));
  const top=Math.max(32,Math.min(h-25,y-36));
  ctx.beginPath();
  ctx.roundRect(left,top,width,22,5);
  ctx.fillStyle='#10241f9e';
  ctx.fill();
  ctx.fillStyle='#efffde';
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  ctx.fillText(title,left+width/2,top+11);
}

function drawMarkers(ctx,positions,closed) {
  ctx.strokeStyle='#c9ff80';
  ctx.fillStyle='#b7fa4348';
  ctx.lineWidth=2;
  if (positions.length>1) drawPath(ctx,positions,closed && positions.length>=3);
  for (const [i,[x,y]] of positions.entries()) {
    ctx.beginPath();
    ctx.arc(x,y,10,0,Math.PI*2);
    ctx.fillStyle='#10241fe0';
    ctx.fill();
    ctx.stroke();
    ctx.font='600 11px system-ui';
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.fillStyle='#e7ffd1';
    ctx.fillText(String.fromCharCode(65+i),x,y);
  }
}

export function scanProjection({width,height,origin,extent,zoom,angle,pitch}) {
  const unit=Math.min(width,height)*.88*zoom/extent;
  return point=>{
    const [x,y,z]=point.map((n,i)=>n-origin[i]);
    const q=x*Math.sin(angle)+z*Math.cos(angle);
    return [width*.5+(x*Math.cos(angle)-z*Math.sin(angle))*unit,height*.54+(y*Math.cos(pitch)-q*Math.sin(pitch))*unit,
      q*Math.cos(pitch)+y*Math.sin(pitch)];
  };
}

function drawCoordinates(ctx,project,origin,step,grids,front,width,height) {
  const directions=[0,1,2];
  if (!front) {
    grids.forEach((visible,axis)=>{
      if (!visible) return;
      const [a,b]=directions.filter(direction=>direction!==axis);
      ctx.strokeStyle=axis===1?'#8fbdac58':'#6aa59647';
      ctx.lineWidth=1;
      for (let i=-5;i<=5;i++) {
        for (const [parallel,perpendicular] of [[a,b],[b,a]]) {
          const start=origin.slice(), end=origin.slice();
          start[perpendicular]+=i*step;
          end[perpendicular]+=i*step;
          start[parallel]-=5*step;
          end[parallel]+=5*step;
          drawPath(ctx,[project(start),project(end)]);
        }
      }
    });
    return;
  }
  const colors=['#ffc2a4','#c7fa9a','#9de5ff'];
  const [x,y]=project(origin);
  directions.forEach(axis=>{
    const from=origin.slice(), to=origin.slice(), sign=axis===1?-1:1;
    from[axis]-=sign*step;
    to[axis]+=sign*4*step;
    ctx.strokeStyle=colors[axis];
    ctx.lineWidth=1.6;
    ctx.setLineDash([3,4]);
    drawPath(ctx,[project(from),[x,y]]);
    ctx.setLineDash([]);
    const [u,v]=project(to);
    drawPath(ctx,[[x,y],[u,v]]);
    ctx.font='700 13px system-ui';
    ctx.fillStyle=colors[axis];
    ctx.fillText('XYZ'[axis],Math.max(14,Math.min(width-14,u)),Math.max(13,Math.min(height-13,v-7)));
  });
  ctx.fillStyle='#edffdb';
  ctx.beginPath();
  ctx.arc(x,y,5,0,Math.PI*2);
  ctx.fill();
  ctx.font='700 13px system-ui';
  ctx.fillText('O',x-11,y-11);
}

function drawPhotoTriangle(ctx,screen,{image,uv}) {
  const [[u,v],[p,q],[r,s]]=uv, [[x,y],[a,b],[c,d]]=screen;
  const det=(p-u)*(s-v)-(r-u)*(q-v);
  if (Math.abs(det)<.01) return;
  const xx=((a-x)*(s-v)-(c-x)*(q-v))/det;
  const yx=((b-y)*(s-v)-(d-y)*(q-v))/det;
  const xy=((p-u)*(c-x)-(r-u)*(a-x))/det;
  const yy=((p-u)*(d-y)-(r-u)*(b-y))/det;
  ctx.save();
  ctx.beginPath();
  screen.forEach(([px,py],index)=>index?ctx.lineTo(px,py):ctx.moveTo(px,py));
  ctx.closePath();
  ctx.clip();
  ctx.transform(xx,yx,xy,yy,x-xx*u-xy*v,y-yx*u-yy*v);
  ctx.drawImage(image,0,0);
  ctx.restore();
}

function visibleMeshFaces(faces,screenPoints,points,width,height) {
  const skip=Math.max(1,Math.ceil(faces.length/3400));
  const visible=[];
  for (let index=0;index<faces.length;index+=skip) {
    const triangle=faces[index];
    const projected=triangle.map(id=>screenPoints[id]);
    if (projected.every(([x])=>x<0) || projected.every(([x])=>x>width) ||
        projected.every(([,y])=>y<0) || projected.every(([,y])=>y>height)) continue;
    const [a,b,c]=projected;
    const area=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    if (Math.abs(area)<.25) continue;
    const normal=faceNormal(triangle.map(id=>points[id].xyz));
    if (normal) visible.push({triangle,projected,normal,depth:a[2]+b[2]+c[2]});
  }
  return visible;
}

function drawMesh(ctx,faces,points,material,angle,pitch) {
  const light=[-.36+Math.sin(angle)*.42,-.49-Math.sin(pitch)*.29,-.66];
  faces.sort((a,b)=>b.depth-a.depth);
  ctx.lineWidth=.6;
  for (const {triangle,projected,normal} of faces) {
    const shade=Math.round(104+95*Math.min(1,Math.abs(normal.reduce((n,x,i)=>n+x*light[i],0))));
    ctx.fillStyle='rgb('+shade+','+(shade+12)+','+(shade+17)+')';
    ctx.strokeStyle=ctx.fillStyle;
    drawPath(ctx,projected,true);
    if (material) {
      const id=triangle.join(',');
      if (!material.cache.has(id)) material.cache.set(id,faceTexture(triangle,points,material));
      const texture=material.cache.get(id);
      if (texture) drawPhotoTriangle(ctx,projected,texture);
    }
  }
}

function drawDetailBox(ctx,region,project) {
  const corners=Array.from({length:8},(_,mask)=>project(region.center.map((value,i)=>value+((mask&(1<<i))?1:-1)*region.half)));
  ctx.lineWidth=1.5;
  ctx.setLineDash([5,4]);
  ctx.strokeStyle='#ffcb7d';
  corners.forEach((p,index)=>[1,2,4].forEach(side=>{if (!(index&side)) drawPath(ctx,[p,corners[index|side]]);}));
  ctx.setLineDash([]);
}

function drawCameraPath(ctx,project,poses,current) {
  let previous=null;
  ctx.lineWidth=1.6;
  ctx.strokeStyle='#ffcb7d';
  for (const pose of poses) {
    if (!pose.verified) {previous=null;continue;}
    const screen=project(pose.position);
    if (previous && pose.index!==previous.index+1) ctx.setLineDash([3,5]);
    if (previous) drawPath(ctx,[previous.screen,screen]);
    ctx.setLineDash([]);
    ctx.fillStyle=pose.index===current?'#fff5b3':'#ffb85d';
    ctx.beginPath();
    ctx.arc(screen[0],screen[1],pose.index===current?4:2.4,0,Math.PI*2);
    ctx.fill();
    previous={index:pose.index,screen};
  }
}

export function paintScan(canvas,{image,layers,model,bounds,selected,target,references,angle,pitch,zoom,origin,step,grids,layer,shown,source,mode,measurement,path,currentCamera,surfaces,material,area,coverage=[],newSince=Infinity,visibleHeight=canvas.clientHeight}) {
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if (!w || !h || !model) return null;
  const dpr=Math.min(2,window.devicePixelRatio || 1);
  canvas.width=Math.round(w*dpr);
  canvas.height=Math.round(h*dpr);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle='#0d211a';
  ctx.fillRect(0,0,w,h);
  const points=selected.filter(point=>point.sample);
  if (shown==='depth') {
    const fit=contain(w-54,visibleHeight,image.width,image.height);
    const x=(w-fit.width)/2+12,y=(visibleHeight-fit.height)/2;
    ctx.drawImage(image,x,y,fit.width,fit.height);
    const layer=layers[source];
    if (layer) {
      ctx.globalAlpha=source==='photo'?.68:.82;
      ctx.imageSmoothingEnabled=false;
      ctx.drawImage(layer,x,y,fit.width,fit.height);
      ctx.globalAlpha=1;
    }
    const map=point=>[x+point.x*fit.width,y+point.y*fit.height];
    ctx.strokeStyle='#e9efcb';
    ctx.setLineDash([4,3]);
    for (const reference of references) {
      if (!reference.points.every(point=>Number.isFinite(point.x) && Number.isFinite(point.y))) continue;
      const marks=reference.points.map(map);
      if (marks.length>1) drawPath(ctx,marks);
      else {
        const [u,v]=marks[0];
        ctx.strokeRect(u-4,v-4,8,8);
      }
    }
    ctx.setLineDash([]);
    const markers=(selected.length ? selected : target ? [target] : []).filter(point=>Number.isFinite(point.x) && Number.isFinite(point.y));
    const vertices=markers.map(map);
    drawMarkers(ctx,vertices,mode==='area');
    if (mode!=='scale' && (source==='scan' || mode!=='range')) showMeasurement(ctx,vertices,measurement,w,h);
    return {image:{x,y,width:fit.width,height:fit.height}};
  }
  const project=scanProjection({width:w,height:visibleHeight,origin,extent:bounds.extent,zoom,angle,pitch});
  const mesh=layer==='surface'?surfaces:null;
  const meshPoints=mesh?.points??model.samples;
  const screenPoints=meshPoints.map(sample=>project(sample.xyz));
  if (shown==='coords') drawCoordinates(ctx,project,origin,step,grids,false,w,h);
  const rendered=model.samples.map((sample,index)=>({sample,screen:screenPoints[index],id:index}));
  const faces=mesh?.faces??(layer==='mesh'?model.triangles??[]:[]);
  // Only drawn faces replace their vertices. Preserve points from faces omitted at preview resolution.
  const drawnFaces=visibleMeshFaces(faces,screenPoints,meshPoints,w,h);
  const covered=new Set();
  for (const {triangle} of drawnFaces) for (const id of triangle) covered.add(id);
  rendered.sort((a,b)=>b.screen[2]-a.screen[2]);
  ctx.globalAlpha=drawnFaces.length?.78:1;
  for (const {sample,screen:[x,y],id} of rendered) {
    if (covered.has(id) || x<-2 || y<-2 || x>w+2 || y>h+2) continue;
    const shade=Math.round(sample.tone*.39+75);
    ctx.fillStyle=id>=newSince?'#c2ff76':'rgb('+shade+','+(shade+54)+','+(shade+33)+')';
    ctx.fillRect(x-1,y-1,2.5,2.5);
  }
  ctx.globalAlpha=1;
  if (drawnFaces.length) drawMesh(ctx,drawnFaces,meshPoints,material,angle,pitch);
  if (area) drawDetailBox(ctx,area,project);
  if (shown==='coords') drawCoordinates(ctx,project,origin,step,grids,true,w,h);
  if (path?.length) drawCameraPath(ctx,project,path,currentCamera);
  ctx.setLineDash([4,3]);
  ctx.strokeStyle='#eef4db';
  for (const reference of references) {
    const marks=reference.points.map(point=>project(point.sample.xyz));
    if (marks.length>1) drawPath(ctx,marks);
    else {
      const [u,v]=marks[0];
      ctx.strokeRect(u-3,v-3,6,6);
    }
  }
  ctx.setLineDash([]);
  const vertices=points.map(point=>project(point.sample.xyz));
  if (mode==='range' && points.length) {
    ctx.strokeStyle='#b7fa43a0';
    ctx.setLineDash([5,4]);
    const camera=project([0,0,0]);
    drawPath(ctx,[camera,vertices[0]]);
    ctx.setLineDash([]);
    if (camera[0]>25 && camera[0]<w-25 && camera[1]>20 && camera[1]<h-18) {
      ctx.font='600 11px system-ui';
      ctx.fillStyle='#eaf4e9';
      ctx.fillText('Kamera',camera[0]+5,camera[1]-4);
    }
  }
  drawMarkers(ctx,vertices,mode==='area');
  if (mode!=='scale') showMeasurement(ctx,vertices,measurement,w,h);
  const coverageMarkers=[];
  ctx.save();
  ctx.font='700 13px system-ui';
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  for (const candidate of coverage) {
    const screen=project(candidate.center);
    const [x,y]=screen;
    if (x<15 || x>w-15 || y<15 || y>h-15) continue;
    coverageMarkers.push({candidate,screen});
    ctx.beginPath();
    ctx.arc(x,y,13,0,Math.PI*2);
    ctx.fillStyle='#0d211a';
    ctx.fill();
    ctx.strokeStyle=candidate.kind==='gap'?'#ffcd72':'#8de6ed';
    ctx.lineWidth=2;
    ctx.stroke();
    ctx.fillStyle=ctx.strokeStyle;
    ctx.fillText(String(candidate.number),x,y);
  }
  ctx.restore();
  return {rendered,faces,screenPoints,meshPoints,coverageMarkers};
}
