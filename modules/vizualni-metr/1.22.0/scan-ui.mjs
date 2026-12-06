import { pointOnScan } from './scan-detail.mjs';
import { bindScanDetail } from './scan-detail-ui.mjs';
import { scanSurfaces, scanTextureSources } from './scan-surfaces.mjs';
import { INPUT_LONG_EDGE } from './depth-config.mjs';
import { depthPoint, distance } from './geometry.mjs';
import { decodedFrame, frameQuality, grabScanFrame, scanFrameChange, scanCaptureSettings, scanTrackingFrame } from './scan-capture.mjs';
import { closestScanSample, fitScanReferences, scanArea, scanCoordinates } from './scan-measure.mjs';
import { paintScan, scanBounds, scanDepthLayers } from './scan-display.mjs';
import { paintScanFrame, projectScanPoints, scanFrameAt } from './scan-replay.mjs';
import { createScanSensors, isSensorShake } from './scan-sensors.mjs';
import { preferRecoveredScan, shouldRecoverScan } from './scan-recovery.mjs';
import { createScanStore, restoreScanImage, storeScanImage } from './scan-store.mjs';
import { scanExportEntries } from './scan-export.mjs';

const formats = new Intl.NumberFormat('cs-CZ',{maximumFractionDigits:2});
const amount = (value,unit='m') => Number.isFinite(value) ? '≈ '+formats.format(value)+' '+unit : '—';
const issues = {
  shake:'Záběr při otřesu byl vynechán z rekonstrukce. Zpomalte pohyb.',
  detail:'Namiřte na plochy s detaily a držte telefon klidněji.',
  overlap:'Zpomalte a udržte stejnou část scény v záběru.',
  orientation:'Telefon během průjezdu nepřeklápějte mezi výškou a šířkou.',
  move:'Posuňte telefon do strany o něco dál.'
};

export function bindScanWorkspace() {
  const $=id=>document.getElementById(id);
  const root=$('scan-workspace'), video=$('scan-video'), canvas=$('scan-canvas');
  const rate=$('scan-rate'), limit=$('scan-limit'), sensorsEnabled=$('scan-use-sensors');
  const sensors=createScanSensors(), sensorTest=createScanSensors(), drafts=createScanStore();
  let draftId, offered, loadingDraft=true, pendingSave=Promise.resolve(), saving=true, failedDraft, checkpoint;
  let sensorTestTimer, sensorTestRun=0, sensorFrames=0, shakeFrames=0, importState=null;
  const storage=window.ArcadeHost?.storage??window.localStorage;
  const settingsKey='scan-capture-settings-v1';
  const captureSettings=()=>scanCaptureSettings(Number(rate.value),Number(limit.value));
  try {
    const saved=JSON.parse(storage.getItem(settingsKey));
    if (saved && scanCaptureSettings(saved.rate,saved.limit)) {
      rate.value=saved.rate;
      limit.value=saved.limit;
      sensorsEnabled.checked=saved.sensors!==false;
    }
  } catch {
    // Default settings remain available without persistent storage.
  }
  let stream, captureTimer, captureTime, previous, importJob, worker, watchdog, opening=false, generation=0;
  let sampled=0, sequence=[], trackWorker, firstTime, lastTrackIndex=-1, restoredTrackCount=0;
  let ready=false, working=false, finishing=false, finished=false, nextWindow=0, sentUntil=0, pipelineError='';
  let poses=new Map(), observations=new Map(), projectionCache=new Map();
  let replayIndex=0, replayMode='mixed', playRequest=0, recoveryTried=false;
  let frames=[], model, bounds, layers, photoView, factor, photoFactor, target;
  let references=[], nextReference=1, editingReference=null, referenceMode='segment', fit;
  let activeAxes=[0,2], axisOffset=[0,0,0], zoom=1, layer='mesh';
  const pointers=new Map();
  let pinch;
  let mode='range', shown='depth', source='scan', selected=[], angle=-.5, pitch=-.34, gesture, projection;
  let drawer='', measuring3D=false, photoWorker, photoTimer, photoFailed=false;
  let refineWorker, refineTimer, refinementNotice='', refinePointStart=Infinity;
  let hint='', keyboardPoint={x:.5,y:.5};
  const canExport=()=>sequence.length>0 && !captureTimer && !importJob && !worker && !detail.working && !detail.capturing;
  const reportExportState=()=>{if (!root.hidden) $('export').disabled=!canExport();};
  const visible=(id,yes)=>{$(id).hidden=!yes;};
  const scanButtons=(key)=>root.querySelectorAll('[data-scan-'+key+']');
  const pressed=(key,value)=>scanButtons(key).forEach(button=>button.setAttribute('aria-pressed',String(button.getAttribute('data-scan-'+key)===value)));

  let surfaceCache=new WeakMap(), materialCache=new WeakMap();
  const detail=bindScanDetail({
    base:()=>model,
    records:()=>sequence,
    bounds:()=>bounds,
    refresh:renderResult,
    onSelection:()=>setDrawer('detail'),
    onPicking:()=>{
      $('scan-pick-detail').textContent='Klepněte na část modelu k dosnímání.';
      setDrawer('',true);
    },
    persist(state,entries,replacement){
      const writes=[['detail',{kind:'detail',value:state}],...entries];
      if (replacement) writes.push(['result',{kind:'result',value:replacement}]);
      saveScan(writes,false);
    },
    apply(replacement) {
      model=replacement;
      layers=scanDepthLayers(model,photoView,factor,photoFactor);
      observations=new Map(model.observations?.map(entry=>[entry.index,entry.points]));
      projectionCache.clear();
      surfaceCache=new WeakMap();
      materialCache=new WeakMap();
      clearDraft();
    }
  });

  function presentation(current) {
    if (layer==='surface' && !surfaceCache.has(current)) surfaceCache.set(current,scanSurfaces(current,bounds.extent));
    const textured=layer!=='points' && $('scan-textures').checked;
    if (textured && !materialCache.has(current)) materialCache.set(current,{...scanTextureSources(current,sequence,detail.assets),cache:new Map()});
    return {surfaces:surfaceCache.get(current),material:textured?materialCache.get(current):null};
  }

  function setDrawer(next,focusCanvas=false) {
    if (drawer==='detail' && next!=='detail') detail.pause();
    drawer=next;
    const dialog=$('scan-drawer');
    dialog.hidden=!drawer;
    dialog.scrollTop=0;
    $('scan-drawer-title').textContent={view:'Pohled',measure:'Měření',detail:'Dosnímání'}[drawer]??'';
    for (const button of scanButtons('panel')) {
      button.setAttribute('aria-expanded',String(button.dataset.scanPanel===drawer));
    }
    renderResult();
    if (focusCanvas) canvas.focus({preventScroll:true});
  }


  function status(message='',work=false,portion) {
    const label=$('scan-status');
    if (label.textContent!==message) label.textContent=message;
    visible('scan-progress',work);
    if (Number.isFinite(portion)) $('scan-progress').value=Math.min(1,Math.max(0,portion));
    else $('scan-progress').removeAttribute('value');
  }

  function saveScan(entries=[],saveState=true) {
    if (!saving || (draftId && draftId===failedDraft) || (!draftId && !sequence.length && !importState)) return;
    draftId??=crypto.randomUUID();
    const id=draftId;
    const state=saveState?structuredClone({id,count:sequence.length,
      phase:finished?'result':finishing?'processing':importState?'importing':'capture',
      settings:{...captureSettings(),sensors:sensorsEnabled.checked},importState,
      sensors:sensors.snapshot(firstTime),references,axisOffset,activeAxes,pipelineError}):null;
    pendingSave=pendingSave.then(async()=>{
      if (failedDraft===id) return;
      const values=[];
      for (const [key,value] of entries) values.push([key,typeof value==='function'?await value():value]);
      if (!await drafts.write(id,state,values)) throw new Error('Uložen byl jiný průjezd.');
      if (state && id===draftId) $('scan-save-status').textContent='Uloženo v zařízení · '+state.count+' snímků';
    }).catch(()=>{
      failedDraft=id;
      if (id===draftId) $('scan-save-status').textContent='Průjezd se nepodařilo uložit do zařízení. Dostupná data si můžete stáhnout v ZIPu.';
    });
  }

  async function findDraft() {
    try {offered=await drafts.state();}
    catch {
      saving=false;
      $('scan-save-status').textContent='Úložiště v zařízení je nedostupné. Průjezd se nebude průběžně ukládat.';
    } finally {
      loadingDraft=false;
      renderCapture();
    }
  }

  async function clearDraftStorage() {
    stopSensorTest();
    const id=offered?.id??draftId;
    loadingDraft=true;
    reset();
    try {
      await pendingSave;
      if (id) await drafts.discard(id);
      if (saving) offered=await drafts.state();
    } catch {
      saving=false;
      offered=null;
      $('scan-save-status').textContent='Uložený průjezd se nepodařilo smazat.';
    } finally {
      loadingDraft=false;
      renderCapture();
    }
  }

  async function restoreDraft() {
    if (loadingDraft || !offered) return;
    loadingDraft=true;
    renderCapture();
    try {
      const loaded=await drafts.load(offered.id);
      if (!loaded || loaded.frames.length!==loaded.state.count) throw new Error('Neúplný průjezd.');
      const {state,frames:records,tracks,photo,result,video:clip}=loaded;
      const tracksByIndex=new Map(tracks.map(row=>[row.frameIndex,row.value]));
      const decoded=[];
      for (const {blob,...record} of records) decoded.push({...record,track:tracksByIndex.get(record.index),image:await restoreScanImage(blob)});
      draftId=state.id;
      offered=null;
      $('scan-save-status').textContent='Uloženo v zařízení · '+state.count+' snímků';
      rate.value=state.settings.rate;
      limit.value=state.settings.limit;
      sensorsEnabled.checked=state.settings.sensors;
      sequence=decoded;
      sampled=sequence.length;
      frames=sequence.filter(record=>record.geometryIndex!=null).map(record=>record.image);
      previous=sequence.findLast(record=>record.geometryIndex!=null)?.quality;
      const last=sequence.at(-1), segment=Math.max(0,...sequence.map(row=>row.sensor?.segment??0));
      firstTime=state.importState || last?.source==='video'?0:performance.now()-(last?.timeMs??0)-1000;
      sensors.restore(state.sensors,firstTime,segment);
      sensorFrames=sequence.filter(record=>record.sensor).length;
      shakeFrames=sequence.filter(record=>record.decision==='shake').length;
      checkpoint=loaded.checkpoint;
      if (checkpoint) retainPoses(checkpoint.poses);
      photoView=photo;
      references=state.references??[];
      nextReference=Math.max(0,...references.map(reference=>reference.id))+1;
      axisOffset=state.axisOffset??axisOffset;
      activeAxes=state.activeAxes??activeAxes;
      if (state.phase==='result') {
        completeScan(result,false);
        if (model && await detail.restore(loaded.detail,loaded.detailImages)) setDrawer('detail');
        if (state.pipelineError) status(state.pipelineError+' Průlet a diagnostický export jsou dostupné.');
        updateReferences(false);
      } else {
        restoredTrackCount=sequence.findIndex(record=>!record.track);
        if (restoredTrackCount<0) restoredTrackCount=sequence.length;
        for (const record of sequence) trackInBackground(record);
        if (state.importState && clip) void useVideo(clip,state.importState);
        else if (state.phase==='processing' && frames.length>=3) runScan();
        else status('Průjezd obnoven. Můžete pokračovat kamerou nebo vyhodnotit uložené záběry.');
      }
    } catch {
      if (!offered) offered={id:draftId,count:sampled};
      reset();
      status('Uložený průjezd se nepodařilo načíst. Můžete to zkusit znovu nebo začít nový.');
    } finally {
      loadingDraft=false;
      renderCapture();
    }
  }

  const sensorSignals=[
    ['orientace',sample=>sample?.orientation],
    ['gyroskop',sample=>sample?.angularSpeed!=null],
    ['zrychlení',sample=>sample?.hasAcceleration]
  ];
  function stopSensorTest() {
    clearInterval(sensorTestTimer);
    sensorTestTimer=null;
    sensorTestRun++;
    sensorTest.stop();
  }
  function testSensors() {
    stopSensorTest();
    sensorTest.reset();
    const run=sensorTestRun, start=performance.now(), detected=new Set(), changed=new Set();
    let first;
    $('scan-sensor-test-status').textContent='Pomalu nakloňte telefon a pak s ním mírně pohněte.';
    void sensorTest.start();
    sensorTestTimer=setInterval(()=>{
      if (run!==sensorTestRun) return;
      const now=performance.now(), sample=sensorTest.sample(now);
      for (const [label,signal] of sensorSignals) if (signal(sample)) detected.add(label);
      if (sample?.orientation) {
        first??=sample.orientation;
        if (Math.hypot(...sample.orientation.map((value,i)=>value-first[i]))>.12) changed.add('orientace');
      }
      if (sample?.angularSpeed>8) changed.add('gyroskop');
      if (sample?.acceleration>.6) changed.add('zrychlení');
      if (now-start<5500) return;
      stopSensorTest();
      const names=labels=>sensorSignals.map(([label])=>label).filter(label=>labels.has(label)).join(', ');
      $('scan-sensor-test-status').textContent=detected.size?
        'Přijímám: '+names(detected)+'. '+(changed.size?'Změnu pohybem potvrdily: '+names(changed)+'.':'Pohyb se během testu nepotvrdil.'):
        'Telefon neposkytl údaje ze senzorů. Zkontrolujte oprávnění k pohybu v prohlížeči.';
      renderCapture();
    },100);
    renderCapture();
  }

  function showLiveSensors(sample) {
    const channels=sensorSignals.filter(([,signal])=>signal(sample)).map(([label])=>label);
    $('scan-sensors-status').textContent=!sensorsEnabled.checked?'Senzory jsou vypnuté.':
      (channels.length?'Aktivní senzory: '+channels.join(', ')+'.':
        'Čekám na čerstvé údaje ze senzorů. Snímání obrazu pokračuje.')+
      ' Záběry se senzorovými údaji '+sensorFrames+' / '+sampled+
      (shakeFrames?' · Vynecháno kvůli otřesu '+shakeFrames:'');
  }

  function showSensorUsage() {
    const aided=[...poses.values()].filter(pose=>pose.verified && pose.sensorRotation).length;
    $('scan-sensor-usage').textContent=sequence[0]?.source==='camera'?
      'Záběry se senzorovými údaji '+sensorFrames+' / '+sampled+' · Ověřené korekce natočení '+aided+
      (shakeFrames?' · Vynecháno kvůli otřesu '+shakeFrames:''):'';
  }

  function renderCapture() {
    const choose=Boolean(offered || loadingDraft);
    visible('scan-restore',Boolean(offered));
    if (offered) {
      const detail={capture:'Rozpracované snímání',processing:'Přerušené zpracování',
        importing:'Přerušený import videa',result:'Poslední výsledek'};
      $('scan-restore-summary').textContent=(detail[offered.phase]??'Uložený průjezd')+' · '+offered.count+' snímků';
    }
    $('scan-resume').disabled=$('scan-discard').disabled=loadingDraft;
    visible('scan-capture',!finished && !choose);
    const resultVisible=finished && !choose;
    visible('scan-result',resultVisible);
    const statusRow=$('scan-status').parentElement;
    const statusParent=resultVisible?$('scan-result-info'):root;
    if (statusRow.parentElement!==statusParent) {
      if (resultVisible) statusParent.append(statusRow);
      else root.insertBefore(statusRow,$('scan-result'));
    }
    const canContinue=(!sampled || sequence.at(-1)?.source==='camera') && sampled<(captureSettings()?.limit??50) && !finishing;
    visible('scan-camera',!stream && canContinue);
    $('scan-camera').textContent=sampled?'Znovu zapnout kameru':'Zapnout kameru';
    $('scan-test-sensors').disabled=Boolean(captureTimer || sensorTestTimer || importJob || finishing);
    $('scan-camera').disabled=opening || !navigator.mediaDevices?.getUserMedia || Boolean(worker || importJob);
    visible('scan-open',!stream && !sampled);
    $('scan-open').disabled=Boolean(worker || importJob);
    const max=captureSettings()?.limit??50;
    visible('scan-record',Boolean(stream && sampled<max && !captureTimer));
    $('scan-record').textContent=sampled?'Pokračovat ve snímání':'Zachytit průjezd';
    $('scan-record').disabled=opening || video.readyState<2;
    visible('scan-finish',Boolean(captureTimer || sequence.length));
    $('scan-finish').textContent=captureTimer?'Dokončit sken':'Vyhodnotit sken';
    $('scan-finish').disabled=Boolean(finishing || importJob);
    visible('scan-reset',Boolean(sampled || captureTimer || stream || opening || worker || importJob));
    visible('scan-capture-progress',Boolean(sampled || captureTimer));
    rate.disabled=limit.disabled=sensorsEnabled.disabled=Boolean(sampled || captureTimer || importJob || worker);
    $('scan-count').textContent=sampled+' / '+max+' snímků · '+frames.length+' se změnou pohledu';
    $('scan-coverage').max=max;
    $('scan-coverage').value=sampled;
    drawLive();
    reportExportState();
  }

  function stopCapture() {
    clearInterval(captureTimer);
    captureTimer=null;
  }

  function closeCamera() {
    stopCapture();
    sensors.stop();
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
    ready=working=false;
  }

  function reset() {
    importJob?.abort();
    importJob=null;
    stopWorker();
    recoveryTried=false;
    stopRefinement();
    refinementNotice='';
    refinePointStart=Infinity;
    closeCamera();
    sensors.reset();
    stopSensorTest();
    previous=model=bounds=layers=photoView=factor=photoFactor=target=null;
    detail.reset();
    surfaceCache=new WeakMap();
    materialCache=new WeakMap();
    draftId=checkpoint=importState=null;
    sensorFrames=shakeFrames=0;
    frames=[];
    sequence=[];
    sampled=0;
    trackWorker?.terminate();
    trackWorker=null;
    firstTime=null;
    lastTrackIndex=-1;
    restoredTrackCount=0;
    finishing=finished=false;
    nextWindow=sentUntil=0;
    pipelineError='';
    poses=new Map();
    observations=new Map();
    projectionCache=new Map();
    pauseReplay();
    replayIndex=0;
    replayMode='mixed';
    $('scan-tracking-status').textContent='';
    $('scan-sensors-status').textContent='';
    $('scan-sensor-test-status').textContent='';
    $('scan-live-geometry').textContent='';
    $('scan-sensor-usage').textContent='';
    if (saving) $('scan-save-status').textContent='';
    references=[];fit=null;editingReference=null;nextReference=1;referenceMode='segment';
    activeAxes=[0,2];axisOffset=[0,0,0];zoom=1;layer='mesh';
    pointers.clear();pinch=null;
    angle=-.5;
    pitch=-.34;
    mode='range';
    shown='depth';
    drawer='';
    measuring3D=false;
    $('scan-drawer').hidden=true;
    stopPhotoEstimate();
    photoFailed=false;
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

  function drawLive() {
    const record=sequence[lastTrackIndex];
    const visibleOverlay=Boolean(stream && captureTimer && record && $('scan-live-points').checked);
    visible('scan-live-overlay',visibleOverlay);
    if (visibleOverlay) paintScanFrame($('scan-live-overlay'),record);
  }

  function trackInBackground(record) {
    try {
      if (!trackWorker) {
        const active=trackWorker=new Worker(new URL('./scan-track-worker.mjs',import.meta.url),{type:'module'});
        active.onmessage=({data})=>{
          if (active!==trackWorker || !sequence[data.index]) return;
          const {index,...track}=data;
          sequence[index].track=track;
          if (!restoredTrackCount || index>=restoredTrackCount) {
            saveScan([['track/'+index,{kind:'track',frameIndex:index,value:track}]],false);
          }
          if (index>lastTrackIndex) lastTrackIndex=index;
          const report=track.tracked+' sledovaných · '+track.added+' nových · '+track.lost+' vyřazených';
          $('scan-tracking-status').textContent=report;
          drawLive();
          if (finished && shown==='replay' && replayIndex===index) drawReplay();
        };
        active.onerror=()=>{
          if (active!==trackWorker) return;
          active.terminate();
          trackWorker=null;
          $('scan-tracking-status').textContent='Průběžné sledování bodů v obraze se přerušilo.';
        };
      }
      const frame=scanTrackingFrame(record.image,record.index);
      trackWorker.postMessage(frame,[frame.gray.buffer]);
    } catch {
      $('scan-tracking-status').textContent='Průběžné sledování bodů není dostupné.';
    }
  }

  function acceptFrame(input,time,source) {
    if (!input.videoWidth || !input.videoHeight || input.readyState<2) return;
    const candidate=frameQuality(input);
    const sensor=source==='camera' && sensorsEnabled.checked?sensors.sample(time):null;
    const visualDecision=scanFrameChange(previous,candidate);
    const decision=visualDecision==='accept' && isSensorShake(sensor)?'shake':visualDecision;
    firstTime??=time;
    const timeMs=Math.max((sequence.at(-1)?.timeMs??-1)+1,Math.round(time-firstTime));
    const image=grabScanFrame(input);
    const record={index:sequence.length,image,timeMs,source,decision,geometryIndex:null,sensor};
    if (sensor) sensorFrames++;
    if (decision==='shake') shakeFrames++;
    sequence.push(record);
    sampled=sequence.length;
    trackInBackground(record);
    if (decision==='accept') {
      previous=record.quality=candidate;
      record.geometryIndex=frames.length;
      frames.push(image);
      if (frames.length>=5 && !pipelineError) ensurePipeline();
      pumpScan();
    }
    const {image:canvas,track,...saved}=record;
    if (saving) saveScan([[record.index,async()=>({...saved,blob:await storeScanImage(canvas)})]]);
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
      if (id===generation) status(sampled?'Namiřte na místo, kde jste skončili, a pokračujte s překryvem.':
        'Připravte si překrývající se průjezd scénou.');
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
    stopSensorTest();
    if (sensorsEnabled.checked) void sensors.start();
    const take=()=>{
      if (video.currentTime===captureTime) return;
      captureTime=video.currentTime;
      const decision=acceptFrame(video,performance.now(),'camera');
      const sensor=sequence.at(-1)?.sensor;
      showLiveSensors(sensor);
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

  async function useVideo(file,resume) {
    if (!file) return;
    const settings=captureSettings();
    if (!settings) {rate.reportValidity();limit.reportValidity();return;}
    if (!resume) reset();
    importState=resume??{next:0};
    if (!resume) saveScan([['video',{kind:'video',value:file}]]);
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
      for (let i=importState.next;i<count;i++) {
        if (job.signal.aborted) return;
        const time=i/settings.rate;
        if (Math.abs(time-clip.currentTime)>.009) {
          const seeked=decodedFrame(clip,'seeked',job.signal);
          clip.currentTime=time;
          await seeked;
        }
        importState.next=i+1;
        acceptFrame(clip,time*1000,'video');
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
        importJob=importState=null;
        saveScan([['video',undefined]]);
        renderCapture();
      }
    }
  }

  function retainPoses(incoming=[]) {
    for (const pose of incoming) poses.set(pose.index,pose);
    projectionCache.clear();
  }

  function completeScan(result,persist=true) {
    finished=true;
    finishing=false;
    if (result?.samples.length>=3) {
      model=result;
      shown='model';
      bounds=scanBounds(model);
      layers=scanDepthLayers(model,photoView);
      layer=model.triangles?.length?'surface':'points';
      observations=new Map(result.observations?.map(entry=>[entry.index,entry.points]));
      if (result.method==='akaze') poses.clear();
      retainPoses(result.poses);
    } else {
      shown='replay';
      model=null;
    }
    const verified=[...poses.values()].filter(pose=>pose.verified).length;
    showSensorUsage();
    status(model?formats.format(model.samples.length)+' bodů · '+formats.format(model.pruned??0)+
      ' odfiltrovaných · '+verified+' ověřených poloh kamery z '+sequence.length+' záběrů.'+
      (model.method==='akaze'?' Polohy byly obnoveny porovnáním snímků.':model.skipped?' Nepřipojené skupiny: '+model.skipped+'.':''):
      'Pro 3D mračno je příliš málo potvrzených bodů. Průlet a diagnostický export jsou dostupné.');
    const firstLocated=sequence.findIndex(record=>poses.get(record.geometryIndex)?.verified);
    replayIndex=Math.max(0,firstLocated);
    renderCapture();
    renderResult();
    if (persist) saveScan([['result',{kind:'result',value:model}]]);
  }

  function touchWatchdog() {
    clearTimeout(watchdog);
    watchdog=setTimeout(()=>pipelineFailed('Výpočet poloh kamery se přerušil. Zkuste vyhodnotit průlet znovu.'),120000);
  }

  function pipelineFailed(message) {
    pipelineError=message;
    stopWorker();
    if (finishing) {
      if (!recoveryTried && shouldRecoverScan(null,frames.length)) {
        recoverGeometry(null);
      } else {
        completeScan(null);
        status(message+' Průlet a diagnostický export jsou dostupné.');
      }
    } else {
      $('scan-live-geometry').textContent=message;
      renderCapture();
    }
  }

  function ensurePipeline() {
    if (worker || frames.length<3) return;
    try {
      const active=worker=new Worker(new URL('./depth-worker.mjs',import.meta.url),{type:'module'});
      nextWindow=checkpoint?.nextWindow??0;
      sentUntil=checkpoint?.sentUntil??0;
      ready=working=false;
      pipelineError='';
      poses=new Map();
      retainPoses(checkpoint?.poses);
      active.onerror=()=>{if (worker===active) pipelineFailed('Výpočet poloh kamery se nepodařilo spustit.');};
      active.onmessage=({data})=>{
        if (worker!==active) return;
        if (data.type==='progress') {
          touchWatchdog();
          if (finishing) status(data.message,true,data.portion);
          else $('scan-live-geometry').textContent=data.message;
        } else if (data.type==='scan-ready') {
          clearTimeout(watchdog);
          ready=true;
          pumpScan();
        } else if (data.type==='scan-window') {
          clearTimeout(watchdog);
          working=false;
          retainPoses(data.poses);
          checkpoint={fusion:data.checkpoint,poses:data.poses,sentUntil,nextWindow};
          if (data.checkpoint) saveScan([['window',checkpoint]],false);
          const verified=data.poses.filter(pose=>pose.verified).length;
          showSensorUsage();
          const lastPose=data.poses.findLast(pose=>pose.verified);
          const position=lastPose ? ' · X '+formats.format(lastPose.position[0])+' Y '+
            formats.format(-lastPose.position[1])+' Z '+formats.format(lastPose.position[2])+' rel.' : '';
          $('scan-live-geometry').textContent=verified+' ověřených poloh · '+formats.format(data.points)+' bodů'+position;
          if (finishing) status('Vyhodnoceno '+sentUntil+' / '+frames.length+' použitelných záběrů.',true,sentUntil/frames.length);
          pumpScan();
        } else if (data.type==='scan') {
          stopWorker();
          if (!recoveryTried && shouldRecoverScan(data.model,frames.length)) recoverGeometry(data.model);
          else completeScan(data.model);
        } else if (data.type==='error') {
          const reason=typeof data.message==='string' && data.message.length<280?' '+data.message:'';
          pipelineFailed('Sken se nepodařilo spočítat.'+reason);
        }
      };
      active.postMessage({type:'scan-begin',checkpoint:checkpoint?.fusion});
      touchWatchdog();
    } catch {
      pipelineFailed('Výpočet poloh kamery se nepodařilo spustit.');
    }
  }

  function scanImages(indices) {
    const first=frames[0],ratio=Math.min(1,540/Math.max(first.width,first.height));
    const canvas=document.createElement('canvas');
    const width=canvas.width=Math.round(first.width*ratio),height=canvas.height=Math.round(first.height*ratio);
    const context=canvas.getContext('2d',{willReadFrequently:true});
    return indices.map(index=>{
      context.drawImage(frames[index],0,0,width,height);
      return {index,width,height,data:context.getImageData(0,0,width,height).data};
    });
  }

  function recoverGeometry(previous) {
    if (worker || frames.length<3) return;
    recoveryTried=true;
    finished=false;
    finishing=true;
    saveScan();
    status('Zkouším spojit záběry podle shod v obraze…',true);
    renderCapture();

    let current;
    const finish=(recovered,failed=false)=>{
      if (current && worker!==current) return;
      stopWorker();
      if (preferRecoveredScan(previous,recovered)) {
        if (recovered.referenceIndex!==(previous?.referenceIndex??0)) {
          stopPhotoEstimate();
          photoView=null;
        }
        pipelineError='';
        clearDraft();
        completeScan(recovered);
      } else {
        completeScan(previous);
        if (failed || !previous) status('Záběry se nepodařilo spolehlivě spojit. Průlet a diagnostický export jsou dostupné.');
      }
    };
    try {
      current=worker=new Worker(new URL('./scan-recovery-worker.js',import.meta.url));
      current.onerror=()=>finish(null,true);
      const schedule=()=>{
        clearTimeout(watchdog);
        watchdog=setTimeout(()=>finish(null,true),90000);
      };
      current.onmessage=({data})=>{
        if (worker!==current) return;
        if(data.type==='progress'){
          status(data.text,true);
          schedule();
        } else if(data.type==='result')finish(data.model);
        else if(data.type==='error')finish(null,true);
      };
      const input=scanImages(frames.map((_,index)=>index));
      const calibration=previous?.poses?.find(pose=>pose.index===0);
      current.postMessage({frames:input,calibration},input.map(frame=>frame.data.buffer));
      schedule();
    } catch { finish(null,true); }
  }

  function stopRefinement() {
    clearTimeout(refineTimer);
    refineWorker?.terminate();
    refineWorker=null;
  }

  function canRefine() {
    const verified=model?.poses?.filter(pose=>pose.verified).length??0;
    return frames.length>=3 && verified>=3 && (model.refinement?.passes.length??0)<3;
  }

  function refineReadout() {
    visible('scan-refine-status',shown==='model' && Boolean(refineWorker || refinementNotice));
    visible('scan-refine-progress',Boolean(refineWorker));
    visible('scan-refine-stop',Boolean(refineWorker || refinementNotice));
    $('scan-refine-stop').textContent=refineWorker?'Zastavit':'Skrýt';
    const label=$('scan-refine-message');
    if(label.textContent!==refinementNotice)label.textContent=refinementNotice;
  }

  function startRefinement() {
    if(refineWorker || worker || !canRefine() || detail.working || detail.capturing || detail.comparing) return;
    let current;
    const end=message=>{
      if(current && current!==refineWorker)return;
      stopRefinement();
      refinementNotice=message;
      renderResult();
    };
    const rearm=()=>{
      clearTimeout(refineTimer);
      refineTimer=setTimeout(()=>end('Výpočet se zastavil. Uložené průchody můžete doplnit z nabídky Pohled.'),120000);
    };
    try {
      current=refineWorker=new Worker(new URL('./scan-refine-worker.mjs',import.meta.url),{type:'module'});
      current.onerror=()=>end('Výpočet se nepodařilo spustit.');
      current.onmessage=({data})=>{
        if(current!==refineWorker)return;
        if(data.type==='progress'){
          const done=model.refinement?.passes.length??0;
          refinementNotice='Průchod '+data.pass+' / 3 · pohled '+data.anchor+' z '+data.total+
            (done?' · celkem '+formats.format(model.samples.length)+' bodů':'');
          $('scan-refine-progress').value=data.pass-1+(data.anchor-1)/data.total;
          rearm();
          refineReadout();
        } else if(data.type==='pass'){
          model=data.model;
          refinePointStart=data.before;
          layers=scanDepthLayers(model,photoView,factor,photoFactor);
          observations=new Map(model.observations?.map(entry=>[entry.index,entry.points]));
          projectionCache.clear();
          const text='Průchod '+data.pass+' / 3 · +'+formats.format(data.added)+' bodů';
          refinementNotice=text;
          $('scan-refine-progress').value=data.pass;
          status(formats.format(model.samples.length)+' bodů · '+formats.format(model.triangles.length)+' trojúhelníků · '+text+'.');
          saveScan([['result',{kind:'result',value:model}]],false);
          rearm();
          renderResult();
        } else if(data.type==='complete'){
          const total=model.refinement.passes.reduce((n,pass)=>n+pass.added,0);
          end('Zpřesnění dokončeno · +'+formats.format(total)+' potvrzených bodů.');
        } else if(data.type==='error')end('Průchod se nepodařilo dokončit. Uložené průchody můžete doplnit z nabídky Pohled.');
      };
      const inputs=scanImages(model.poses.filter(pose=>pose.verified && frames[pose.index]).map(pose=>pose.index));
      pauseReplay();
      shown='model';
      refinementNotice='Připravuji snímky ke zpřesnění…';
      $('scan-refine-progress').value=model.refinement?.passes.length??0;
      setDrawer('',true);
      current.postMessage({model,frames:inputs,extent:bounds.extent},inputs.map(frame=>frame.data.buffer));
      rearm();
    } catch {end('Snímky se nepodařilo připravit ke zpřesnění.');}
  }

  const inferenceImages=new WeakMap();
  function windowFrames(images,start) {
    const first=frames[0], ratio=INPUT_LONG_EDGE/Math.max(first.width,first.height);
    const width=Math.max(28,Math.round(first.width*ratio/14)*14),height=Math.max(28,Math.round(first.height*ratio/14)*14);
    const input=document.createElement('canvas');
    input.width=width;
    input.height=height;
    const context=input.getContext('2d',{willReadFrequently:true});
    return images.map((image,index)=>{
      let pixels=inferenceImages.get(image);
      if (!pixels) {
        context.drawImage(image,0,0,width,height);
        pixels=context.getImageData(0,0,width,height).data;
        inferenceImages.set(image,pixels);
      }
      const record=sequence.find(frame=>frame.geometryIndex===start+index);
      return {width,height,data:pixels.slice(),tracks:record?.track?.points,sensor:record?.sensor};
    });
  }

  function stopPhotoEstimate() {
    clearTimeout(photoTimer);
    photoWorker?.terminate();
    photoWorker=null;
  }

  function requestPhotoEstimate() {
    if (photoView || photoWorker || !frames.length) return;
    photoFailed=false;
    const fail=()=>{
      stopPhotoEstimate();
      photoFailed=true;
      renderResult();
    };
    try {
      const current=photoWorker=new Worker(new URL('./depth-worker.mjs',import.meta.url),{type:'module'});
      current.onerror=fail;
      current.onmessage=({data})=>{
        if (current!==photoWorker) return;
        if (data.type==='error') {fail();return;}
        if (data.type!=='single') return;
        photoView=data.views[0];
        stopPhotoEstimate();
        references=references.map(reference=>reference.original==null?
          {...reference,original:photoReferenceDistance(reference.points)}:reference);
        updateReferences(false);
        saveScan([['photo',{kind:'photo',value:photoView}]]);
      };
      const frameIndex=model?.referenceIndex??0;
      const input=windowFrames([frames[frameIndex]],frameIndex);
      current.postMessage({frames:input},input.map(frame=>frame.data.buffer));
      photoTimer=setTimeout(fail,120000);
    } catch {fail();}
  }

  function pumpScan() {
    if (!worker || !ready || working) return;
    const size=sentUntil?6:5;
    const last=Math.min(nextWindow+size,frames.length);
    if (last>sentUntil && last-nextWindow>=3 && (finishing || last-nextWindow===size)) {
      try {
        const input=windowFrames(frames.slice(nextWindow,last),nextWindow);
        worker.postMessage({type:'scan-batch',frames:input,start:nextWindow},input.map(frame=>frame.data.buffer));
        working=true;
        sentUntil=last;
        frames.slice(nextWindow,nextWindow+2).forEach(image=>inferenceImages.delete(image));
        nextWindow+=2;
        touchWatchdog();
      } catch {
        pipelineFailed('Záběry se nepodařilo připravit k výpočtu.');
      }
    } else if (finishing && last<=sentUntil) {
      worker.postMessage({type:'scan-finish'});
      working=true;
      touchWatchdog();
    }
  }

  function runScan() {
    if (finishing || importJob || !sequence.length) return;
    stopSensorTest();
    closeCamera();
    if (frames.length<3) {
      completeScan(null);
      return;
    }
    finishing=true;
    showSensorUsage();
    saveScan();
    status('Dokončuji odhad dráhy kamery a mračna…',true);
    ensurePipeline();
    pumpScan();
    renderCapture();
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

  function drawReplay() {
    const record=sequence[replayIndex];
    if (!record || root.hidden) return;
    const pose=poses.get(record.geometryIndex);
    let projected=projectionCache.get(replayIndex);
    if (!projected && replayMode!=='image') {
      projected=projectScanPoints(model,pose,observations.get(record.geometryIndex));
      projectionCache.set(replayIndex,projected);
    }
    paintScanFrame(canvas,record,{mode:replayMode,projected});
    $('scan-timeline').max=Math.max(0,sequence.length-1);
    $('scan-timeline').value=replayIndex;
    $('scan-time').textContent=(replayIndex+1)+' / '+sequence.length+' · '+formats.format(record.timeMs/1000)+' s';
    $('scan-view-label').textContent='Průlet · '+(replayMode==='cloud'?'mračno':replayMode==='image'?'obraz':'obraz a body');
    const status=pose?.verified?'Ověřená poloha kamery'+(replayMode==='image'?'.':' · '+(projected?.length??0)+' promítnutých bodů.'):
      pose?'Poloha kamery z tohoto záběru zůstala neověřená.':'K tomuto záběru se nepodařilo přiřadit 3D polohu.';
    $('scan-pose-status').textContent=status+(replayMode==='mixed'?' Žlutě jsou sledované body v obraze, zeleně promítnuté 3D body.':'');
  }

  function pauseReplay() {
    cancelAnimationFrame(playRequest);
    playRequest=0;
    $('scan-play').textContent='Přehrát';
  }

  function toggleReplay() {
    if (playRequest) {
      pauseReplay();
      return;
    }
    if (sequence.length<2) return;
    if (replayIndex>=sequence.length-1) replayIndex=0;
    const started=performance.now(), initial=sequence[replayIndex].timeMs;
    $('scan-play').textContent='Pozastavit';
    const animate=now=>{
      if (shown!=='replay' || !finished || root.hidden) {
        pauseReplay();
        return;
      }
      const index=scanFrameAt(sequence,initial+now-started);
      if (index!==replayIndex) {
        replayIndex=index;
        drawReplay();
      }
      if (replayIndex===sequence.length-1) pauseReplay();
      else playRequest=requestAnimationFrame(animate);
    };
    playRequest=requestAnimationFrame(animate);
  }

  function draw() {
    if (shown==='replay') {drawReplay();return;}
    if (!model || root.hidden) return;
    const origin=scanOrigin();
    const grids=[...root.querySelectorAll('[data-scan-grid]')].map(input=>input.checked);
    const step=factor>0 ? .5/factor : bounds.extent/8;
    const current=shown==='model'?(detail.candidate??model):model;
    const appearance=shown==='depth'?{}:presentation(current);
    const visibleHeight=Math.max(80,canvas.clientHeight-$('scan-drawer').offsetHeight);
    projection=paintScan(canvas,{image:frames[model.referenceIndex??0],layers,model:current,bounds,selected,target,references,angle,pitch,zoom,origin,step,grids,layer,
      ...appearance,visibleHeight,newSince:shown==='model'?refinePointStart:Infinity,area:shown==='model'?detail.area:null,coverage:shown==='model'?detail.hints:[],
      shown,source,mode,measurement:mode==='range'?$('scan-corrected').textContent:$('scan-measurement').textContent,
      path:$('scan-show-path').checked?model.poses:null,currentCamera:sequence[replayIndex]?.geometryIndex});
  }

  function renderResult() {
    if (!finished) return;
    const replay=shown==='replay';
    visible('scan-drawer-view',drawer==='view');
    visible('scan-recover-saved',!refineWorker && !references.length && !detail.area && shouldRecoverScan(model,frames.length));
    visible('scan-refine-saved',canRefine() && !refineWorker && !detail.comparing);
    $('scan-refine-saved').textContent=model?.refinement?.passes.length?'Pokračovat ve zpřesnění':'Zpřesnit ve 3 průchodech';
    refineReadout();
    visible('scan-replay',replay && drawer==='view');
    visible('scan-measure-tools',!replay && drawer==='measure');
    visible('scan-detail-tools',shown==='model' && drawer==='detail');
    $('scan-result').dataset.view=shown;
    const busyPhoto=Boolean(photoWorker);
    const photoButton=root.querySelector('[data-scan-source="photo"]');
    photoButton.disabled=busyPhoto;
    photoButton.textContent=busyPhoto?'Počítám odhad…':photoFailed?'Zkusit odhad znovu':'Odhad z fotky';
    root.querySelector('[data-scan-panel="measure"]').disabled=replay;
    root.querySelector('[data-scan-panel="detail"]').disabled=!model || Boolean(refineWorker);
    visible('scan-dock-step',measuring3D && !replay);
    $('scan-dock-mode').textContent=measuring3D && !replay?
      {range:'Od kamery',length:'Bod–bod',area:'Plocha',scale:'Měřítko'}[mode]:'Měřit';
    detail.setReadOnly(shown!=='model' || Boolean(refineWorker));
    visible('scan-reset-view',!replay && shown!=='depth');
    visible('scan-pick-detail',shown==='model' && detail.selecting);
    scanButtons('view').forEach(button=>{button.disabled=!model && button.dataset.scanView!=='replay';});
    pressed('view',shown);
    if (replay) {
      projection=null;
      visible('scan-spectrum',false);
      canvas.classList.remove('scan-orbiting');
      canvas.setAttribute('aria-label','Zaznamenaný průlet');
      pressed('replay',replayMode);
      $('scan-play').disabled=sequence.length<2;
      for (const id of ['scan-orbit','scan-layers','scan-surface-options','scan-source','scan-coordinates-panel']) visible(id,false);
      drawReplay();
      return;
    }
    if (!model) return;
    canvas.setAttribute('aria-label','Vyberte bod na snímku nebo v 3D modelu');
    const isDepth=shown==='depth', isRange=mode==='range', isScale=mode==='scale';
    visible('scan-orbit',!isDepth);
    visible('scan-layers',!isDepth);
    visible('scan-surface-options',!isDepth);
    if (shown==='model') detail.render();
    reportExportState();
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
    $('scan-view-label').textContent=!isDepth?({surface:'Rovné plochy',mesh:'Síť skenu',points:'Mračno bodů'}[layer]):source==='photo'?'Odhad z fotky':'Po 3D korekci';
    if (!isDepth) $('scan-view-label').textContent+=' · '+formats.format((detail.candidate??model).samples.length)+' bodů';
    root.querySelector('[data-scan-layer="mesh"]').disabled=!model.triangles?.length;
    root.querySelector('[data-scan-layer="surface"]').disabled=!model.triangles?.length;
    $('scan-textures').disabled=layer==='points';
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
    const result=mode==='range'?$('scan-corrected').textContent:$('scan-measurement').textContent;
    const remaining=pointLimit()-points.length;
    const prompt=mode==='area'?'Vrcholy: '+points.length:
      remaining===2?'Vyberte první bod':remaining===1 && points.length?'Vyberte druhý bod':
      remaining===1?'Vyberte bod':mode==='scale'?'Zadejte známý rozměr':'Doplňte měřítko';
    $('scan-dock-step').textContent=hint || (mode!=='scale' && result!=='—'?result:prompt);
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

  function updateReferences(persist=true) {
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
    if (persist) saveScan();
  }

  function photoReferenceDistance([a,b]) {
    const originalPoint=point=>photoView && Number.isFinite(point.x) && Number.isFinite(point.y)?depthPoint(photoView,point):null;
    const originalA=originalPoint(a), originalB=b?originalPoint(b):null;
    return originalA?(b?(originalB?distance(originalA.xyz,originalB.xyz):null):distance(originalA.xyz)):null;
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
    const original=photoReferenceDistance(selected);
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
    if (mode==='scale' && selected.length===limit && drawer!=='measure') setDrawer('measure');
    else renderResult();
  }

  function pick(x,y) {
    if (!projection) return;
    if (shown==='model' && detail.comparing) return;
    if (shown==='model' && detail.selecting) {
      const areaPoint=pointOnScan(x,y,projection);
      if (areaPoint) detail.select(areaPoint);
      else $('scan-pick-detail').textContent='Klepněte na viditelnou část modelu.';

      return;
    }
    const marker=projection.coverageMarkers?.find(({screen})=>Math.hypot(x-screen[0],y-screen[1])<=15);
    if (marker) {
      detail.selectHint(marker.candidate);
      return;
    }
    if (!measuring3D && shown==='model') return;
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
    if (shown==='replay' || event.button!==0 || pointers.size>=2 || shown==='depth' && pointers.size) return;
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
    if (!model || shown==='depth' || shown==='replay') return;
    event.preventDefault();
    changeZoom(zoom*Math.exp(-event.deltaY*.0025));
  },{passive:false});
  canvas.onkeydown=event=>{
    if (!model || shown==='replay' || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Enter',' '].includes(event.key)) return;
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

  function selectView(view) {
    pauseReplay();
    shown=view;
    if (shown!=='model') detail.pause();
    renderResult();
  }

  $('scan-drawer-close').onclick=()=>{
    const active=root.querySelector('[data-scan-panel="'+drawer+'"]');
    setDrawer('');
    active?.focus({preventScroll:true});
  };
  root.addEventListener('keydown',event=>{
    if (event.key==='Escape' && drawer) {
      event.preventDefault();
      $('scan-drawer-close').click();
    }
  });
  scanButtons('panel').forEach(button=>button.onclick=()=>{
    const next=button.dataset.scanPanel;
    if (next===drawer) {setDrawer('');return;}
    if (next==='detail' && shown!=='model') selectView('model');
    setDrawer(next);
  });
  $('scan-pick-measure').onclick=()=>{
    measuring3D=true;
    setDrawer('',true);
  };
  scanButtons('view').forEach(button=>button.onclick=()=>{
    if (button.dataset.scanView==='depth' && source==='photo' && !photoView) source='scan';
    selectView(button.dataset.scanView);
    if (shown==='model') setDrawer('',true);
  });
  scanButtons('source').forEach(button=>button.onclick=()=>{
    source=button.dataset.scanSource;
    if (source==='photo') requestPhotoEstimate();
    renderResult();
  });
  scanButtons('mode').forEach(button=>button.onclick=()=>{
    measuring3D=true;
    mode=button.dataset.scanMode;
    if (mode==='scale') source='scan';
    clearDraft();
    hint='';
    renderResult();
  });
  $('scan-reset-view').onclick=()=>{
    angle=-.5;
    pitch=-.34;
    zoom=1;
    draw();
  };
  $('scan-textures').onchange=draw;
  scanButtons('preset').forEach(button=>button.onclick=()=>{
    [angle,pitch]={front:[0,0],iso:[-.5,-.34],top:[0,-Math.PI/2]}[button.dataset.scanPreset];
    draw();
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
    saveScan();
  });
  scanButtons('shift').forEach(input=>input.oninput=()=>{
    const axis=Number(input.dataset.scanShift);
    if (!activeAxes.includes(axis)) return;
    axisOffset[axis]=Number(input.value)*bounds.extent*.55/100;
    renderResult();
  });
  scanButtons('shift').forEach(input=>input.onchange=()=>saveScan());
  scanButtons('grid').forEach(input=>input.onchange=draw);
  scanButtons('reference').forEach(button=>button.onclick=()=>{
    referenceMode=button.dataset.scanReference;
    clearDraft();
    hint='';
    renderResult();
  });
  for (const input of [rate,limit,sensorsEnabled]) input.onchange=()=>{
    const settings=captureSettings();
    if (!settings) return;
    try {storage.setItem(settingsKey,JSON.stringify({rate:settings.rate,limit:settings.limit,sensors:sensorsEnabled.checked}));} catch {}
    renderCapture();
  };
  scanButtons('replay').forEach(button=>button.onclick=()=>{
    replayMode=button.dataset.scanReplay;
    renderResult();
  });
  $('scan-timeline').oninput=event=>{
    pauseReplay();
    replayIndex=Number(event.target.value);
    drawReplay();
  };
  $('scan-play').onclick=toggleReplay;
  $('scan-live-points').onchange=drawLive;
  $('scan-show-path').onchange=draw;
  $('scan-camera').onclick=openCamera;
  $('scan-record').onclick=record;
  $('scan-open').onclick=()=>$('scan-file').click();
  $('scan-file').onchange=event=>{
    const [file]=event.target.files;
    event.target.value='';
    void useVideo(file);
  };
  $('scan-finish').onclick=runScan;
  $('scan-refine-saved').onclick=startRefinement;
  $('scan-refine-stop').onclick=()=>{
    if(refineWorker){
      stopRefinement();
      refinementNotice='Výpočet zastaven. Dokončené průchody jsou uložené.';
    }else{
      refinementNotice='';
      refinePointStart=Infinity;
    }
    renderResult();
  };
  $('scan-recover-saved').onclick=()=>{if(!references.length && !detail.area)recoverGeometry(model);};
  $('scan-reset').onclick=$('scan-new').onclick=clearDraftStorage;
  const showScanTab=()=>document.querySelector('[data-capture="scan"]').click();
  $('scan-resume').onclick=()=>{showScanTab();void restoreDraft();};
  $('scan-discard').onclick=()=>{showScanTab();void clearDraftStorage();};
  $('scan-test-sensors').onclick=testSensors;
  $('scan-scale').onsubmit=applyScale;
  $('scan-known').oninput=renderResult;
  $('scan-undo').onclick=()=>{
    selected.pop();
    target=selected.at(-1);
    hint='';
    renderResult();
  };
  video.onloadeddata=renderCapture;
  const resizeView=new ResizeObserver(draw);
  resizeView.observe(canvas);
  resizeView.observe($('scan-drawer'));
  new ResizeObserver(drawLive).observe(video);
  reset();
  void findDraft();
  return {canExport,entries:note=>scanExportEntries({sequence:sequence.slice(),model,poses,observations,
    references,factor,settings:{...captureSettings(),sensors:sensorsEnabled.checked},
    sensors:sensors.snapshot(firstTime),details:detail.assets,note}),pause:()=>{
    detail.pause();
    pauseReplay();
    stopSensorTest();
    if (!stream && !opening) {renderCapture();return;}
    closeCamera();
    saveScan();
    status('Kamera pozastavena. Můžete pokračovat ve snímání nebo vyhodnotit uložené záběry.');
    renderCapture();
  }};
}
