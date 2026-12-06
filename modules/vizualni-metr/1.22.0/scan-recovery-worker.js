let library;

async function loadVision() {
  const response=await fetch(new URL('./vendor/opencv-4.11.0.js.gz',self.location.href));
  if (!response.ok || !response.body) throw new Error('Knihovnu pro párování snímků se nepodařilo načíst.');
  const script=response.body.pipeThrough(new DecompressionStream('gzip'));
  const blob=await new Response(script,{headers:{'Content-Type':'text/javascript'}}).blob();
  const url=URL.createObjectURL(blob);
  try {
    importScripts(url);
    const cv=await self.cv;
    if (!cv?.AKAZE || !cv?.solvePnPRansac || !cv?.eigen) throw new Error('Knihovna nepodporuje ověření polohy kamery.');
    return cv;
  } finally { URL.revokeObjectURL(url); }
}

self.onmessage=async({data:{frames,calibration}})=>{
  const progress=text=>postMessage({type:'progress',text});
  try {
    progress('Připravuji náhradní párování snímků…');
    const [cv,{recoverScan,densifyRecoveredScan}]=await Promise.all([
      library??=loadVision(),import('./scan-recovery.mjs')
    ]);
    progress('Hledám shodné body mezi záběry…');
    let model=await recoverScan(cv,frames,null);
    if(calibration && (model?.poses.length??0)<Math.min(4,frames.length)){
      const second=await recoverScan(cv,frames,calibration);
      if(second && second.poses.length>(model?.poses.length??0))model=second;
    }
    if(model){
      progress('Dopočítávám povrch z ověřených pohledů…');
      model=densifyRecoveredScan(model,frames,(done,max)=>progress('Ověřuji povrch: '+done+' / '+max+' pohledů…'));
    }
    postMessage({type:'result',model});
  } catch(error) {
    postMessage({type:'error',message:error.message});
  }
};
