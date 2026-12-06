import { createDepthMap, depthColor } from './depth-map.mjs';
import { contain, distance } from './geometry.mjs';

const rgb=channels=>'rgb('+channels.map(Math.round).join(',')+')';

export function scanDepthLayers(model,photoView,factor,photoFactor) {
  const ranges=model.samples.map(sample=>distance(sample.xyz)*(factor??1)).sort((a,b)=>a-b);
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
  for (const sample of model.samples) {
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

export function paintScan(canvas,{image,layers,model,bounds,selected,target,reference,angle,pitch,shown,source,mode,measurement}) {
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
    const fit=contain(w-54,h,image.width,image.height);
    const x=(w-fit.width)/2+12,y=(h-fit.height)/2;
    ctx.drawImage(image,x,y,fit.width,fit.height);
    const layer=layers[source];
    if (layer) {
      ctx.globalAlpha=source==='photo'?.68:.82;
      ctx.imageSmoothingEnabled=false;
      ctx.drawImage(layer,x,y,fit.width,fit.height);
      ctx.globalAlpha=1;
    }
    const map=point=>[x+point.x*fit.width,y+point.y*fit.height];
    if (reference) {
      ctx.strokeStyle='#e9efcb';
      ctx.setLineDash([4,3]);
      drawPath(ctx,reference.map(map));
      ctx.setLineDash([]);
    }
    const markers=selected.length ? selected : target ? [target] : [];
    const vertices=markers.map(map);
    drawMarkers(ctx,vertices,mode==='area');
    if (mode!=='scale' && (source==='scan' || mode!=='range')) showMeasurement(ctx,vertices,measurement,w,h);
    return {image:{x,y,width:fit.width,height:fit.height}};
  }
  const unit=Math.min(w,h)*.82/bounds.extent;
  const project=(point)=>{
    const [x,y,z]=point.map((n,i)=>n-bounds.center[i]);
    const q=x*Math.sin(angle)+z*Math.cos(angle);
    return [w*.5+(x*Math.cos(angle)-z*Math.sin(angle))*unit,h*.49+(y*Math.cos(pitch)+q*Math.sin(pitch))*unit,
      q*Math.cos(pitch)-y*Math.sin(pitch)];
  };
  const rendered=model.samples.map(sample=>({sample,screen:project(sample.xyz)})).sort((a,b)=>b.screen[2]-a.screen[2]);
  for (const {sample,screen:[x,y]} of rendered) {
    const shade=Math.round(sample.tone*.39+75);
    ctx.fillStyle='rgb('+shade+','+(shade+54)+','+(shade+33)+')';
    ctx.fillRect(x-1,y-1,2.5,2.5);
  }
  if (reference?.every(point=>point.sample)) {
    ctx.strokeStyle='#eef4db';
    ctx.setLineDash([4,3]);
    drawPath(ctx,reference.map(point=>project(point.sample.xyz)));
    ctx.setLineDash([]);
  }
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
  return {rendered};
}
