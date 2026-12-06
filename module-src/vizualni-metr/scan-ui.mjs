import { INPUT_LONG_EDGE } from './depth-config.mjs';
import { depthPoint, distance } from './geometry.mjs';
import { decodedFrame, frameQuality, grabScanFrame, scanFrameChange, scanCaptureSettings } from './scan-capture.mjs';
import { closestScanSample, fitScanReferences, scanArea, scanCoordinates } from './scan-measure.mjs';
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
  const rate=$('scan-rate'), limit=$('scan-limit');
  const storage=window.ArcadeHost?.storage??window.localStorage;
  const settingsKey='scan-capture-settings-v1';
  const captureSettings=()=>scanCaptureSettings(Number(rate.value),Number(limit.value));
  try {
    const saved=JSON.parse(storage.getItem(settingsKey));
    if (saved && scanCaptureSettings(saved.rate,saved.limit)) {
      rate.value=saved.rate;
      limit.value=saved.limit;
    }
  } catch {
    // Default settings remain available without persistent storage.
  }
  let stream, captureTimer, captureTime, previous, importJob, worker, watchdog, opening=false, generation=0;
  let sampled=0;
  let frames=[], model, bounds, layers, photoView, factor, photoFactor, target;
  let references=[], nextReference=1, editingReference=null, referenceMode='segment', fit;
  let activeAxes=[0,2], axisOffset=[0,0,0], zoom=1, layer='mesh';
  const pointers=new Map();
  let pinch;
  let mode='range', shown='depth', source='scan', selected=[], angle=-.5, pitch=-.34, gesture, projection;
  let hint='', keyboardPoint={x:.5,y:.5};
  const visible=(id,yes)=>{$(id).hidden=!yes;};
  const scanButtons=(key)=>root.querySelectorAll('[data-scan-'+key+']');
  const pressed=(key,value)=>scanButtons(key).forEach(button=>button.setAttribute('aria-pressed',String(button.getAttribute('data-scan-'+key)===value)));

  function status(message='',work=false,portion) {
    const label=$('scan-status');
    if (label.textContent!==message) label.textContent=message;
    visible('scan-progress',work);
    if (Number.isFinite(portion)) $('scan-progress').value=Math.min(1,Math.max(0,portion));
    else $('scan-progress').removeAttribute('value');
  }

  function renderCapture() {
    visible('scan-capture',!model);
    visible('scan-result',Boolean(model));
    visible('scan-camera',!stream && !sampled);
    $('scan-camera').disabled=opening || !navigator.mediaDevices?.getUserMedia || Boolean(worker || importJob);
    visible('scan-open',!stream && !sampled);
    $('scan-open').disabled=Boolean(worker || importJob);
    const max=captureSettings()?.limit??50;
    visible('scan-record',Boolean(stream && sampled<max && !captureTimer));
    $('scan-record').textContent=sampled?'Pokračovat ve snímání':'Zachytit průjezd';
    $('scan-record').disabled=opening || video.readyState<2;
    visible('scan-finish',Boolean(captureTimer || frames.length>=3));
    $('scan-finish').textContent=captureTimer?'Dokončit sken':'Vyhodnotit sken';
    $('scan-finish').disabled=Boolean(worker || importJob);
    visible('scan-reset',Boolean(sampled || captureTimer || stream || opening || worker || importJob));
    visible('scan-capture-progress',Boolean(sampled || captureTimer));
    rate.disabled=limit.disabled=Boolean(sampled || captureTimer || importJob || worker);
    $('scan-count').textContent=sampled+' / '+max+' snímků · '+frames.length+' se změnou pohledu';
    $('scan-coverage').max=max;
    $('scan-coverage').value=sampled;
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
    sampled=0;
    previous=model=bounds=layers=photoView=factor=photoFactor=target=null;
    references=[];fit=null;editingReference=null;nextReference=1;referenceMode='segment';
    activeAxes=[0,2];axisOffset=[0,0,0];zoom=1;layer='mesh';
    pointers.clear();pinch=null;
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
    $('scan-control').checked=false;
    status();
    renderCapture();
  }

  function acceptFrame(input) {
    if (!input.videoWidth || !input.videoHeight || input.readyState<2) return;
    sampled++;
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
    const settings=captureSettings();
    if (!settings) {rate.reportValidity();limit.reportValidity();return;}
    captureTime=-1;
    const take=()=>{
      if (video.currentTime===captureTime) return;
      captureTime=video.currentTime;
      const decision=acceptFrame(video);
      if (sampled>=settings.limit) {
        closeCamera();
        status(frames.length>=3?'Dosažen limit snímků. Záběry jsou připravené k vyhodnocení.':
          'Dosažen limit. Použitelných záběrů je málo. Zopakujte pomalý boční průjezd.');
      } else {
        status(decision==='accept'?'Pokračujte plynule do strany.':issues[decision]??'Čekám na obraz…');
      }
      renderCapture();
    };
    captureTimer=setInterval(take,settings.interval);
    take();
  }

  async function useVideo(file) {
    if (!file) return;
    const settings=captureSettings();
    if (!settings) {rate.reportValidity();limit.reportValidity();return;}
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
      const end=clip.duration-.03, count=Math.min(settings.limit,Math.ceil(end*settings.rate));
      for (let i=0;i<count;i++) {
        if (job.signal.aborted) return;
        const time=i/settings.rate;
        if (Math.abs(time-clip.currentTime)>.009) {
          const seeked=decodedFrame(clip,'seeked',job.signal);
          clip.currentTime=time;
          await seeked;
        }
        acceptFrame(clip);
        status('Vybírám ostré překrývající se záběry…',true,(i+1)/count);
        renderCapture();
      }
      status(frames.length>=3?'Záběry z videa jsou připravené. Vyhodnoťte sken.':
        'Video nemá dost použitelných záběrů. Zkuste pomalý boční průjezd nebo vyšší frekvenci snímání.');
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
    if (worker || importJob) return;
    stopCapture();
    if (frames.length<3) {
      status('Pro výpočet jsou potřeba nejméně tři použitelné záběry. Pokračujte ve snímání.');
      renderCapture();
      return;
    }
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
          layer=model.triangles?.length?'mesh':'points';
          status(formats.format(model.samples.length)+' bodů · '+formats.format(model.triangles?.length??0)+
            ' trojúhelníků · spojeno '+(model.views??frames.length)+' z '+frames.length+' použitelných záběrů.'+
            (model.skipped?' Některé skupiny se kvůli slabému překryvu nepřipojily.':''));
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

  const scanOrigin=()=>bounds.center.map((value,i)=>value+(i===1?-1:1)*axisOffset[i]);
  const coordinatesText=values=>values.map((n,i)=>'XYZ'[i]+' '+formats.format(Math.abs(n)<.00001?0:n)).join(' · ')+
    (factor?' m':' rel.');

  function renderCoordinates(current) {
    $('scan-origin-values').textContent=coordinatesText(axisOffset.map(value=>value*(factor??1)));
    $('scan-grid-caption').textContent=factor?'Mřížky · krok 0,5 m':'Mřížky · relativní jednotky';
    $('scan-point-coordinates').textContent=current?.sample?'Bod vůči O · '+coordinatesText(
      scanCoordinates(current.sample.xyz,scanOrigin(),factor??1)):'';
    scanButtons('axis').forEach(button=>button.setAttribute('aria-pressed',String(activeAxes.includes(Number(button.dataset.scanAxis)))));
    scanButtons('shift').forEach(input=>{
      const i=Number(input.dataset.scanShift);
      input.closest('[data-axis-control]').hidden=!activeAxes.includes(i);
      input.value=axisOffset[i]/(.55*bounds.extent)*100;
      input.setAttribute('aria-valuetext',formats.format(axisOffset[i]*(factor??1))+(factor?' m':' relativně'));
    });
  }

  function draw() {
    if (!model || root.hidden) return;
    const origin=scanOrigin();
    const grids=[...root.querySelectorAll('[data-scan-grid]')].map(input=>input.checked);
    const step=factor>0 ? .5/factor : bounds.extent/8;
    projection=paintScan(canvas,{image:frames[0],layers,model,bounds,selected,target,references,angle,pitch,zoom,origin,step,grids,layer,
      shown,source,mode,measurement:mode==='range'?$('scan-corrected').textContent:$('scan-measurement').textContent});
  }

  function renderResult() {
    if (!model) return;
    const isDepth=shown==='depth', isRange=mode==='range', isScale=mode==='scale';
    visible('scan-orbit',!isDepth);
    visible('scan-layers',!isDepth);
    visible('scan-coordinates-panel',shown==='coords');
    visible('scan-source',isDepth);
    visible('scan-spectrum',isDepth);
    visible('scan-comparison',isRange);
    visible('scan-measurement',!isRange && !isScale);
    visible('scan-scale',isScale);
    canvas.classList.toggle('scan-orbiting',!isDepth);
    pressed('view',shown);
    pressed('source',source);
    pressed('mode',mode);
    pressed('layer',layer);
    pressed('reference',referenceMode);
    $('scan-view-label').textContent=!isDepth?(layer==='mesh'?'Síť ploch':'Mračno bodů'):source==='photo'?'Odhad z fotky':'Po 3D korekci';
    root.querySelector('[data-scan-layer="mesh"]').disabled=!model.triangles?.length;
    $('scan-known-label').textContent=referenceMode==='range'?'Známá vzdálenost bodu od výchozí kamery v cm':
      'Známá délka mezi dvěma body v cm';
    const meterLabels=factor && (source==='scan' || photoFactor);
    const [farLabel,,nearLabel]=$('scan-spectrum').children;
    farLabel.textContent=meterLabels?amount(source==='scan'?layers.far:layers.photoFar):'Dál';
    nearLabel.textContent=meterLabels?amount(source==='scan'?layers.near:layers.photoNear):'Blíž';
    $('scan-scale-status').textContent=factor?'Měřítko · '+fit.accepted.length+' z '+references.filter(ref=>!ref.control).length+' referencí'+
      (fit.conflict?' · reference se rozcházejí':''):
      fit?.conflict?'Reference se neshodují. Zkontrolujte zadané hodnoty.':'Pro metry přidejte referenci v části Měřítko.';
    const current=selected[0]??target, points=selected.map(point=>point.sample.xyz);
    if (shown==='coords') renderCoordinates(current);
    const original=current && photoView && Number.isFinite(current.x) && Number.isFinite(current.y) ? depthPoint(photoView,current) : null;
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
      scale:referenceMode==='range'?'Označte jeden ověřený bod a zadejte vzdálenost od výchozí kamery.':
        'Označte dva ověřené body a zadejte délku úseku.'
    };
    const guide=mode==='area' && selected.length>=16?'Je vybráno 16 vrcholů. Další přidáte po odebrání bodu.':area?.issue==='plane'?'Vybrané body neleží v jedné rovině.':
      area?.issue==='outline'?'Zkontrolujte pořadí bodů po obvodu.':instructions[mode];
    $('scan-hint').textContent=hint || guide+(isDepth && source==='scan'?' Šrafy označují místa bez ověřené hloubky.':'');
    $('scan-undo').disabled=!selected.length && !target;
    $('scan-apply').disabled=selected.length!==pointLimit() || !(readKnown()>0);
    $('scan-apply').textContent=editingReference===null?'Přidat referenci':'Uložit změnu';
    draw();
  }

  function readKnown() {
    const meters=Number($('scan-known').value.trim().replace(',','.'))/100;
    return Number.isFinite(meters)?meters:0;
  }

  function pointLimit() {
    return mode==='range' || mode==='scale' && referenceMode==='range' ? 1 : mode==='area' ? 16 : 2;
  }

  function clearDraft() {
    selected=[];
    target=null;
    editingReference=null;
    $('scan-known').value='';
    $('scan-control').checked=false;
  }

  function updateReferences() {
    fit=fitScanReferences(references);
    ({factor,photoFactor}=fit);
    layers=scanDepthLayers(model,photoView,factor,photoFactor);
    const rows=references.map(reference=>{
      const row=document.createElement('div'), label=document.createElement('p'), actions=document.createElement('div');
      row.className='scan-reference-row';
      actions.className='scan-row';
      const residual=factor?(reference.raw*factor-reference.meters)*100:null;
      const used=!reference.control && fit.accepted.includes(reference.id);
      label.textContent='R'+reference.id+' · '+(reference.kind==='range'?'od kamery':'úsek')+' · '+formats.format(reference.meters)+' m';
      const detail=document.createElement('small');
      detail.textContent=(reference.control?'Kontrola':used?'Použita pro měřítko':'Mimo výpočet')+
        (residual===null?'':' · odchylka '+(residual>.005?'+':'')+formats.format(Math.abs(residual)<.005?0:residual)+' cm');
      label.append(document.createElement('br'),detail);
      const edit=document.createElement('button'), remove=document.createElement('button');
      edit.type=remove.type='button';
      edit.textContent='Upravit';
      remove.textContent='×';
      edit.setAttribute('aria-label','Upravit referenci R'+reference.id);
      remove.setAttribute('aria-label','Odebrat referenci R'+reference.id);
      edit.onclick=()=>{
        mode='scale';
        referenceMode=reference.kind;
        selected=reference.points.slice();
        editingReference=reference.id;
        $('scan-known').value=formats.format(reference.meters*100).replace(/[\s\u00a0\u202f]/g,'');
        $('scan-control').checked=reference.control;
        hint='';
        renderResult();
      };
      remove.onclick=()=>{
        references=references.filter(item=>item!==reference);
        if (editingReference===reference.id) clearDraft();
        updateReferences();
      };
      actions.append(edit,remove);
      row.append(label,actions);
      return row;
    });
    $('scan-references').replaceChildren(...rows);
    renderResult();
  }

  function applyScale(event) {
    event.preventDefault();
    if (selected.length!==pointLimit()) return;
    const [a,b]=selected;
    const meters=readKnown();
    const raw=b?distance(a.sample.xyz,b.sample.xyz):distance(a.sample.xyz);
    const stable=b?raw>.009*bounds.extent:raw>1e-8;
    if (!(meters>0 && raw>0 && Number.isFinite(meters/raw) && stable)) {
      hint='Pro měřítko vyberte delší úsek nebo vzdálenější bod.';
      renderResult();
      return;
    }
    const originalPoint=point=>photoView && Number.isFinite(point.x) && Number.isFinite(point.y)?depthPoint(photoView,point):null;
    const originalA=originalPoint(a), originalB=b?originalPoint(b):null;
    const original=originalA?(b?(originalB?distance(originalA.xyz,originalB.xyz):null):distance(originalA.xyz)):null;
    const duplicate=references.find(entry=>entry.kind===referenceMode && entry.points.length===selected.length &&
      selected.every(point=>entry.points.some(other=>other.id===point.id)));
    const id=editingReference??duplicate?.id??nextReference++;
    const reference={id,kind:referenceMode,points:selected.slice(),meters,raw,original,control:$('scan-control').checked};
    references=[...references.filter(item=>item.id!==id),reference].sort((a,b)=>a.id-b.id);
    clearDraft();
    hint='Reference R'+id+' uložena.';
    updateReferences();
  }

  function addTarget(sample,x,y,id) {
    hint='';
    if (!sample) {
      target={x,y};
      if (mode==='range') selected=[];
      hint='V tomto místě se nepodařilo potvrdit 3D hloubku. Zkuste sousední detail.';
      renderResult();
      return;
    }
    const point={x:Number.isFinite(sample.x)?(sample.x+.5)/model.width:null,
      y:Number.isFinite(sample.y)?(sample.y+.5)/model.height:null,sample,
      id:sample.id??id??sample.y*model.width+sample.x};
    target=point;
    const limit=pointLimit();
    if (selected.length>=limit && mode!=='area') selected=[];
    if (selected.length<limit && !selected.some(other=>other.id===point.id)) selected.push(point);
    renderResult();
  }

  function pick(x,y) {
    if (!projection) return;
    if (projection.image) {
      const image=projection.image, u=(x-image.x)/image.width,v=(y-image.y)/image.height;
      if (u>=0 && u<=1 && v>=0 && v<=1) addTarget(closestScanSample(model,u,v),u,v);
    } else {
      let best,nearest=17;
      for (const {sample,screen,id} of projection.rendered) {
        const d=Math.hypot(x-screen[0],y-screen[1]);
        if (d>=nearest) continue;
        best={sample,id};
        nearest=d;
      }
      if (best) addTarget(best.sample,null,null,best.id);
      else {
        hint='Klepněte na viditelný bod mračna.';
        renderResult();
      }
    }
  }

  function changeZoom(next) {
    zoom=Math.max(.4,Math.min(5,next));
    draw();
  }

  function spread() {
    const [a,b]=pointers.values();
    return Math.max(3,Math.hypot(a.x-b.x,a.y-b.y));
  }

  canvas.onpointerdown=event=>{
    if (event.button!==0 || pointers.size>=2 || shown==='depth' && pointers.size) return;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if (pointers.size===2) {
      pinch={distance:spread(),zoom};
      gesture=null;
    } else gesture={id:event.pointerId,x:event.clientX,y:event.clientY,angle,pitch};
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    if (!pointers.has(event.pointerId) || shown==='depth') return;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if (pinch && pointers.size===2) {
      changeZoom(pinch.zoom*spread()/pinch.distance);
      return;
    }
    if (gesture?.id!==event.pointerId) return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    if (!gesture.moved && Math.hypot(dx,dy)<7) return;
    gesture.moved=true;
    angle=gesture.angle+dx*.009;
    pitch=Math.max(-1.25,Math.min(1.25,gesture.pitch+dy*.008));
    draw();
  };
  function release(event,select) {
    if (!pointers.delete(event.pointerId)) return;
    if (gesture?.id===event.pointerId && select && !gesture.moved &&
        Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<9) {
      const box=canvas.getBoundingClientRect();
      pick(event.clientX-box.left,event.clientY-box.top);
    }
    if (pointers.size<2) pinch=null;
    gesture=null;
  }
  canvas.onpointerup=event=>release(event,true);
  canvas.onpointercancel=canvas.onlostpointercapture=event=>release(event,false);
  canvas.addEventListener('wheel',event=>{
    if (!model || shown==='depth') return;
    event.preventDefault();
    changeZoom(zoom*Math.exp(-event.deltaY*.0025));
  },{passive:false});
  canvas.onkeydown=event=>{
    if (!model || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Enter',' '].includes(event.key)) return;
    event.preventDefault();
    if (event.key==='Enter' || event.key===' ') {
      if (shown==='depth') addTarget(closestScanSample(model,keyboardPoint.x,keyboardPoint.y),keyboardPoint.x,keyboardPoint.y);
      else pick(canvas.clientWidth/2,canvas.clientHeight/2);
    } else {
      const deltaX=(event.key==='ArrowRight')-(event.key==='ArrowLeft');
      const deltaY=(event.key==='ArrowDown')-(event.key==='ArrowUp');
      if (shown!=='depth') {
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
    if (mode==='scale') source='scan';
    clearDraft();
    hint='';
    renderResult();
  });
  scanButtons('turn').forEach(button=>button.onclick=()=>{angle+=Number(button.dataset.scanTurn)*.25;draw();});
  scanButtons('zoom').forEach(button=>button.onclick=()=>changeZoom(zoom*1.25**Number(button.dataset.scanZoom)));
  scanButtons('layer').forEach(button=>button.onclick=()=>{
    layer=button.dataset.scanLayer;
    renderResult();
  });
  scanButtons('axis').forEach(button=>button.onclick=()=>{
    const axis=Number(button.dataset.scanAxis);
    if (activeAxes.includes(axis)) {
      if (activeAxes.length>1) activeAxes=activeAxes.filter(value=>value!==axis);
    } else activeAxes=[...activeAxes.slice(-1),axis];
    renderResult();
  });
  scanButtons('shift').forEach(input=>input.oninput=()=>{
    const axis=Number(input.dataset.scanShift);
    if (!activeAxes.includes(axis)) return;
    axisOffset[axis]=Number(input.value)*bounds.extent*.55/100;
    renderResult();
  });
  scanButtons('grid').forEach(input=>input.onchange=draw);
  scanButtons('reference').forEach(button=>button.onclick=()=>{
    referenceMode=button.dataset.scanReference;
    clearDraft();
    hint='';
    renderResult();
  });
  for (const input of [rate,limit]) input.onchange=()=>{
    const settings=captureSettings();
    if (!settings) return;
    try {storage.setItem(settingsKey,JSON.stringify({rate:settings.rate,limit:settings.limit}));} catch {}
    renderCapture();
  };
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
