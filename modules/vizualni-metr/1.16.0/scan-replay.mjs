import { contain, project, toCamera } from './geometry.mjs';

export function scanFrameAt(frames,timeMs) {
  let lo=0,hi=frames.length;
  while (lo<hi) {
    const middle=(lo+hi)>>1;
    if (frames[middle].timeMs<=timeMs) lo=middle+1;
    else hi=middle;
  }
  return Math.max(0,lo-1);
}

export function projectScanPoints(model,pose,observations=[],columns=110) {
  if (!pose?.verified || !pose.width || !pose.height || pose.intrinsics.length!==9 || !model?.samples?.length) return [];
  const visible=new Map();
  const exact=new Map(observations.map(point=>[point.id,point]));
  const rows=Math.max(1,Math.round(columns*pose.height/pose.width));
  model.samples.forEach((sample,id)=>{
    const point=toCamera(pose,sample.xyz);
    if (!(point[2]>1e-8)) return;
    const matched=exact.get(id), image=matched?
      {x:(matched.x+.5)/pose.width,y:(matched.y+.5)/pose.height}:project(pose,point);
    if (!(image.x>=0 && image.x<1 && image.y>=0 && image.y<1)) return;
    const cell=Math.floor(image.y*rows)*columns+Math.floor(image.x*columns);
    const previous=visible.get(cell);
    const observation={...image,id,depth:point[2],tone:sample.tone,observed:Boolean(matched)};
    if (!previous || observation.depth<previous.depth) visible.set(cell,observation);
  });
  return [...visible.values()];
}

export function paintScanFrame(canvas,frame,{mode='mixed',projected=[],showTracks=true}={}) {
  const width=canvas.clientWidth,height=canvas.clientHeight;
  if (!width || !height || !frame) return;
  const dpr=Math.min(window.devicePixelRatio || 1,2);
  canvas.width=Math.round(width*dpr);
  canvas.height=Math.round(height*dpr);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle='#0a1c17';
  ctx.fillRect(0,0,width,height);
  const box=contain(width,height,frame.image.width,frame.image.height);
  const left=(width-box.width)/2,top=(height-box.height)/2;
  if (mode!=='cloud') ctx.drawImage(frame.image,left,top,box.width,box.height);
  if (mode==='image') return;
  ctx.save();
  ctx.beginPath();ctx.rect(left,top,box.width,box.height);ctx.clip();
  if (mode!=='cloud' && showTracks) {
    for (const point of frame.track?.points??[]) {
      ctx.strokeStyle=point.age>1?'#ffe08c':'#f5fff693';
      ctx.lineWidth=1;
      ctx.strokeRect(left+point.x*box.width-1.6,top+point.y*box.height-1.6,3.2,3.2);
    }
  }
  for (const point of projected) {
    const x=left+point.x*box.width,y=top+point.y*box.height;
    const brightness=Math.round(point.tone*.45+100);
    ctx.fillStyle=mode==='mixed'?(point.observed?'#c3ff80':'#73e8b99c'):
      'rgb('+brightness+','+Math.min(255,brightness+45)+','+(brightness+30)+')';
    const radius=mode==='mixed' && !point.observed?1.1:1.55;
    ctx.fillRect(x-radius,y-radius,radius*2,radius*2);
  }
  ctx.restore();
}
