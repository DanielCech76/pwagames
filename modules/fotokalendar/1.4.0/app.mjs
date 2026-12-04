import {assign, canvasFor, cropAspect, defaultMotifs, geometry, inspectPhoto, inspectTones, jpegCrop, loadImage, motifScore, neutralCurve, normalizeMotif, qualityScore, relevantFaces, suggestCrop, toneTable, validCropAspect} from './engine.mjs';

const names=['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
const locale=new Intl.NumberFormat('cs-CZ');
const percent=new Intl.NumberFormat('cs-CZ',{style:'percent',maximumFractionDigits:1});
const nextPaint=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const angleDelta=angle=>((angle+180)%360+360)%360-180;
const degrees=angle=>angle*180/Math.PI;
const defaultTone=()=>({brightness:0,contrast:0,curve:[...neutralCurve]});
const toneFields=['brightness','contrast','curve'];
const editableFields=['ratio','customWidth','customHeight','x','y','angle','magnification',...toneFields];
const readFields=(source,keys)=>Object.fromEntries(keys.map(key=>[key,key==='curve'?[...source[key]]:source[key]]));
const signature=snapshot=>JSON.stringify(snapshot);
const geometryFields=editableFields.filter(key=>!toneFields.includes(key));
const assignmentFields=['photo','reviewed','originalCrop',...editableFields];
const separateTags=value=>String(value).split(',').map(tag=>tag.trim().slice(0,55)).filter(Boolean);


function pinchPose([a,b]) {
  return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,
    distance:Math.hypot(b.x-a.x,b.y-a.y),angle:degrees(Math.atan2(b.y-a.y,b.x-a.x))};
}

async function fingerprint(file) {
  const bytes=await file.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  throw new Error('Pro bezpečný import otevřete aplikaci přes HTTPS nebo localhost.');
}

function formatFor(photo, preferred) {
  if(preferred.ratio==='custom' || selectCrop(photo,preferred).fits)return preferred.ratio;
  for(const ratio of ['portrait45','square','portrait']){
    if(selectCrop(photo,{ratio}).fits)return ratio;
  }
  return preferred.ratio;
}

function selectCrop(photo, format) {
  const [width,height]=cropAspect(format);
  return suggestCrop(photo,width/height);
}

const app=Vue.createApp({
  data(){
    return {
      tab:'import',index:0,preferGaze:false,guide:false,gallery:false,query:'',manualPhoto:null,conflict:null,
      dragOver:false,dragging:null,monthDrag:null,monthHover:null,monthMove:false,swapRequest:null,motifInput:'',uploads:[],importKeys:new Set(),exportSummary:false,
      message:'',timer:null,busy:false,progress:0,progressLabel:'',exporting:false,exportProgress:'',failure:'',
      print:{w:20,portrait45:20,square:21,custom:20,ppi:300},
      editorDraft:null,editorComparison:false,customInput:{width:3,height:4},
      editorPointers:new Map(),editorMode:'pan',levelPoints:null,levelGuide:true,
      curveDrag:null,editorTool:null,clipping:false,curvePoint:1,compareMode:false,compareSide:'after',comparePosition:50,tapCandidate:null,
      editorTools:[{id:'crop',name:'Ořez',icon:'crop'},{id:'level',name:'Horizont',icon:'level'},{id:'tone',name:'Světlo',icon:'sun'},{id:'curve',name:'Křivka',icon:'curve'}],
      editorImage:null,editorHistory:null,historyTimer:null,toneCopy:false,toneTargets:[],tonePickerTargets:[],
      tabs:[{id:'import',label:'Fotografie'},{id:'calendar',label:'Výběr pro kalendář'},{id:'print',label:'Kontrola tisku'}],
      formats:[{id:'portrait',label:'2:3 na výšku'},{id:'portrait45',label:'4:5 na výšku'},{id:'square',label:'1:1 čtverec'},{id:'custom',label:'Vlastní'}],
      months:names.map((name,i)=>({name,motifs:[...defaultMotifs[i]],photo:null,originalCrop:null,locked:false,reviewed:false,ratio:'portrait',customWidth:3,customHeight:4,x:50,y:50,angle:0,magnification:1,...defaultTone()})),
    };
  },
  computed:{
    current(){return this.months[this.index]},
    chosen(){return this.getPhoto(this.current.photo)},
    filled(){return this.months.filter(m=>m.photo).length},
    locked(){return this.months.filter(m=>m.locked).length},
    reviewCount(){return this.months.filter(m=>this.needsReview(m)).length},
    printWarnings(){return this.months.filter(m=>this.printInfo(m)?.level==='warn').length},
    candidates(){
      const variants=this.rankPhotos(this.index);
      return this.chosen?[this.chosen,...variants.filter(p=>p.id!==this.chosen.id)].slice(0,3):variants.slice(0,3);
    },
    filtered(){
      const query=this.query.trim().toLocaleLowerCase('cs');
      return this.uploads.filter(photo=>photo.name.toLocaleLowerCase('cs').includes(query));
    },
    quality(){
      const photo=this.chosen;
      if(!photo?.analysis)return [{title:'Analýza fotky',result:'Čeká na automatický výběr'}];
      const {faces,stats,faceError,labels}=photo.analysis;
      const light=stats.light<70?'Tmavší záběr':stats.light>190?'Hodně světlý záběr':'Střední jas';
      const contrast=stats.contrast<27?'nízký kontrast':stats.contrast>72?'vysoký kontrast':'střední kontrast';
      let eyes=faceError?'Model tváří nedostupný':faces.length===0?'Žádná zřetelná tvář':faces.length+' nalezené tváře';
      if(relevantFaces(photo).length===2 && relevantFaces(photo).every(f=>f.states.every(s=>s==='otevřené')))eyes='Dvě vybrané tváře · oči otevřené';
      const detected=stats.angle===null?'Nejistý · bez návrhu':stats.angle===0?'Vodorovná linie':'Navržené narovnání '+(-stats.angle)+'°';
      return [{title:'Oči a tváře',result:eyes},{title:'Shoda s motivy',result:photo.tags.length?photo.tags.join(', '):labels.length?'Podle rozpoznaného obsahu a barev':'Podle barev'},{title:'Světlo a kontrast',result:light+' · '+contrast},{title:'Horizont',result:detected},{title:'Ostrost',result:stats.sharpness<12?'Méně detailů v náhledu':'Detaily patrné v náhledu'}];
    },
    cropWarning(){return this.chosen && this.faceCropWarning(this.current,this.chosen)},
    relevantFaceCount(){return this.chosen?relevantFaces(this.chosen).length:0},
    customValid(){return validCropAspect(this.customInput.width,this.customInput.height)},
    editorSuggestion(){
      if(!this.editorDraft)return null;
      const crop=selectCrop(this.chosen,this.editorDraft);
      const measured=this.measuredAngle;
      const suggestion={...this.editorDraft,x:crop.x,y:crop.y,angle:0,magnification:1};
      if(measured && !this.faceCropWarning({...suggestion,angle:measured},this.chosen))suggestion.angle=measured;
      return suggestion;
    },
    beforeCrop(){return this.editorDraft ? this.editorDraft.originalCrop || readFields(this.current,geometryFields) : null},
    compareGeometry(){
      return !!this.beforeCrop && geometryFields.some(key=>this.beforeCrop[key]!==this.editorDraft[key]);
    },
    editorCrop(){
      if(this.compareMode)return this.compareGeometry && this.compareSide==='before'?this.beforeCrop:this.editorDraft;
      return this.editorComparison?this.editorSuggestion:this.editorDraft;
    },
    compareSplit(){return this.compareMode && !this.compareGeometry},
    compareUnchanged(){return this.compareSplit && !this.filterValues(this.editorDraft)},
    editorWarning(){return this.editorCrop && this.faceCropWarning(this.editorCrop,this.chosen)},
    measuredAngle(){
      const angle=this.chosen?.analysis?.stats.angle;
      return Number.isFinite(angle)?-angle:null;
    },
    compactTone(){return this.filterValues(this.current)},
    editorTone(){return this.compareMode && this.compareGeometry && this.compareSide==='before'?null:this.filterValues(this.editorCrop)},
    curveCoordinates(){
      return [0,...this.editorDraft.curve,100].map((y,i)=>[i*25,100-y]);
    },
    curveLine(){return this.curveCoordinates.map(p=>p.join(',')).join(' ')},
    editorSnapshot(){return this.editorDraft?readFields(this.editorDraft,editableFields):null},
    pendingEdit(){return !!this.editorHistory && signature(this.editorSnapshot)!==signature(this.editorHistory.now)},
    canUndo(){return this.pendingEdit || !!this.editorHistory?.past.length},
    canRedo(){return !this.pendingEdit && !!this.editorHistory?.future.length},
    toneDiagnostics(){
      if(this.compareMode || !this.editorCrop || !this.editorImage || (this.editorTool!=='tone' && this.editorTool!=='curve' && !this.clipping))return null;
      const settings=this.settings(this.editorCrop);
      return inspectTones(this.editorImage,this.chosen,settings,this.clipping);
    },
    histogramPath(){
      const bins=this.toneDiagnostics?.bins;
      if(!bins)return '';
      const max=Math.max(1,...bins);
      return 'M0 42 '+bins.map((n,i)=>'L'+(i*2)+' '+(41-n*39/max).toFixed(1)).join(' ')+' L126 42Z';
    },
    toneCopyMonths(){return this.months.map((month,i)=>({month,i})).filter(({month,i})=>i!==this.index && month.photo)},
  },
  watch:{
    editorSnapshot(){this.queueHistory()},

  },
  methods:{
    addMotif(){
      const known=new Set(this.current.motifs.map(normalizeMotif));
      for(const tag of separateTags(this.motifInput)){
        const key=normalizeMotif(tag);
        if(known.has(key) || this.current.motifs.length>=12)continue;
        this.current.motifs.push(tag);
        known.add(key);
      }
      this.motifInput='';
    },
    setPhotoTags(photo,value){
      photo.tags=[...new Map(separateTags(value).map(tag=>[normalizeMotif(tag),tag])).values()].slice(0,12);
    },
    validMove(from,to){
      if(!Number.isInteger(from) || from===to || this.busy)return false;
      const a=this.months[from],b=this.months[to];
      return !!a?.photo && !!b && !a.locked && !b.locked;
    },
    dragMonth(event,i){
      if(this.busy || !this.months[i].photo || this.months[i].locked){
        event.preventDefault();
        return;
      }
      this.monthDrag=i;
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain',this.months[i].name);
    },
    overMonth(event,i){
      if(!this.validMove(this.monthDrag,i))return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      this.monthHover=i;
    },
    leaveMonth(event,i){
      if(this.monthHover===i && !event.currentTarget.contains(event.relatedTarget))this.monthHover=null;
    },
    dropMonth(event,i){
      if(this.monthDrag===null)return;
      event.preventDefault();
      const from=this.monthDrag;
      this.endMonthDrag();
      this.requestMove(from,i);
    },
    endMonthDrag(){this.monthDrag=null;this.monthHover=null},
    requestMove(from,to){
      if(!this.validMove(from,to))return;
      this.monthMove=false;
      if(this.months[to].photo){
        this.swapRequest={from,to};
        return;
      }
      this.moveAssignment(from,to);
    },
    moveAssignment(from,to){
      if(!this.validMove(from,to))return;
      const a=this.months[from],b=this.months[to];
      const first=readFields(a,assignmentFields);
      if(b.photo)Object.assign(a,readFields(b,assignmentFields));
      else this.putPhoto(a,null);
      Object.assign(b,first);
      this.swapRequest=null;
      this.selectMonth(to);
      this.notify('Kalendář byl upraven.');
    },
    backToCollection(){window.ArcadeHost.back()},
    changeTab(tab){this.tab=tab;this.gallery=false;this.exportSummary=false},
    selectMonth(i){this.index=i;this.query='';this.motifInput=''},
    getPhoto(id){return id?this.uploads.find(p=>p.id===id):null},
    useMonth(photo){return this.months.find(m=>m!==this.current && m.photo===photo.id)},
    needsReview(month){
      const p=this.getPhoto(month.photo);
      if(!p || month.reviewed)return false;
      const faces=relevantFaces(p);
      return faces.length!==2 || (p.analysis.faces.length>2 && !p.faceIds)
        || faces.some(face=>face.states.some(s=>s!=='otevřené')) || !!this.faceCropWarning(month,p);
    },
    faceCropWarning(month,photo){
      const f=relevantFaces(photo);
      if(f.length<2)return '';
      const g=geometry(photo,this.settings(month));
      const angle=month.angle*Math.PI/180, cos=Math.cos(angle), sin=Math.sin(angle);
      for(const face of f)for(const fx of [face.left,face.right])for(const fy of [face.top,face.bottom]){
        const x=fx*photo.width-g.left-g.cropWidth/2;
        const y=fy*photo.height-g.top-g.cropHeight/2;
        const dx=(x*cos-y*sin)*g.zoom/g.cropWidth;
        const dy=(x*sin+y*cos)*g.zoom/g.cropHeight;
        if(Math.abs(dx)>.475 || Math.abs(dy)>.475)return 'Zkontrolujte okraj ořezu u tváře';
      }
      return '';
    },
    faceChosen(face){return relevantFaces(this.chosen).some(f=>f.id===face.id)},
    toggleFace(face){
      const photo=this.chosen;
      const ids=relevantFaces(photo).map(f=>f.id);
      if(ids.includes(face.id))photo.faceIds=ids.filter(id=>id!==face.id);
      else photo.faceIds=[...ids.slice(-1),face.id];
      this.current.reviewed=false;
    },
    faceStyle(photo,face){
      const boxWidth=145,boxHeight=122;
      const x=(face.left+face.right)/2,y=(face.top+face.bottom)/2;
      const scale=Math.min(boxWidth/((face.right-face.left)*photo.width*1.35),boxHeight/((face.bottom-face.top)*photo.height*1.35));
      return {position:'absolute',maxWidth:'none',width:(photo.width*scale)+'px',height:(photo.height*scale)+'px',left:(boxWidth/2-x*photo.width*scale)+'px',top:(boxHeight/2-y*photo.height*scale)+'px'};
    },
    notify(message){
      this.message=message;
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>{this.message=''},4700);
    },
    putPhoto(month,photo){
      month.photo=photo?.id || null;
      month.angle=0;
      month.magnification=1;
      Object.assign(month,defaultTone());
      month.reviewed=false;
      if(photo)month.ratio=formatFor(photo,month);
      const crop=photo?selectCrop(photo,month):{x:50,y:50};
      month.x=crop.x;
      month.y=crop.y;
      month.originalCrop=photo?readFields(month,geometryFields):null;
    },
    resetCrop(crop){
      const suggested=selectCrop(this.chosen,crop);
      Object.assign(crop,{x:suggested.x,y:suggested.y,angle:0,magnification:1,reviewed:false});
    },
    openEditor(format=this.current.ratio){
      this.editorDraft={...this.current,curve:[...this.current.curve]};
      this.compareMode=false;
      this.curvePoint=1;
      this.editorTool=null;
      this.clipping=false;
      this.toneCopy=false;
      this.toneTargets=[];
      this.tonePickerTargets=[];
      this.editorImage=null;
      this.levelGuide=true;
      this.guide=false;
      this.editorMode='pan';
      this.levelPoints=null;
      this.customInput={width:this.current.customWidth,height:this.current.customHeight};
      this.editorComparison=false;
      this.setEditorRatio(format);
      this.editorHistory={past:[],now:this.editorSnapshot,future:[]};
      const draft=this.editorDraft;
      loadImage(this.chosen.src).then(image=>{
        if(this.editorDraft===draft)this.editorImage=image;
      }).catch(()=>{});
      this.$nextTick(()=>this.$refs.cropDialog?.showModal());
    },
    setEditorRatio(value){
      if(this.editorDraft.ratio===value)return;
      this.editorDraft.ratio=value;
      this.resetCrop(this.editorDraft);
    },
    applyCustom(){
      if(!this.customValid)return;
      const {width,height}=this.customInput;
      if(width===this.editorDraft.customWidth && height===this.editorDraft.customHeight)return;
      Object.assign(this.editorDraft,{customWidth:width,customHeight:height});
      this.resetCrop(this.editorDraft);
    },
    applyEditorSuggestion(){
      Object.assign(this.editorDraft,this.editorSuggestion);
      this.editorComparison=false;
    },
    saveEditor(){
      if(this.editorDraft.ratio==='custom'){
        if(!this.customValid)return;
        this.applyCustom();
      }
      if(editableFields.some(key=>key==='curve'
        ? this.current.curve.some((value,i)=>value!==this.editorDraft.curve[i])
        : this.current[key]!==this.editorDraft[key])){
        for(const key of editableFields)this.current[key]=this.editorDraft[key];
        this.current.reviewed=false;
      }
      const tones=readFields(this.editorDraft,toneFields);
      let copied=0;
      for(const index of this.toneTargets){
        const target=this.months[index];
        if(!target?.photo || index===this.index)continue;
        Object.assign(target,tones,{curve:[...tones.curve],reviewed:false});
        copied++;
      }
      this.$refs.cropDialog.close();
      if(copied)this.notify('Tónové úpravy použity na '+copied+' dalších měsících.');
    },
    closeEditor(){
      clearTimeout(this.historyTimer);
      this.editorHistory=null;
      this.editorImage=null;
      this.toneCopy=false;
      this.editorDraft=null;
      this.compareMode=false;
      this.tapCandidate=null;
      this.editorComparison=false;
      this.dragging=null;
      this.editorPointers.clear();
      this.levelPoints=null;
      this.curveDrag=null;
    },
    queueHistory(){
      clearTimeout(this.historyTimer);
      if(!this.pendingEdit || this.editorPointers.size || this.curveDrag)return;
      this.historyTimer=setTimeout(()=>this.commitEditorHistory(),220);
    },
    commitEditorHistory(){
      clearTimeout(this.historyTimer);
      if(!this.pendingEdit)return;
      const h=this.editorHistory;
      h.past.push(h.now);
      if(h.past.length>80)h.past.shift();
      h.now=this.editorSnapshot;
      h.future=[];
    },
    restoreEditor(snapshot){
      Object.assign(this.editorDraft,readFields(snapshot,editableFields));
      this.customInput={width:snapshot.customWidth,height:snapshot.customHeight};
      this.editorComparison=false;
      this.levelPoints=null;
    },
    undoEditor(){
      this.commitEditorHistory();
      const h=this.editorHistory;
      if(!h?.past.length)return;
      h.future.push(h.now);
      h.now=h.past.pop();
      this.restoreEditor(h.now);
    },
    redoEditor(){
      if(!this.canRedo)return;
      const h=this.editorHistory;
      h.past.push(h.now);
      h.now=h.future.pop();
      this.restoreEditor(h.now);
    },
    setEditorTool(tool){
      this.compareMode=false;
      this.editorTool=this.editorTool===tool?null:tool;
      this.levelPoints=null;
      this.editorMode='pan';
      this.editorComparison=false;
    },
    toggleCompare(){
      if(this.compareMode){this.compareMode=false;return}
      this.setEditorTool(null);
      this.compareSide='after';
      this.comparePosition=50;
      this.compareMode=true;
    },
    percentage(value){return percent.format(value)},
    cancelEditor(event){
      if(this.toneCopy){event.preventDefault();this.toneCopy=false;return}
      if(this.compareMode){event.preventDefault();this.compareMode=false;return}
      if(this.editorTool){event.preventDefault();this.setEditorTool(null)}
    },
    beginToneCopy(){
      this.tonePickerTargets=[...this.toneTargets];
      this.toneCopy=true;
      this.$nextTick(()=>this.$refs.copyCancel?.focus());
    },
    finishToneCopy(){
      this.toneTargets=[...this.tonePickerTargets];
      this.toneCopy=false;
      this.$nextTick(()=>this.$refs.editorStage?.focus({preventScroll:true}));
    },
    cropBoxStyle(crop){return {'--ratio':this.ratio(crop)}},
    cropTransform(crop){
      const {zoom}=geometry(this.chosen,this.settings(crop));
      return {transform:'rotate('+crop.angle+'deg) scale('+zoom+')'};
    },
    imageCropStyle(crop){
      const {left,top,cropWidth,cropHeight}=geometry(this.chosen,this.settings(crop));
      return {width:100*this.chosen.width/cropWidth+'%',height:100*this.chosen.height/cropHeight+'%',
        left:-100*left/cropWidth+'%',top:-100*top/cropHeight+'%'};
    },
    openPhoto(photo){this.manualPhoto=photo},
    placeManual(index){
      const photo=this.manualPhoto;
      this.manualPhoto=null;
      this.selectMonth(index);
      this.changeTab('calendar');
      this.choosePhoto(photo);
    },
    choosePhoto(photo){
      if(this.current.locked){this.notify('Nejdřív odemkněte výběr.');return}
      if(photo.id===this.current.photo){this.gallery=false;return}
      const from=this.useMonth(photo);
      if(from){this.conflict={photo,from};return}
      this.putPhoto(this.current,photo);
      this.gallery=false;
      this.notify('Fotka přiřazena pro '+this.current.name.toLowerCase()+'.');
    },
    movePhoto(){
      const from=this.months.indexOf(this.conflict.from);
      if(!this.validMove(from,this.index))return;
      this.moveAssignment(from,this.index);
      this.gallery=false;
      this.conflict=null;
    },
    startDrag(event){
      if(event.button!==0)return;
      this.dragging={x:event.clientX,y:event.clientY};
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    moveCrop(event){
      if(!this.dragging)return;
      this.panBy(this.current,event.currentTarget.getBoundingClientRect(),
        event.clientX-this.dragging.x,event.clientY-this.dragging.y);
      this.dragging={x:event.clientX,y:event.clientY};
    },
    panBy(crop,rect,dx,dy){
      const {cropWidth,cropHeight,zoom,spanX,spanY}=geometry(this.chosen,this.settings(crop));
      const angle=crop.angle*Math.PI/180;
      const x=dx*Math.cos(angle)+dy*Math.sin(angle);
      const y=-dx*Math.sin(angle)+dy*Math.cos(angle);
      if(spanX>0)crop.x=clamp(crop.x-x*cropWidth*100/(rect.width*zoom*spanX),0,100);
      if(spanY>0)crop.y=clamp(crop.y-y*cropHeight*100/(rect.height*zoom*spanY),0,100);
      crop.reviewed=false;
    },
    zoomEditor(factor){
      this.editorDraft.magnification=clamp(this.editorDraft.magnification*factor,1,3);
    },
    rotateEditor(delta){
      const angle=angleDelta(this.editorDraft.angle+delta);
      this.editorDraft.angle=Math.round(angle*10)/10;
    },
    selectEditorMode(mode){
      this.levelPoints=null;
      this.editorMode=mode;
      this.$refs.editorStage?.focus({preventScroll:true});
    },
    stagePoint(event){
      const {left,top}=this.$refs.editorStage.getBoundingClientRect();
      return {x:event.clientX-left,y:event.clientY-top};
    },
    markHorizon(event){
      const point=this.stagePoint(event);
      if(!this.levelPoints){this.levelPoints={start:point,end:point};return}
      const {start}=this.levelPoints;
      if(Math.hypot(point.x-start.x,point.y-start.y)<12)return;
      const angle=degrees(Math.atan2(point.y-start.y,point.x-start.x));
      this.rotateEditor(-(((angle+90)%180+180)%180-90));
      this.selectEditorMode('pan');
    },
    editorPointerDown(event){
      if(this.compareMode || event.button!==0 || this.editorPointers.size>=2)return;
      if(this.editorMode==='level'){this.markHorizon(event);return}
      this.tapCandidate=this.editorTool && !this.editorPointers.size
        ? {id:event.pointerId,x:event.clientX,y:event.clientY} : null;
      this.editorPointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    editorPointerMove(event){
      if(this.editorMode==='level' && this.levelPoints){
        this.levelPoints.end=this.stagePoint(event);
        return;
      }
      const previous=this.editorPointers.get(event.pointerId);
      if(!previous || this.compareMode)return;
      const tap=this.tapCandidate;
      if(tap?.id===event.pointerId){
        if(Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<8)return;
        this.tapCandidate=null;
      }
      if(this.editorComparison)return;
      const point={x:event.clientX,y:event.clientY};
      const draft=this.editorDraft;
      const rect=this.$refs.editorFrame.getBoundingClientRect();
      if(this.editorPointers.size===2){
        const before=pinchPose([...this.editorPointers.values()]);
        this.editorPointers.set(event.pointerId,point);
        const after=pinchPose([...this.editorPointers.values()]);
        if(Math.min(before.distance,after.distance)>5){
          this.zoomEditor(after.distance/before.distance);
          this.rotateEditor(angleDelta(after.angle-before.angle));
        }
        this.panBy(draft,rect,after.x-before.x,after.y-before.y);
        return;
      }
      this.editorPointers.set(event.pointerId,point);
      const dx=point.x-previous.x,dy=point.y-previous.y;
      if(this.editorMode==='rotate' || event.shiftKey)this.rotateEditor(dx*.35);
      else this.panBy(draft,rect,dx,dy);
    },
    editorPointerUp(event){
      const tap=this.tapCandidate;
      if(tap?.id===event.pointerId){
        this.tapCandidate=null;
        if(event.type==='pointerup' && Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<8)this.setEditorTool(null);
      }
      this.editorPointers.delete(event.pointerId);
      this.queueHistory();
    },
    editorWheel(event){
      if(this.compareMode || this.editorComparison)return;
      const delta=clamp((event.deltaY||event.deltaX)*(event.deltaMode===1?16:event.deltaMode===2?120:1),-180,180);
      if(event.shiftKey)this.rotateEditor(-delta*.045);
      else this.zoomEditor(Math.exp(-delta*.0018));
    },
    editorKey(event){
      if((event.ctrlKey || event.metaKey) && !event.altKey && ['z','y'].includes(event.key.toLowerCase())){
        event.preventDefault();
        if(event.shiftKey || event.key.toLowerCase()==='y')this.redoEditor();
        else this.undoEditor();
        return;
      }
      if(this.compareMode || this.editorComparison || event.altKey || event.ctrlKey || event.metaKey)return;
      const moves={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      if(moves[event.key]){
        const [x,y]=moves[event.key];
        if(event.shiftKey)this.rotateEditor(x+y);
        else this.panBy(this.editorDraft,this.$refs.editorFrame.getBoundingClientRect(),x*12,y*12);
      }else if(['+','=','-','_'].includes(event.key)){
        this.zoomEditor(['+','='].includes(event.key)?1.05:1/1.05);
      }else return;
      event.preventDefault();
    },
    quickLevel(){
      if(this.measuredAngle!==null)this.editorDraft.angle=this.measuredAngle;
    },
    filterValues(crop){
      if(!crop)return null;
      const table=toneTable(crop);
      return table?Array.from(table,n=>(n/255).toFixed(5)).join(' '):null;
    },
    setCurvePoint(i,value){
      const curve=this.editorDraft.curve;
      const min=curve[i-1]??0,max=curve[i+1]??100;
      const next=[...curve];
      next[i]=clamp(Math.round(value),min,max);
      this.editorDraft.curve=next;
    },
    curvePointerDown(event,i){
      if(event.button!==0)return;
      this.curvePoint=i;
      this.curveDrag={id:event.pointerId,index:i};
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    endCurveDrag(){this.curveDrag=null;this.queueHistory()},
    curvePointerMove(event){
      if(this.curveDrag?.id!==event.pointerId)return;
      const {top,height}=event.currentTarget.ownerSVGElement.getBoundingClientRect();
      this.setCurvePoint(this.curveDrag.index,100-(event.clientY-top)*100/height);
    },
    resetTone(){
      Object.assign(this.editorDraft,defaultTone());
    },
    ratio(crop){const [w,h]=cropAspect(crop);return w/h},
    ratioLabel(crop){return cropAspect(crop).join(':')},
    settings(crop){return {aspect:cropAspect(crop),x:crop.x,y:crop.y,angle:crop.angle,magnification:crop.magnification,brightness:crop.brightness,contrast:crop.contrast,curve:crop.curve}},
    printWidth(crop){return this.print[crop.ratio==='portrait'?'w':crop.ratio]},
    pixelLabel(crop){
      const {outWidth,outHeight}=geometry(this.chosen,this.settings(crop));
      return locale.format(outWidth)+' × '+locale.format(outHeight)+' px';
    },
    score(photo,index){
      const month=this.months[index];
      const format={...month,ratio:formatFor(photo,month)};
      const fits=selectCrop(photo,format).fits;
      const ratio=this.ratio(format);
      const printWidth=this.printWidth(format);
      const pixels=Math.min(photo.width,photo.height*ratio);
      const resolution=printWidth>0 ? pixels*2.54/printWidth : 300;
      const deficit=Math.max(0,(this.print.ppi||300)-resolution);
      const gaze=this.preferGaze?relevantFaces(photo).reduce((sum,f)=>sum+(f.gaze==='spíš k objektivu'?3:f.gaze==='spíš stranou'?-3:0),0):0;
      return motifScore(photo,month.motifs)+qualityScore(photo)+gaze+(fits?5:-16)-Math.min(deficit*.11,30);
    },
    rankPhotos(index){
      return this.uploads.map(p=>({p,score:this.score(p,index)})).sort((a,b)=>b.score-a.score).map(row=>row.p);
    },
    printInfo(month){
      const photo=this.getPhoto(month.photo);
      if(!photo)return null;
      const {outWidth,outHeight}=geometry(photo,this.settings(month));
      const pixels=locale.format(outWidth)+' × '+locale.format(outHeight)+' px';
      const cm=this.printWidth(month);
      if(!(cm>0 && this.print.ppi>0))return {pixels,ppiLabel:'—',status:'Doplňte rozměry',level:'warn'};
      const ppi=Math.floor(outWidth*2.54/cm);
      const warnings=[];
      if(ppi<this.print.ppi)warnings.push('Nízké rozlišení');
      if(this.needsReview(month))warnings.push('Zkontrolovat fotku');
      return {pixels,ppiLabel:locale.format(ppi)+' ppi',level:warnings.length?'warn':'ok',status:warnings.join(' · ') || 'Připraveno'};
    },
    async readFiles(files){
      if(this.busy)return;
      const queue=Array.from(files);
      if(!queue.length)return;
      if(!globalThis.crypto?.subtle){this.notify('Pro import otevřete aplikaci přes HTTPS nebo localhost.');return}
      this.busy=true;
      this.progress=0;
      let added=0,duplicate=0,failed=0;
      try{
        for(let i=0;i<queue.length;i++){
          const file=queue[i];
          this.progressLabel='Otevírání '+(i+1)+' z '+queue.length+' · '+file.name;
          this.progress=Math.round(i*100/queue.length);
          await nextPaint();
          let src;
          try{
            const key=await fingerprint(file);
            if(this.importKeys.has(key)){duplicate++;continue}
            src=URL.createObjectURL(file);
            const image=await loadImage(src);
            if(Math.min(image.naturalWidth,image.naturalHeight)<3)throw new Error('Snímek je příliš malý.');
            const thumb=canvasFor(image,800).toDataURL('image/jpeg',.9);
            this.importKeys.add(key);
            this.uploads.push({id:key,name:file.name,src,thumb,width:image.naturalWidth,height:image.naturalHeight,tags:[],analysis:null,faceIds:null});
            added++;
          }catch{
            if(src) URL.revokeObjectURL(src);
            failed++;
          }
        }
      }finally{
        this.busy=false;
        const result=['Přidáno '+added];
        if(duplicate)result.push('Duplicitní '+duplicate);
        if(failed)result.push('Nečitelné '+failed);
        this.notify(result.join(' · '));
      }
    },
    async propose(){
      if(this.busy || !this.uploads.length)return;
      this.busy=true;
      this.progress=0;
      try{
        const pending=this.uploads.filter(photo=>!photo.analysis);
        if(pending.length)this.changeTab('import');
        for(let i=0;i<pending.length;i++){
          const photo=pending[i];
          this.progressLabel='Analýza '+(i+1)+' z '+pending.length+' · '+photo.name;
          this.progress=Math.round(i*100/pending.length);
          await nextPaint();
          try{
            photo.analysis=await inspectPhoto(await loadImage(photo.src));
          }catch(error){
            console.warn('Fotku se nepodařilo vyhodnotit.',error);
          }
        }
        const reserved=new Set(this.months.filter(m=>m.locked).map(m=>m.photo));
        const pool=this.uploads.filter(p=>!reserved.has(p.id));
        const open=this.months.map((m,i)=>({m,i})).filter(({m})=>!m.locked);
        const scores=open.map(({i})=>pool.map(p=>this.score(p,i)));
        const selection=assign(scores);
        const previous=new Map(this.months.filter(m=>m.photo).map(m=>[m.photo,readFields(m,assignmentFields)]));
        open.forEach(({m},i)=>{
          const photo=pool[selection[i]],saved=previous.get(photo?.id);
          if(saved)Object.assign(m,saved);
          else this.putPhoto(m,photo);
        });
        this.changeTab('calendar');
        this.notify(this.filled===12?'Návrh pro 12 měsíců je připraven.':'Návrh připraven pro '+this.filled+' z 12 měsíců.');
      }finally{
        this.busy=false;
      }
    },
    async downloadZip(){
      if(this.exporting || this.filled!==12)return;
      const photos=this.months.map(month=>({photo:this.getPhoto(month.photo),settings:this.settings(month)}));
      if(new Set(photos.map(entry=>entry.photo.id)).size!==12)return;
      this.exportSummary=false;
      this.exporting=true;
      this.failure='';
      try{
        const zip=new JSZip();
        for(const [i,entry] of photos.entries()){
          const name=String(i+1).padStart(2,'0')+'.jpg';
          this.exportProgress='Připravuji '+name+' · '+(i+1)+' / 12';
          await nextPaint();
          zip.file(name,await jpegCrop(entry.photo,entry.settings));
        }
        this.exportProgress='Vytvářím ZIP…';
        const blob=await zip.generateAsync({type:'blob',compression:'STORE'});
        const url=URL.createObjectURL(blob);
        const link=document.createElement('a');
        link.href=url;link.download='Fotokalendar.zip';
        document.body.append(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),60_000);
        this.notify('ZIP připraven ke stažení.');
      }catch(error){
        this.failure='Export se nepodařil. '+error.message;
      }finally{
        this.exporting=false;
        this.exportProgress='';
      }
    },
    closeOverlay(event){
      if(event.key!=='Escape' || this.editorDraft)return;
      if(this.swapRequest){this.swapRequest=null;return}
      if(this.monthMove){this.monthMove=false;return}
      if(this.conflict){this.conflict=null;return}
      this.gallery=false;this.exportSummary=false;this.manualPhoto=null;
    },
  },
  mounted(){window.addEventListener('keydown',this.closeOverlay)},
  beforeUnmount(){
    clearTimeout(this.historyTimer);
    window.removeEventListener('keydown',this.closeOverlay);
    for(const photo of this.uploads)URL.revokeObjectURL(photo.src);
  },
});
app.component('precision-slider',{
  props:{label:String,modelValue:Number,min:Number,max:Number,step:{type:Number,default:1},unit:{type:String,default:''}},
  emits:['update:modelValue'],
  computed:{
    progress(){return ((this.modelValue-this.min)*100/(Math.max(.001,this.max-this.min)))+'%'},
    display(){return new Intl.NumberFormat('cs-CZ',{maximumFractionDigits:2}).format(this.modelValue)+this.unit},
  },
  methods:{
    nudge(direction){
      const value=Number((this.modelValue+this.step*direction).toFixed(3));
      this.$emit('update:modelValue',clamp(value,this.min,this.max));
    },
  },
  template:`
    <div class="precision-slider">
      <div class="precision-caption"><span>{{label}}</span><output>{{display}}</output></div>
      <div class="precision-row">
        <button type="button" class="btn precision-step" :aria-label="label+' −'" :disabled="modelValue<=min" @click="nudge(-1)">−</button>
        <input type="range" class="precision-range" :style="{'--range-progress':progress}" :aria-label="label" :aria-valuetext="display" :min="min" :max="max" :step="step" :value="modelValue"
          @input="$emit('update:modelValue',Number($event.target.value))">
        <button type="button" class="btn precision-step" :aria-label="label+' +'" :disabled="modelValue>=max" @click="nudge(1)">+</button>
      </div>
    </div>`,
});
let mounted=false;
window.ArcadeHost.register({
  start(){
    app.mount('#app');
    mounted=true;
  },
  stop(){
    if(!mounted)return;
    mounted=false;
    app.unmount();
  },
});
