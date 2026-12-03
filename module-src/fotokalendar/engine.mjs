const vendor = new URL('./vendor/', import.meta.url);
let faceModel;

function loadScript(path) {
  return new Promise((resolve,reject) => {
    const script=document.createElement('script');
    script.src=new URL(path,vendor).href;
    script.onload=resolve;
    script.onerror=()=>reject(new Error('Nelze načíst '+path));
    document.head.append(script);
  });
}

function getFaceModel() {
  faceModel ??= (async () => {
    await loadScript('tf/tf.min.js');
    await tf.setBackend('cpu');
    await tf.ready();
    await loadScript('tf/face-detection.min.js');
    await loadScript('tf/face-landmarks-detection.min.js');
    return faceLandmarksDetection.createDetector(faceLandmarksDetection.SupportedModels.MediaPipeFaceMesh, {
      runtime:'tfjs', maxFaces:8, refineLandmarks:true,
      detectorModelUrl:new URL('tf/detect/model.json',vendor).href,
      landmarkModelUrl:new URL('tf/mesh/model.json',vendor).href,
    });
  })();
  return faceModel;
}

export async function inspectFaces(canvas) {
  const model=await getFaceModel();
  model.reset();
  const detected=await model.estimateFaces(canvas,{flipHorizontal:false,staticImageMode:true});
  return detected.map(({keypoints,box},id)=>{
    const left=Math.max(0,box.xMin/canvas.width),top=Math.max(0,box.yMin/canvas.height);
    const right=Math.min(1,box.xMax/canvas.width),bottom=Math.min(1,box.yMax/canvas.height);
    const rightEye=readEye(keypoints,[33,133],[160,144],[158,153],468);
    const leftEye=readEye(keypoints,[362,263],[385,380],[387,373],473);
    const states=[leftEye.state,rightEye.state];
    const gaze=gazeEstimate(leftEye,rightEye);
    const region=document.createElement('canvas');
    region.width=96;region.height=96;
    if(right>left && bottom>top)region.getContext('2d').drawImage(canvas,left*canvas.width,top*canvas.height,(right-left)*canvas.width,(bottom-top)*canvas.height,0,0,96,96);
    const {light,contrast,sharpness}=imageStats(region,false);
    return {id,left,top,right,bottom,states,gaze,light,contrast,sharpness,size:(right-left)*(bottom-top)};
  }).filter(face=>face.size>0).sort((a,b)=>b.size-a.size);
}

function readEye(points,corners,edge1,edge2,irisIndex) {
  const dist=(i,j)=>Math.hypot(points[i].x-points[j].x,points[i].y-points[j].y);
  const width=dist(...corners);
  if(width<11)return {state:'nejisté',offset:null};
  const ratio=(dist(...edge1)+dist(...edge2))/(2*width);
  const state=ratio<.13?'zavřené':ratio>.22?'otevřené':'nejisté';
  const iris=points[irisIndex];
  if(!iris || state!=='otevřené')return {state,offset:null};
  const a=points[corners[0]],b=points[corners[1]];
  const offset=((iris.x-a.x)*(b.x-a.x)+(iris.y-a.y)*(b.y-a.y))/(width*width)-.5;
  return {state,offset};
}

function gazeEstimate(left,right) {
  if(left.offset===null || right.offset===null)return 'nejistý';
  if(Math.abs(left.offset)<.10 && Math.abs(right.offset)<.10)return 'spíš k objektivu';
  if(Math.sign(left.offset)===Math.sign(right.offset) && Math.min(Math.abs(left.offset),Math.abs(right.offset))>.16)return 'spíš stranou';
  return 'nejistý';
}

export function canvasFor(image, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function loadImage(src) {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

export async function inspectPhoto(image, file) {
  const small = canvasFor(image, 256);
  const stats = imageStats(small);
  const month = await captureMonth(file);
  let faces = [];
  let faceError = false;
  try {
    faces = await inspectFaces(canvasFor(image, 1100));
  } catch (error) {
    faceError = true;
    console.warn('Model tváří se nepodařilo použít.', error);
  }
  return {stats, month, faces, faceError};
}

async function captureMonth(file) {
  try {
    const date = await globalThis.exifr?.parse(file, ['DateTimeOriginal','CreateDate']);
    return (date?.DateTimeOriginal || date?.CreateDate)?.getMonth() ?? null;
  } catch {
    return null;
  }
}

function imageStats(canvas, inspectLines=true) {
  const {width:w, height:h} = canvas;
  const pixels = canvas.getContext('2d').getImageData(0,0,w,h).data;
  const luma = new Float32Array(w*h);
  let sum = 0, squares = 0;
  const colors = {snow:0, cool:0, green:0, warm:0, pink:0, red:0};
  for (let i=0; i<luma.length; i++) {
    const r=pixels[i*4], g=pixels[i*4+1], b=pixels[i*4+2];
    const y=.2126*r+.7152*g+.0722*b;
    luma[i]=y; sum+=y; squares+=y*y;
    if (y>205 && Math.max(r,g,b)-Math.min(r,g,b)<37) colors.snow++;
    if (b>r*1.12 && b>g*1.04 && y>85) colors.cool++;
    if (g>r*1.1 && g>b*1.15 && y>50) colors.green++;
    if (r>g*1.13 && g>b*1.17 && y>66) colors.warm++;
    if (r>g*1.13 && b>g*1.04 && y>112) colors.pink++;
    if (r>g*1.45 && r>b*1.45 && y>58) colors.red++;
  }
  for(const key of Object.keys(colors)) colors[key] /= luma.length;
  let edges=0,count=0;
  for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){
    const i=y*w+x;
    const lap=4*luma[i]-luma[i-1]-luma[i+1]-luma[i-w]-luma[i+w];
    edges+=lap*lap; count++;
  }
  const light=sum/luma.length, contrast=Math.sqrt(Math.max(0,squares/luma.length-light*light));
  const sharpness=Math.sqrt(edges/Math.max(1,count));
  return {light,contrast,sharpness,colors,angle:inspectLines?horizon(luma,w,h):null};
}

// Hledá dlouhou, téměř vodorovnou hranu. Výsledek je vodítko k ruční kontrole.
function horizon(luma,w,h){
  if(w<80 || h<60) return null;
  const left=Math.round(w*.12), right=Math.round(w*.88), span=right-left;
  let best={score:0, angle:0};
  for(let angle=-7;angle<=7;angle++){
    const slope=Math.tan(angle*Math.PI/180);
    for(let start=Math.round(h*.28);start<Math.round(h*.68);start+=2){
      let positive=0,negative=0;
      for(let x=left;x<right;x+=2){
        const y=Math.round(start+(x-w/2)*slope);
        if(y<2 || y>=h-2)continue;
        const diff=luma[(y+2)*w+x]-luma[(y-2)*w+x];
        if(diff>22)positive++;
        if(diff< -22)negative++;
      }
      const score=Math.max(positive,negative)/(span/2);
      if(score>best.score)best={score,angle};
    }
  }
  return best.score>=.71 ? best.angle : null;
}

export const themes=[
  {snow:1,cool:.6},{snow:1,cool:.4},{green:.45,warm:.3},{pink:1,green:.5},
  {green:1,pink:.4},{green:.8,cool:.4},{cool:1,green:.25},{warm:1,green:.2},
  {warm:.65,red:.5},{warm:1,red:.25},{warm:.47,cool:.15},{snow:.4,red:1}
];

export function seasonScore(photo, month) {
  const analysis=photo.analysis;
  const palette=Object.entries(themes[month]).reduce((score,[name,weight])=>score + (analysis?.stats.colors[name] || 0)*weight,0);
  const tag=photo.preferredMonth;
  if(tag===month) return 52 + palette*10;
  if(tag!==null && tag!==undefined) return -28+palette*10;
  if(analysis?.month===null || analysis?.month===undefined) return palette*36;
  const diff=Math.abs(analysis.month-month);
  const distance=Math.min(diff,12-diff);
  return 16-Math.min(distance,4)*5+palette*36;
}

export function relevantFaces(photo) {
  const faces=photo.analysis?.faces || [];
  if(!photo.faceIds) return faces.slice(0,2);
  return faces.filter(face=>photo.faceIds.includes(face.id));
}

export function qualityScore(photo) {
  const stats=photo.analysis?.stats;
  if(!stats) return 0;
  const faces=relevantFaces(photo);
  return Math.min(14,stats.sharpness*.55) + Math.min(stats.contrast/8,9)
    + (faces.length ? Math.min(...faces.map(f=>Math.min(f.sharpness*.22,7)-Math.abs(f.light-145)*.055)) : 0)
    - Math.abs(stats.light-132)*.06 + (faces.length===2?18:-6)
    - faces.flatMap(face=>face.states).reduce((score,state)=>score+(state==='zavřené'?14:state==='nejisté'?4:0),0);
}

// Poloha vychází z rezervy kolem obou tváří, středu skupiny a výšky očí dle zlatého řezu.
export function suggestCrop(photo, ratio) {
  const faces=relevantFaces(photo);
  if(!faces.length) return {x:50,y:50,fits:true,score:0};
  const cropW=Math.min(1,photo.height*ratio/photo.width);
  const cropH=Math.min(1,photo.width/ratio/photo.height);
  const left=Math.min(...faces.map(f=>f.left)), right=Math.max(...faces.map(f=>f.right));
  const top=Math.min(...faces.map(f=>f.top)), bottom=Math.max(...faces.map(f=>f.bottom));
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
  const candidates=[0,.25,.5,.75,1];
  const eyeY=faces.reduce((total,f)=>total+f.top+.4*(f.bottom-f.top),0)/faces.length;
  const targetX=((left+right)/2-cropW/2)/Math.max(.0001,1-cropW);
  const targetY=(eyeY-cropH*.382)/Math.max(.0001,1-cropH);
  const xs=[...candidates,clamp(targetX,0,1)];
  const ys=[...candidates,clamp(targetY,0,1)];
  let best={score:-Infinity};
  for(const x of xs)for(const y of ys){
    const l=x*(1-cropW), t=y*(1-cropH);
    const safety=Math.min((left-l)/cropW,(l+cropW-right)/cropW,(top-t)/cropH,(t+cropH-bottom)/cropH);
    const center=((left+right)/2-l)/cropW;
    const eyes=(eyeY-t)/cropH;
    const score=Math.min(safety,.12)*160-Math.abs(center-.5)*18-Math.abs(eyes-.382)*14;
    if(score>best.score)best={x:x*100,y:y*100,score,fits:safety>=.025};
  }
  return best;
}

const cropFormats = Object.freeze({portrait:[2,3], portrait45:[4,5], square:[1,1]});

export function cropAspect(crop) {
  return crop.ratio==='custom'
    ? [crop.customWidth,crop.customHeight]
    : cropFormats[crop.ratio] || cropFormats.portrait;
}

export function validCropAspect(width,height) {
  if(![width,height].every(value=>Number.isInteger(value) && value>=1 && value<=1000))return false;
  return width/height>=.1 && width/height<=10;
}

function divisor(a,b) {
  while(b)[a,b]=[b,a%b];
  return a;
}

export function geometry(photo, {aspect:[width,height], x, y, angle, magnification=1}) {
  const ratio=width/height;
  const cropWidth=Math.min(photo.width,photo.height*ratio)/magnification;
  const cropHeight=cropWidth/ratio;
  const radians=angle*Math.PI/180;
  const cos=Math.abs(Math.cos(radians)),sin=Math.abs(Math.sin(radians));
  // Project the four rotated frame corners onto the source axes before allowing a move.
  const projectedWidth=cropWidth*cos+cropHeight*sin;
  const projectedHeight=cropWidth*sin+cropHeight*cos;
  const zoom=Math.max(1,projectedWidth/photo.width,projectedHeight/photo.height);
  const spanX=Math.max(0,photo.width-projectedWidth/zoom);
  const spanY=Math.max(0,photo.height-projectedHeight/zoom);
  const gcd=divisor(width,height);
  const unitWidth=width/gcd,unitHeight=height/gcd;
  const units=Math.floor(Math.min(cropWidth/zoom/unitWidth,cropHeight/zoom/unitHeight)+1e-8);
  const outWidth=units ? units*unitWidth : Math.max(1,Math.floor(cropWidth/zoom));
  const outHeight=units ? units*unitHeight : Math.max(1,Math.floor(cropHeight/zoom));
  return {zoom,cropWidth,cropHeight,spanX,spanY,
    left:(photo.width-cropWidth)/2+spanX*(x/100-.5),
    top:(photo.height-cropHeight)/2+spanY*(y/100-.5),
    outWidth,outHeight};
}

export const neutralCurve=Object.freeze([25,50,75]);

export function toneTable({brightness=0, contrast=0, curve=neutralCurve}={}) {
  if(!brightness && !contrast && curve.every((value,i)=>value===neutralCurve[i]))return null;
  const stops=[0,...curve,100];
  const gain=2**(brightness/100),slope=2**(contrast/100);
  return Uint8Array.from({length:256},(_,i)=>{
    const value=Math.min(1,Math.max(0,(i/255*gain-.5)*slope+.5))*4;
    const k=Math.min(3,Math.floor(value));
    return Math.round((stops[k]+(stops[k+1]-stops[k])*(value-k))*2.55);
  });
}

function applyTone(ctx,width,height,settings) {
  const table=toneTable(settings);
  if(!table)return;
  // Process strips to avoid allocating a second full-resolution photo buffer.
  for(let y=0;y<height;y+=256){
    const scan=ctx.getImageData(0,y,width,Math.min(256,height-y));
    const pixels=scan.data;
    for(let i=0;i<pixels.length;i+=4){
      pixels[i]=table[pixels[i]];
      pixels[i+1]=table[pixels[i+1]];
      pixels[i+2]=table[pixels[i+2]];
    }
    ctx.putImageData(scan,0,y);
  }
}

export async function jpegCrop(photo, settings) {
  const image=await loadImage(photo.src);
  const {zoom,left,top,cropWidth,cropHeight,outWidth,outHeight}=geometry(photo,settings);
  const canvas=document.createElement('canvas');
  canvas.width=outWidth;canvas.height=outHeight;
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff';ctx.fillRect(0,0,outWidth,outHeight);
  ctx.imageSmoothingQuality='high';
  ctx.translate(outWidth/2,outHeight/2);
  ctx.rotate(settings.angle*Math.PI/180);
  ctx.scale(zoom*outWidth/cropWidth,zoom*outHeight/cropHeight);
  ctx.drawImage(image,-left-cropWidth/2,-top-cropHeight/2);
  applyTone(ctx,outWidth,outHeight,settings);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    canvas.width=canvas.height=1;
    if(blob?.type==='image/jpeg')resolve(blob);
    else reject(new Error('JPEG se nepodařilo vytvořit.'));
  },'image/jpeg',.98));
}

// Přiřazení s maximálním součtem vah, včetně prázdných pozic při nedostatku fotek.
export function assign(scores) {
  const rows=scores.length;
  if(!rows)return [];
  const columns=scores[0].length+rows;
  const u=new Float64Array(rows+1),v=new Float64Array(columns+1);
  const p=new Int32Array(columns+1),way=new Int32Array(columns+1);
  for(let row=1;row<=rows;row++){
    p[0]=row;
    const min=new Float64Array(columns+1).fill(Infinity);
    const used=new Uint8Array(columns+1);
    let col=0;
    do{
      used[col]=1;
      const r=p[col];
      let delta=Infinity,next=0;
      for(let j=1;j<=columns;j++){
        if(used[j])continue;
        const cost=-(scores[r-1][j-1]??-100000)-u[r]-v[j];
        if(cost<min[j]){min[j]=cost;way[j]=col}
        if(min[j]<delta){delta=min[j];next=j}
      }
      for(let j=0;j<=columns;j++) {
        if(used[j]){u[p[j]]+=delta;v[j]-=delta}
        else min[j]-=delta;
      }
      col=next;
    }while(p[col]!==0);
    do{
      const previous=way[col];
      p[col]=p[previous];
      col=previous;
    }while(col);
  }
  const result=Array(rows).fill(-1);
  for(let col=1;col<=scores[0].length;col++)if(p[col])result[p[col]-1]=col-1;
  return result;
}
