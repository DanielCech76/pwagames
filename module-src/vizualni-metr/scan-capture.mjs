const size=72;
export const scanFrameLimit=50;

export function scanCaptureSettings(rate,limit) {
  if (!Number.isFinite(rate) || rate<.5 || rate>5 ||
      !Number.isInteger(limit) || limit<3 || limit>scanFrameLimit) return null;
  return {rate,limit,interval:1000/rate};
}

export function frameQuality(video) {
  const canvas=document.createElement('canvas');
  canvas.width=size;
  const width=video.videoWidth??video.width,height=video.videoHeight??video.height;
  canvas.height=Math.min(140,Math.max(42,Math.round(size*height/width)));
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(video,0,0,canvas.width,canvas.height);
  const rgba=context.getImageData(0,0,canvas.width,canvas.height).data;
  const pixels=Uint8Array.from({length:rgba.length/4},(_,i)=>(rgba[4*i]*3+rgba[4*i+1]*6+rgba[4*i+2])/10);
  let edge=0;
  for (let y=1;y<canvas.height;y++) {
    for (let x=1;x<size;x++) {
      const i=y*size+x;
      edge+=Math.abs(pixels[i]-pixels[i-1])+Math.abs(pixels[i]-pixels[i-size]);
    }
  }
  return {pixels,height:canvas.height,detail:edge/(pixels.length*2)};
}

export function scanFrameChange(first,next) {
  if (next.detail<2.8) return 'detail';
  if (!first) return 'accept';
  if (next.height!==first.height) return 'orientation';
  const motions=[];
  for (let y=12;y<first.height-11;y+=11) {
    for (let x=12;x<size-11;x+=10) {
      const pattern=patch(first.pixels,x,y);
      if (!pattern) continue;
      let best=-1, shift;
      const candidates=[];
      for (let dy=-7;dy<=7;dy++) {
        for (let dx=-7;dx<=7;dx++) {
          const candidate=patch(next.pixels,x+dx,y+dy);
          if (!candidate) continue;
          const score=pattern.reduce((sum,n,i)=>sum+n*candidate[i],0);
          candidates.push({dx,dy,score});
          if (score>best) {best=score;shift={dx,dy};}
        }
      }
      if (best>.87 && !candidates.some(item=>item.score>best-.04 &&
        Math.hypot(item.dx-shift.dx,item.dy-shift.dy)>2)) motions.push(Math.hypot(shift.dx,shift.dy));
    }
  }
  motions.sort((a,b)=>a-b);
  if (motions.length>=4 && motions[Math.floor(motions.length*.75)]>=1.4) return 'accept';
  // Large coherent depth changes may affect only a small foreground region.
  // Brightness changes alone should not be mistaken for a new view.
  let signed=0, absolute=0;
  for (const [i,value] of next.pixels.entries()) {
    const delta=value-first.pixels[i];
    signed+=delta;
    absolute+=Math.abs(delta);
  }
  const average=(absolute-Math.abs(signed))/next.pixels.length;
  if (average>=2.5 && average<19) return 'accept';
  return motions.length>=4?'move':'overlap';
}

function patch(pixels,x,y) {
  const values=[];
  for (const dy of [-3,0,3]) for (const dx of [-3,0,3]) values.push(pixels[(y+dy)*size+x+dx]);
  const mean=values.reduce((sum,n)=>sum+n,0)/values.length;
  const centered=values.map(n=>n-mean);
  const energy=Math.hypot(...centered);
  return energy>23 ? centered.map(n=>n/energy) : null;
}

export function grabScanFrame(video) {
  const scale=Math.min(1,720/Math.max(video.videoWidth,video.videoHeight));
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(video.videoWidth*scale);
  canvas.height=Math.round(video.videoHeight*scale);
  canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
  return canvas;
}

export function decodedFrame(video,event,signal) {
  return new Promise((resolve,reject)=>{
    const ended=()=>finish(new Error('Video se nepodařilo načíst.'));
    const cancelled=()=>finish(new DOMException('Přerušeno','AbortError'));
    const loaded=()=>finish();
    const timer=setTimeout(ended,8000);
    function finish(error) {
      clearTimeout(timer);
      video.removeEventListener(event,loaded);
      video.removeEventListener('error',ended);
      signal.removeEventListener('abort',cancelled);
      if (error) reject(error);
      else resolve();
    }
    video.addEventListener(event,loaded,{once:true});
    video.addEventListener('error',ended,{once:true});
    signal.addEventListener('abort',cancelled,{once:true});
    if (signal.aborted) cancelled();
  });
}

export function scanTrackingFrame(image,index) {
  const factor=Math.min(1,156/Math.max(image.width,image.height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(16,Math.round(image.width*factor));
  canvas.height=Math.max(16,Math.round(image.height*factor));
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(image,0,0,canvas.width,canvas.height);
  const rgba=context.getImageData(0,0,canvas.width,canvas.height).data;
  const gray=new Uint8Array(rgba.length/4);
  for (let i=0;i<gray.length;i++) gray[i]=(77*rgba[4*i]+150*rgba[4*i+1]+29*rgba[4*i+2])>>8;
  return {index,width:canvas.width,height:canvas.height,gray};
}
