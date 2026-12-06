import { scanCoverageHints } from './scan-coverage.mjs';
import { INPUT_LONG_EDGE } from './depth-config.mjs';
import { combineDetail, detailAnchors, detailOutline, mergeScanDetail } from './scan-detail.mjs';
import { decodedFrame, frameQuality, grabScanFrame, scanFrameChange, scanTrackingFrame } from './scan-capture.mjs';
import { createScanTracker } from './scan-tracks.mjs';
import { restoreScanImage, storeScanImage } from './scan-store.mjs';

const maxFrames=15;
const batchSize=3;

function prepare(images,cache) {
  const ratio=INPUT_LONG_EDGE/Math.max(images[0].image.width,images[0].image.height);
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(28,Math.round(images[0].image.width*ratio/14)*14);
  canvas.height=Math.max(28,Math.round(images[0].image.height*ratio/14)*14);
  const context=canvas.getContext('2d',{willReadFrequently:true});
  return images.map(({image,textureKey})=>{
    let data=cache.get(image);
    if (!data) {
      context.drawImage(image,0,0,canvas.width,canvas.height);
      data=context.getImageData(0,0,canvas.width,canvas.height).data;
      if (textureKey==null) cache.set(image,data);
    }
    return {width:canvas.width,height:canvas.height,textureKey,data:data.slice()};
  });
}

export function bindScanDetail({base,records,bounds,refresh,persist,apply,onSelection,onPicking}) {
  const $=id=>document.getElementById(id);
  const video=$('scan-detail-video'), input=$('scan-detail-file'), photoFiles=$('scan-detail-photo-files'), guide=$('scan-detail-guide');
  const suggestions=$('scan-detail-suggestions'), coverage=$('scan-detail-coverage');
  let showCoverage=false, hintModel, hintCache=[], computing=false;
  const assets=new Map();
  let selected=null, selecting=false, preview=false, active=null, history=null;
  let stream=null, timer=null, worker=null, timeout=null, request=0, cameraPending=false, busy=false;
  let busyCapture=false, importer=null, readOnly=false;
  let lastQuality=null, lastVideoTime=-1;
  const message=text=>{$('scan-detail-status').textContent=text;};
  const frameKey=()=>crypto.randomUUID();

  function saved(entries=[],replacement) {
    persist(structuredClone({selected,active,history}),entries,replacement);
  }

  function anchorRecords() {
    if (!selected || !base()) return [];
    return detailAnchors(base(),selected,records()).map(pose=>({pose,image:records().find(record=>record.geometryIndex===pose.index).image}));
  }

  function drawGuide(anchors) {
    const first=anchors[0];
    guide.hidden=!first;
    if (guide.hidden) return;
    guide.width=240;
    guide.height=Math.round(240*first.image.height/first.image.width);
    const ctx=guide.getContext('2d');
    ctx.drawImage(first.image,0,0,guide.width,guide.height);
    const box=detailOutline(first.pose,selected);
    if (!box) return;
    ctx.strokeStyle='#ffcb7d';
    ctx.lineWidth=3;
    ctx.strokeRect(box[0]*guide.width,box[1]*guide.height,(box[2]-box[0])*guide.width,(box[3]-box[1])*guide.height);
  }

  function render() {
    const anchors=anchorRecords();
    coverage.textContent=showCoverage && selected?'Jiné místo':'Najít místa k dosnímání';
    coverage.setAttribute('aria-pressed',String(showCoverage && !selected));
    coverage.disabled=Boolean(active || readOnly || computing);
    suggestions.hidden=!showCoverage || Boolean(active || selected);
    $('scan-detail-selection').hidden=!selected || Boolean(active);
    $('scan-detail-start').hidden=!selected || Boolean(active);
    $('scan-detail-actions').hidden=Boolean(active);
    for(const button of $('scan-detail-hints').children)button.disabled=Boolean(active || readOnly);
    $('scan-detail-choose').setAttribute('aria-pressed',String(selecting));
    $('scan-detail-choose').disabled=Boolean(active || readOnly);
    $('scan-detail-size').disabled=!selected || Boolean(active || readOnly);
    $('scan-detail-start').disabled=!selected || Boolean(active || readOnly) || anchors.length<3;
    $('scan-detail-active').hidden=!active;
    $('scan-detail-open').disabled=Boolean(busy || stream || cameraPending || importer) || readOnly;
    $('scan-detail-import').disabled=Boolean(busy || stream || cameraPending || importer) || readOnly;
    $('scan-detail-photos').disabled=$('scan-detail-import').disabled || active?.keys.length>=maxFrames;
    $('scan-detail-capture').disabled=!stream || Boolean(timer || busy || importer) || active?.keys.length>=maxFrames || readOnly;
    $('scan-detail-run').disabled=!active || active.keys.length<3 || busy || busyCapture || Boolean(importer) || readOnly;
    $('scan-detail-cancel').disabled=readOnly;
    $('scan-detail-compare').hidden=!active?.candidate;
    $('scan-detail-before').setAttribute('aria-pressed',String(!preview));
    $('scan-detail-after').setAttribute('aria-pressed',String(preview));
    $('scan-detail-accept').disabled=!active?.candidate || busy || readOnly;
    $('scan-detail-revert').hidden=!history;
    $('scan-detail-revert').disabled=Boolean(active || readOnly);
    $('scan-detail-count').textContent=(active?.keys.length??0)+' / '+maxFrames+' záběrů';
    drawGuide(anchors);
  }

  function stopCamera() {
    request++;
    cameraPending=false;
    const wasOpen=Boolean(timer || stream);
    clearInterval(timer);
    timer=null;
    stream?.getTracks().forEach(track=>track.stop());
    stream=null;
    video.srcObject=null;
    video.hidden=true;
    return wasOpen;
  }

  function stopWork() {
    stopCamera();
    clearTimeout(timeout);
    worker?.terminate();
    worker=null;
    importer?.abort();
    importer=null;
    busy=false;
  }

  function clearUnused(result) {
    const keys=new Set([...(result?.texturePoses??[]),...(history?.texturePoses??[])].map(pose=>pose.textureKey));
    const removed=[];
    for (const key of assets.keys()) if (!keys.has(key)) {
      assets.delete(key);
      removed.push(['detail/'+key,undefined]);
    }
    return removed;
  }

  async function openCamera() {
    if (!active || busy || cameraPending || importer || stream) return;
    const id=++request;
    cameraPending=true;
    render();
    let current;
    try {
      current=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
      if (id!==request) {current.getTracks().forEach(track=>track.stop());return;}
      stream=current;
      video.srcObject=stream;
      video.hidden=false;
      await video.play();
      if (id===request) message('Začněte u stejného místa jako na náhledu. Potom se posuňte podél oblasti.');
    } catch {
      current?.getTracks().forEach(track=>track.stop());
      if (id===request) {
        stopCamera();
        message('Kameru se nepodařilo otevřít. Můžete přidat uložené video nebo fotky.');
      }
    } finally {
      if (id===request) cameraPending=false;
      render();
    }
  }

  async function capture(source) {
    if (!active || busyCapture || busy || active.keys.length>=maxFrames || source.readyState<2) return;
    const job=active, quality=frameQuality(source);
    if (scanFrameChange(lastQuality,quality)!=='accept') return;
    const image=grabScanFrame(source);
    return storeFrame(job,image,quality);
  }

  async function storeFrame(job,image,quality) {
    busyCapture=true;
    try {
      const blob=await storeScanImage(image);
      if (active!==job) return false;
      lastQuality=quality;
      const key=frameKey();
      assets.set(key,image);
      if (job.progress && job.progress.index%batchSize) job.progress=null;
      job.keys=[...job.keys,key];
      job.candidate=null;
      preview=false;
      saved([['detail/'+key,{kind:'detail-image',key,blob}]]);
      if (job.keys.length===1) {
        const first=anchorRecords()[0];
        if (first) {
          const tracker=createScanTracker();
          tracker.add(scanTrackingFrame(first.image,0));
          const matches=tracker.add(scanTrackingFrame(image,1)).tracked;
          message(matches>=12?'Úvodní záběr má společné body s původním snímkem. Pokračujte do strany.':
            'Překryv s náhledem je slabý. Přidejte pohled na stejnou část scény z podobného místa.');
        }
      }
      if (job.keys.length>=maxFrames) {
        stopCamera();
        message('Záběry jsou připravené. Vypočítejte detail.');
      }
      return true;
    } catch {
      if (active===job) message('Záběr se nepodařilo uložit.');
      return false;
    } finally {
      busyCapture=false;
      render();
      refresh();
    }
  }

  function record() {
    if (!active || !stream || timer) return;
    lastVideoTime=-1;
    const take=()=>{
      if (video.currentTime===lastVideoTime) return;
      lastVideoTime=video.currentTime;
      void capture(video);
    };
    timer=setInterval(take,440);
    take();
    render();
  }

  async function importVideo(file) {
    if (!file || !active || busy || stream || importer) return;
    const operation=importer=new AbortController();
    const clip=document.createElement('video'), url=URL.createObjectURL(file);
    clip.preload='auto';
    clip.muted=true;
    message('Vybírám z videa záběry se změnou pohledu…');
    render();
    try {
      const ready=decodedFrame(clip,'loadeddata',operation.signal);
      clip.src=url;
      await ready;
      if (!Number.isFinite(clip.duration) || clip.duration<.3) throw new Error('Délka videa');
      lastQuality=null;
      const interval=Math.max(.38,clip.duration/25);
      for (let time=0;time<clip.duration-.025 && active?.keys.length<maxFrames && !operation.signal.aborted;time+=interval) {
        if (Math.abs(clip.currentTime-time)>.009) {
          const seeked=decodedFrame(clip,'seeked',operation.signal);
          clip.currentTime=time;
          await seeked;
        }
        await capture(clip);
      }
      if (!operation.signal.aborted) message('Výběr záběrů je dokončený. Můžete vypočítat detail.');
    } catch {
      if (!operation.signal.aborted) message('Video se nepodařilo načíst.');
    } finally {
      clip.removeAttribute('src');clip.load();URL.revokeObjectURL(url);
      if (importer===operation) importer=null;
      render();
    }
  }

  async function importPhotos(files) {
    if (!files.length || !active || busy || stream || importer || readOnly) return;
    const job=active,operation=importer=new AbortController();
    let accepted=0,skipped=0;
    message('Kontroluji ostrost a překryv vybraných fotografií…');
    render();
    try {
      for(const file of files){
        if(operation.signal.aborted || active!==job || job.keys.length>=maxFrames)break;
        try {
          const bitmap=await createImageBitmap(file);
          let image;
          try {
            if(operation.signal.aborted || active!==job)break;
            const ratio=Math.min(1,720/Math.max(bitmap.width,bitmap.height));
            image=document.createElement('canvas');
            image.width=Math.round(bitmap.width*ratio);
            image.height=Math.round(bitmap.height*ratio);
            image.getContext('2d').drawImage(bitmap,0,0,image.width,image.height);
          }finally{bitmap.close();}
          const aspect=assets.get(job.keys[0])??anchorRecords()[0]?.image;
          if(aspect && Math.abs(image.width/image.height-aspect.width/aspect.height)>.04){skipped++;continue;}
          const quality=frameQuality(image);
          if(scanFrameChange(lastQuality,quality)!=='accept'){skipped++;continue;}
          if(await storeFrame(job,image,quality))accepted++;
        }catch{skipped++;}
      }
      if(!operation.signal.aborted && active===job){
        const note='Přidáno '+accepted+' fotografií'+(skipped?' · vynecháno '+skipped+' (pohled, ostrost nebo formát)':'')+'.';
        message(note+(job.keys.length>=3?' Vypočítejte detail.':' Přidejte další pohledy na stejnou část scény.'));
      }
    }finally{
      if(importer===operation)importer=null;
      render();refresh();
    }
  }

  function selectHint(candidate) {
    if(active || readOnly || !showCoverage)return;
    selected={center:candidate.center.slice(),half:candidate.half};
    selecting=false;
    $('scan-detail-size').value=selected.half/bounds().extent*100;
    message('Pořiďte alespoň tři překrývající se záběry s posunem telefonu do strany.');
    saved();render();onSelection();
  }

  coverage.onclick=()=>{
    if(active || readOnly || computing)return;
    if (showCoverage && selected) {
      selected=null;
      saved();render();refresh();
      return;
    }
    showCoverage=!showCoverage;
    if(!showCoverage){render();refresh();return;}
    const current=base();
    if(!current)return;
    const update=()=>{
      if(!showCoverage || base()!==current){computing=false;render();return;}
      if(hintModel!==current){
        const frames=records();
        const candidates=scanCoverageHints(current,frames,bounds().extent);
        hintCache=candidates.filter(region=>detailAnchors(current,region,frames).length===3).slice(0,4)
          .map((region,id)=>({...region,number:id+1}));
        hintModel=current;
      }
      $('scan-detail-coverage-summary').textContent=hintCache.length?
        'Vyberte označené místo v modelu nebo v seznamu. Mezera i slabé pokrytí jsou návrhy ke kontrole.':
        'V těchto pohledech se nenašlo vhodné místo pro návrh. Oblast můžete stále označit ručně.';
      $('scan-detail-hints').replaceChildren(...hintCache.map(candidate=>{
        const button=document.createElement('button');
        button.type='button';
        button.dataset.coverageKind=candidate.kind;
        button.textContent=candidate.number+' · '+(candidate.kind==='gap'?'Možná mezera':'Slabá opora');
        button.onclick=()=>selectHint(candidate);
        return button;
      }));
      computing=false;render();refresh();
    };
    computing=true;
    $('scan-detail-coverage-summary').textContent='Hledám místa ke kontrole…';
    $('scan-detail-hints').replaceChildren();
    render();
    setTimeout(update,0);
  };

  function calculate() {
    const anchors=anchorRecords(), job=active;
    if (!job || busy || busyCapture || importer || job.keys.length<3 || anchors.length<3) return;
    stopCamera();
    preview=false;
    job.candidate=null;
    busy=true;
    render();
    refresh();
    saved();
    let {index=0,result=null,done=0}=job.progress??{};
    const cache=new WeakMap();
    const fail=text=>{
      stopWork();
      message(text);
      render();
      refresh();
    };
    const next=()=>{
      if (index>=job.keys.length) {
        job.candidate=mergeScanDetail(base(),result,selected);
        if (!job.candidate) {
          fail('Detail zatím nelze spolehlivě spojit. Záběry jsou uložené. Přidejte překrývající se pohled od okraje oblasti.');
          return;
        }
        fail('Zarovnané skupiny '+done+'. Porovnejte model před dosnímáním a po něm.');
        preview=true;
        saved();
        render();
        refresh();
        return;
      }
      try {
        const images=job.keys.slice(index,index+batchSize).map(textureKey=>({image:assets.get(textureKey),textureKey}));
        index+=images.length;
        const batch=prepare([...anchors,...images],cache);
        worker.postMessage({type:'detail-scan',frames:batch,anchors:anchors.map(item=>item.pose),region:selected},batch.map(frame=>frame.data.buffer));
        clearTimeout(timeout);
        timeout=setTimeout(()=>fail('Výpočet detailu vypršel. Uložené záběry můžete zkusit znovu.'),150000);
      } catch {
        fail('Záběry se nepodařilo připravit k výpočtu.');
      }
    };
    try {
      const instance=worker=new Worker(new URL('./depth-worker.mjs',import.meta.url),{type:'module'});
      instance.onerror=()=>{if (worker===instance) fail('Výpočet detailu se nepodařilo spustit.');};
      instance.onmessage=({data})=>{
        if (worker!==instance) return;
        if (data.type==='progress') message(data.message+' Skupina '+Math.ceil(index/batchSize)+' · zarovnáno '+done+'.');
        if (data.type==='detail-result') {
          if (data.detail.aligned && data.detail.triangles.length) {result=combineDetail(result,data.detail,selected);done++;}
          job.progress={index,result,done};
          saved();
          next();
        }
        if (data.type==='error') fail('Výpočet detailu se přerušil. Uložené záběry můžete zkusit znovu.');
      };
      next();
    } catch {fail('Výpočet detailu se nepodařilo spustit.');}
  }

  $('scan-detail-choose').onclick=()=>{
    selecting=!selecting;
    message(selecting?'Klepněte na část modelu, kterou chcete dosnímat.':'');
    render();
    if (selecting) onPicking();
    else refresh();
  };
  $('scan-detail-size').oninput=event=>{
    if (!selected || active) return;
    selected={...selected,half:bounds().extent*Number(event.target.value)/100};
    render();
    refresh();
  };
  $('scan-detail-size').onchange=()=>saved();
  $('scan-detail-start').onclick=()=>{
    if (!selected || active || anchorRecords().length<3) return;
    active={keys:[],candidate:null};
    lastQuality=null;
    message('Použijte kameru nebo přidejte video či fotky. Začněte u zvýrazněné části snímku a posuňte se do strany.');
    saved();render();refresh();
  };
  $('scan-detail-open').onclick=()=>void openCamera();
  $('scan-detail-capture').onclick=record;
  $('scan-detail-import').onclick=()=>input.click();
  $('scan-detail-photos').onclick=()=>photoFiles.click();
  photoFiles.onchange=event=>{
    const files=[...event.target.files];
    photoFiles.value='';
    void importPhotos(files);
  };
  input.onchange=event=>{
    const file=event.target.files?.[0];
    input.value='';
    void importVideo(file);
  };
  $('scan-detail-run').onclick=calculate;
  $('scan-detail-cancel').onclick=()=>{
    stopWork();active=null;preview=false;lastQuality=null;
    saved(clearUnused(base()));
    message('Doplňující průlet byl ukončen.');
    render();refresh();
  };
  $('scan-detail-before').onclick=()=>{preview=false;render();refresh();};
  $('scan-detail-after').onclick=()=>{preview=true;render();refresh();};
  $('scan-detail-accept').onclick=()=>{
    const replacement=active?.candidate;
    if (!replacement || busy) return;
    history=base();
    active=null;preview=false;
    apply(replacement);
    showCoverage=false;hintModel=null;hintCache=[];
    saved(clearUnused(replacement),replacement);
    message('Detail byl přijat do modelu.');
    render();refresh();
  };
  $('scan-detail-revert').onclick=()=>{
    if (!history || active) return;
    const replacement=history;
    history=null;
    apply(replacement);
    showCoverage=false;hintModel=null;hintCache=[];
    saved(clearUnused(replacement),replacement);
    message('Předchozí verze modelu byla obnovena.');
    render();refresh();
  };
  return {
    render,assets,pause:()=>{if (stopCamera()) render();},
    get hints(){return showCoverage && !active && hintModel===base()?hintCache:[];},
    selectHint,
    get area(){return selected;},get candidate(){return preview?active?.candidate:null;},
    get comparing(){return Boolean(active?.candidate);},
    get selecting(){return selecting;},get working(){return busy;},
    get capturing(){return Boolean(active && (stream || importer || timer));},
    setReadOnly(value){readOnly=value;},
    select(point){
      if (!selecting || active) return;
      selected={center:point.slice(),half:bounds().extent*Number($('scan-detail-size').value)/100};
      selecting=false;
      message(anchorRecords().length===3?'Oblast je vybraná. Rámeček upravíte posuvníkem.':
        'Oblast se nepodařilo najít ve třech dostatečně různých ověřených záběrech.');
      saved();render();onSelection();
    },
    reset(){
      stopWork();assets.clear();selected=active=history=null;preview=selecting=false;
      showCoverage=computing=false;hintModel=null;hintCache=[];
      lastQuality=null;message('');render();
    },
    async restore(state,images){
      if (!state) return;
      const loaded=await Promise.allSettled(images.map(async ({key,blob})=>[key,await restoreScanImage(blob)]));
      for (const item of loaded) if (item.status==='fulfilled') assets.set(...item.value);
      ({selected,active,history}=state);
      if (active && active.keys.some(key=>!assets.has(key))) {
        active={keys:active.keys.filter(key=>assets.has(key)),candidate:null};
      }
      if (selected && bounds()) $('scan-detail-size').value=selected.half/bounds().extent*100;
      preview=Boolean(active?.candidate);
      if (active) message('Doplňující průlet je obnovený. Uložené záběry můžete zpracovat nebo doplnit.');
      return Boolean(active);
    }
  };
}
