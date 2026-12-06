import { INPUT_LONG_EDGE } from './depth-config.mjs';
import { depthPoint, distance } from './geometry.mjs';
import { decodedFrame, frameQuality, grabScanFrame, scanFrameChange, scanFrameLimit } from './scan-capture.mjs';
import { closestScanSample, scanArea, scanScale } from './scan-measure.mjs';
import { paintScan, scanBounds, scanDepthLayers } from './scan-display.mjs';

const formats = new Intl.NumberFormat('cs-CZ',{maximumFractionDigits:2});
const amount = (value,unit='m') => Number.isFinite(value) ? '≈ '+formats.format(value)+' '+unit : '—';
const issues = {
  detail:'Namiřte na plochy s detaily a držte telefon klidněji.',
  overlap:'Zpomalte a udržte stejnou část scény v záběru.',
  orientation:'Telefon během průjezdu nepřeklápějte mezi výškou a šířkou.',
  move:'Posuňte telefon do strany o něco dál.'
};

export function bindScanWorkspace() {
  const $=id=>document.getElementById(id);
  const root=$('scan-workspace'), video=$('scan-video'), canvas=$('scan-canvas');
  let stream, captureTimer, captureStart, captureTime, previous, importJob, worker, watchdog, opening=false, generation=0;
  let frames=[], model, bounds, layers, photoView, factor, photoFactor, knownMeters, reference, target;
  let mode='range', shown='depth', source='scan', selected=[], angle=-.5, pitch=-.34, gesture, projection;
  let hint='', keyboardPoint={x:.5,y:.5};
  const visible=(id,yes)=>{$(id).hidden=!yes;};
  const scanButtons=(key)=>root.querySelectorAll('[data-scan-'+key+']');
  const pressed=(key,value)=>scanButtons(key).forEach(button=>button.setAttribute('aria-pressed',String(button.getAttribute('data-scan-'+key)===value)));

  function status(message='',work=false,portion) {
    $('scan-status').textContent=message;
    visible('scan-progress',work);
    if (Number.isFinite(portion)) $('scan-progress').value=Math.min(1,Math.max(0,portion));
    else $('scan-progress').removeAttribute('value');
  }

  function renderCapture() {
    visible('scan-capture',!model);
    visible('scan-result',Boolean(model));
    visible('scan-camera',!stream && !frames.length);
    $('scan-camera').disabled=opening || !navigator.mediaDevices?.getUserMedia || Boolean(worker || importJob);
    visible('scan-open',!stream && !frames.length);
    $('scan-open').disabled=Boolean(worker || importJob);
    visible('scan-record',Boolean(stream && !frames.length && !captureTimer));
    $('scan-record').disabled=opening || video.readyState<2;
    visible('scan-finish',frames.length>=3);
    $('scan-finish').disabled=Boolean(worker || importJob);
    visible('scan-reset',Boolean(frames.length || captureTimer || stream || opening || worker || importJob));
    visible('scan-capture-progress',Boolean(frames.length || captureTimer));
    const count=Math.min(frames.length,scanFrameLimit);
    $('scan-count').textContent=count+' / '+scanFrameLimit+' záběrů';
    $('scan-coverage').value=count;
  }

  function stopCapture() {
    clearInterval(captureTimer);
    captureTimer=null;
  }

  function closeCamera() {
    stopCapture();
    generation++;
    opening=false;
    stream?.getTracks().forEach(track=>track.stop());
    stream=null;
    video.srcObject=null;
    video.hidden=true;
  }

  function stopWorker() {
    clearTimeout(watchdog);
    worker?.terminate();
    worker=null;
  }

  function reset() {
    importJob?.abort();
    importJob=null;
    stopWorker();
    closeCamera();
    frames=[];
    previous=model=bounds=layers=photoView=factor=photoFactor=knownMeters=reference=target=null;
    angle=-.5;
    pitch=-.34;
    mode='range';
    shown='depth';
    source='scan';
    selected=[];
    hint='';
    projection=gesture=null;
    keyboardPoint={x:.5,y:.5};
    $('scan-known').value='';
    status();
    renderCapture();
  }

  function acceptFrame(input) {
    if (!input.videoWidth || !input.videoHeight || input.readyState<2) return;
    const candidate=frameQuality(input);
    const decision=scanFrameChange(previous,candidate);
    if (decision!=='accept') return decision;
    previous=candidate;
    frames.push(grabScanFrame(input));
    return decision;
  }

  async function openCamera() {
    if (opening || stream || !navigator.mediaDevices?.getUserMedia) return;
    const id=++generation;
    opening=true;
    status('Zapínám zadní kameru…');
    renderCapture();
    try {
      const current=await navigator.mediaDevices.getUserMedia({audio:false,video:{
        facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:960}
      }});
      if (id!==generation) {
        current.getTracks().forEach(track=>track.stop());
        return;
      }
      stream=current;
      current.getVideoTracks()[0]?.addEventListener('ended',()=>{
        if (stream!==current) return;
        closeCamera();
        status('Kamera byla odpojena.');
        renderCapture();
      },{once:true});
      video.srcObject=stream;
      video.hidden=false;
      await video.play();
      if (id===generation) status('Připravte si překrývající se průjezd scénou.');
    } catch {
      if (id!==generation) return;
      closeCamera();
      status('Kameru se nepodařilo otevřít. Můžete vybrat uložené video.');
      renderCapture();
    } finally {
      if (id===generation) {
        opening=false;
        renderCapture();
      }
    }
  }

  function record() {
    if (!stream || captureTimer || video.readyState<2) return;
    captureStart=performance.now();
    captureTime=-1;
    captureTimer=setInterval(()=>{
      if (frames.length>=scanFrameLimit || performance.now()-captureStart>16000) {
        stopCapture();
        status(frames.length>=3?'Záběry jsou připravené. Vyhodnoťte sken.':'Záběrů je málo. Zopakujte pomalý boční průjezd.');
        renderCapture();
        return;
      }
      if (video.currentTime===captureTime) return;
      captureTime=video.currentTime;
      const decision=acceptFrame(video);
      status(decision==='accept'?'Pokračujte plynule do strany.':issues[decision]??'Čekám na obraz…');
      renderCapture();
    },230);
    status('Začněte pomalým pohybem do strany.');
    renderCapture();
  }

  async function useVideo(file) {
    if (!file) return;
    reset();
    const job=importJob=new AbortController();
    const clip=document.createElement('video');
    clip.preload='auto';
    clip.playsInline=true;
    clip.muted=true;
    const url=URL.createObjectURL(file);
    try {
      status('Načítám místní video…',true);
      renderCapture();
      const ready=decodedFrame(clip,'loadeddata',job.signal);
      clip.src=url;
      await ready;
      if (!(Number.isFinite(clip.duration) && clip.duration>.2)) throw new Error('Délku videa nelze určit.');
      const end=Math.min(clip.duration-.03,20), count=Math.min(64,Math.max(8,Math.ceil(end/.21)));
      for (let i=0;i<count && frames.length<scanFrameLimit*2;i++) {
        if (job.signal.aborted) return;
        const time=end*i/count;
        if (Math.abs(time-clip.currentTime)>.009) {
          const seeked=decodedFrame(clip,'seeked',job.signal);
          clip.currentTime=time;
          await seeked;
        }
        acceptFrame(clip);
        status('Vybírám ostré překrývající se záběry…',true,(i+1)/count);
        renderCapture();
      }
      if (frames.length>scanFrameLimit) {
        const accepted=frames;
        frames=Array.from({length:scanFrameLimit},(_,i)=>accepted[Math.round(i*(accepted.length-1)/(scanFrameLimit-1))]);
      }
      status(frames.length>=3?'Záběry z videa jsou připravené. Vyhodnoťte sken.':
        'Video nemá dost použitelných záběrů. Zkuste kratší, pomalý boční průjezd. Z delšího videa se použije prvních 20 s.');
    } catch {
      if (!job.signal.aborted) status('Video se nepodařilo otevřít. Zkuste krátký soubor MP4 nebo WebM.');
    } finally {
      clip.removeAttribute('src');
      clip.load();
      URL.revokeObjectURL(url);
      if (importJob===job) {
        importJob=null;
        renderCapture();
      }
    }
  }

  function runScan() {
    if (worker || importJob || frames.length<3) return;
    closeCamera();
    status('Připravuji Depth Anything 3…',true);
    try {
      const active=worker=new Worker(new URL('./depth-worker.mjs',import.meta.url),{type:'module'});
      const fail=message=>{
        if (worker!==active) return;
        stopWorker();
        status(message);
        renderCapture();
      };
      const tick=()=>{
        clearTimeout(watchdog);
        watchdog=setTimeout(()=>fail('Výpočet trval příliš dlouho. Zkuste kratší průjezd.'),120000);
      };
      active.onerror=()=>fail('Výpočet skenu se nepodařilo spustit.');
      active.onmessage=({data})=>{
        if (worker!==active) return;
        tick();
        if (data.type==='progress') status(data.message,true,data.portion);
        else if (data.type==='single') photoView=data.views[0];
        else if (data.type==='scan') {
          if (!data.model || data.model.samples.length<12) {
            fail('Příliš málo potvrzených bodů. Posuňte telefon do strany, zpomalte a ponechte v záběru detaily.');
            return;
          }
          model=data.model;
          bounds=scanBounds(model);
          layers=scanDepthLayers(model,photoView);
          status('Geometrie ověřená ve více záběrech v '+formats.format(model.samples.length)+' bodech.');
          renderCapture();
          renderResult();
        } else if (data.type==='done') {
          stopWorker();
          renderCapture();
        } else if (data.type==='error') {
          const reason=typeof data.message==='string' && data.message.length<280 ? ' '+data.message : '';
          fail('Sken se nepodařilo spočítat.'+reason);
        }
      };
      const first=frames[0], ratio=INPUT_LONG_EDGE/Math.max(first.width,first.height);
      const width=Math.max(28,Math.round(first.width*ratio/14)*14), height=Math.max(28,Math.round(first.height*ratio/14)*14);
      const input=document.createElement('canvas');
      input.width=width;
      input.height=height;
      const context=input.getContext('2d',{willReadFrequently:true});
      const images=frames.map(image=>{
        context.drawImage(image,0,0,width,height);
        return {width,height,data:context.getImageData(0,0,width,height).data};
      });
      active.postMessage({frames:images,scan:true},images.map(image=>image.data.buffer));
      tick();
      renderCapture();
    } catch {
      stopWorker();
      status('Výpočet skenu se nepodařilo spustit.');
      renderCapture();
    }
  }

  function draw() {
    if (!model || root.hidden) return;
    projection=paintScan(canvas,{image:frames[0],layers,model,bounds,selected,target,reference,angle,pitch,shown,source,mode,measurement:mode==='range'?$('scan-corrected').textContent:$('scan-measurement').textContent});
  }

  function renderResult() {
    if (!model) return;
    const isDepth=shown==='depth', isRange=mode==='range', isScale=mode==='scale';
    visible('scan-orbit',!isDepth);
    visible('scan-source',isDepth);
    visible('scan-spectrum',isDepth);
    visible('scan-comparison',isRange);
    visible('scan-measurement',!isRange && !isScale);
    visible('scan-scale',isScale);
    canvas.classList.toggle('scan-orbiting',!isDepth);
    pressed('view',shown);
    pressed('source',source);
    pressed('mode',mode);
    $('scan-view-label').textContent=!isDepth?'Mračno bodů':source==='photo'?'Odhad z fotky':'Po 3D korekci';
    const meterLabels=factor && (source==='scan' || photoFactor);
    const [farLabel,,nearLabel]=$('scan-spectrum').children;
    farLabel.textContent=meterLabels?amount(source==='scan'?layers.far:layers.photoFar):'Dál';
    nearLabel.textContent=meterLabels?amount(source==='scan'?layers.near:layers.photoNear):'Blíž';
    $('scan-scale-status').textContent=factor?'Měřítko z úseku '+formats.format(knownMeters)+' m':
      'Pro metry vyberte Měřítko a označte známý úsek.';
    const current=selected[0]??target, points=selected.map(point=>point.sample.xyz);
    const original=current && photoView ? depthPoint(photoView,current) : null;
    const automatic=original ? distance(original.xyz)*(photoFactor??1) : null;
    const corrected=current?.sample ? distance(current.sample.xyz)*(factor??1) : null;
    $('scan-automatic').textContent=photoFactor ? amount(automatic):'—';
    $('scan-corrected').textContent=factor ? amount(corrected):'—';
    const marked=source==='photo'?automatic:corrected;
    const near=source==='photo'?layers.photoNear:layers.near, far=source==='photo'?layers.photoFar:layers.far;
    visible('scan-spectrum-mark',isDepth && Number.isFinite(marked) && Number.isFinite(near));
    if (Number.isFinite(marked) && Number.isFinite(near)) {
      $('scan-spectrum-mark').style.top=(far>near ? 100*(1-Math.max(0,Math.min(1,(marked-near)/(far-near)))) : 50)+'%';
    }
    const area=mode==='area' ? scanArea(points) : null;
    $('scan-measurement').textContent=!factor?'—':mode==='area'?amount(area?.squareMeters*factor**2,'m²'):
      points.length===2?amount(distance(...points)*factor):'—';
    const instructions={
      range:'Označte bod. Vzdálenost se počítá od polohy kamery při prvním záběru.',
      length:'Označte dva body pro přímou 3D vzdálenost.',
      area:'Označte alespoň tři body po obvodu jedné rovné plochy.',
      scale:'Označte dva ověřené body a zadejte jejich skutečnou vzdálenost.'
    };
    const guide=mode==='area' && selected.length>=16?'Je vybráno 16 vrcholů. Další přidáte po odebrání bodu.':area?.issue==='plane'?'Vybrané body neleží v jedné rovině.':
      area?.issue==='outline'?'Zkontrolujte pořadí bodů po obvodu.':instructions[mode];
    $('scan-hint').textContent=hint || guide+(isDepth && source==='scan'?' Šrafy označují místa bez ověřené hloubky.':'');
    $('scan-undo').disabled=!selected.length && !target;
    $('scan-apply').disabled=selected.length!==2 || !(readKnown()>0);
    draw();
  }

  function readKnown() {
    const meters=Number($('scan-known').value.trim().replace(',','.'))/100;
    return Number.isFinite(meters)?meters:0;
  }

  function applyScale(event) {
    event.preventDefault();
    const [a,b]=selected;
    const meters=readKnown();
    const next=a && b && scanScale(a.sample.xyz,b.sample.xyz,meters);
    if (!next || Math.hypot((a.x-b.x)*model.width,(a.y-b.y)*model.height)<model.step*3) {
      hint='Pro měřítko vyberte delší úsek dobře viditelný ve více záběrech.';
      renderResult();
      return;
    }
    const originalA=photoView && depthPoint(photoView,a), originalB=photoView && depthPoint(photoView,b);
    photoFactor=scanScale(originalA?.xyz,originalB?.xyz,meters);
    factor=next;
    knownMeters=meters;
    reference=selected.slice();
    selected=[];
    target=null;
    mode='range';
    hint='';
    layers=scanDepthLayers(model,photoView,factor,photoFactor);
    renderResult();
  }

  function addTarget(sample,x,y) {
    hint='';
    if (!sample) {
      target={x,y};
      if (mode==='range') selected=[];
      hint='V tomto místě se nepodařilo potvrdit 3D hloubku. Zkuste sousední detail.';
      renderResult();
      return;
    }
    const point={x:(sample.x+.5)/model.width,y:(sample.y+.5)/model.height,sample};
    target=point;
    const limit=mode==='range'?1:mode==='area'?16:2;
    if (selected.length>=limit && mode!=='area') selected=[];
    if (selected.length<limit && !selected.some(other=>other.sample===sample)) selected.push(point);
    renderResult();
  }

  function pick(x,y) {
    if (!projection) return;
    if (projection.image) {
      const image=projection.image, u=(x-image.x)/image.width,v=(y-image.y)/image.height;
      if (u>=0 && u<=1 && v>=0 && v<=1) addTarget(closestScanSample(model,u,v),u,v);
    } else {
      let best,nearest=17;
      for (const {sample,screen} of projection.rendered) {
        const d=Math.hypot(x-screen[0],y-screen[1]);
        if (d>=nearest) continue;
        best=sample;
        nearest=d;
      }
      if (best) addTarget(best);
      else {
        hint='Klepněte na viditelný bod mračna.';
        renderResult();
      }
    }
  }

  canvas.onpointerdown=event=>{
    if (event.button!==0 || gesture) return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,angle,pitch};
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    if (gesture?.id!==event.pointerId || shown!=='model') return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    if (!gesture.moved && Math.hypot(dx,dy)<7) return;
    gesture.moved=true;
    angle=gesture.angle+dx*.009;
    pitch=Math.max(-1.25,Math.min(1.25,gesture.pitch+dy*.008));
    draw();
  };
  canvas.onpointerup=event=>{
    if (gesture?.id!==event.pointerId) return;
    const box=canvas.getBoundingClientRect();
    if (!gesture.moved && Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<9) pick(event.clientX-box.left,event.clientY-box.top);
    gesture=null;
  };
  canvas.onpointercancel=canvas.onlostpointercapture=()=>{gesture=null;};
  canvas.onkeydown=event=>{
    if (!model || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Enter',' '].includes(event.key)) return;
    event.preventDefault();
    if (event.key==='Enter' || event.key===' ') {
      if (shown==='depth') addTarget(closestScanSample(model,keyboardPoint.x,keyboardPoint.y),keyboardPoint.x,keyboardPoint.y);
      else pick(canvas.clientWidth/2,canvas.clientHeight/2);
    } else {
      const deltaX=(event.key==='ArrowRight')-(event.key==='ArrowLeft');
      const deltaY=(event.key==='ArrowDown')-(event.key==='ArrowUp');
      if (shown==='model') {
        angle+=deltaX*.2;
        pitch=Math.max(-1.25,Math.min(1.25,pitch+deltaY*.15));
        draw();
      } else {
        keyboardPoint={x:Math.min(.98,Math.max(.02,keyboardPoint.x+deltaX*.045)),
          y:Math.min(.98,Math.max(.02,keyboardPoint.y+deltaY*.045))};
        target={...keyboardPoint};
        if (mode==='range') selected=[];
        renderResult();
      }
    }
  };

  scanButtons('view').forEach(button=>button.onclick=()=>{
    shown=button.dataset.scanView;
    renderResult();
  });
  scanButtons('source').forEach(button=>button.onclick=()=>{
    source=button.dataset.scanSource;
    renderResult();
  });
  scanButtons('mode').forEach(button=>button.onclick=()=>{
    mode=button.dataset.scanMode;
    if (mode==='scale') {shown='depth';source='scan';}
    selected=[];
    target=null;
    hint='';
    renderResult();
  });
  scanButtons('turn').forEach(button=>button.onclick=()=>{angle+=Number(button.dataset.scanTurn)*.25;draw();});
  $('scan-camera').onclick=openCamera;
  $('scan-record').onclick=record;
  $('scan-open').onclick=()=>$('scan-file').click();
  $('scan-file').onchange=event=>{
    const [file]=event.target.files;
    event.target.value='';
    void useVideo(file);
  };
  $('scan-finish').onclick=runScan;
  $('scan-reset').onclick=$('scan-new').onclick=reset;
  $('scan-scale').onsubmit=applyScale;
  $('scan-known').oninput=renderResult;
  $('scan-undo').onclick=()=>{
    selected.pop();
    target=selected.at(-1);
    hint='';
    renderResult();
  };
  video.onloadeddata=renderCapture;
  new ResizeObserver(draw).observe(canvas);
  reset();
  return {reset,pause:()=>{
    if (!stream && !opening) return;
    closeCamera();
    status(frames.length>=3?'Kamera pozastavena. Zachycené záběry můžete vyhodnotit.':'Kamera pozastavena. Pro nový průjezd použijte Nový průjezd.');
    renderCapture();
  }};
}
