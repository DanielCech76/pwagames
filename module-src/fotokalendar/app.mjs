import {assign, canvasFor, geometry, inspectPhoto, jpegCrop, loadImage, qualityScore, relevantFaces, seasonScore, suggestCrop, zoomFor} from './engine.mjs';

const names=['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
const motives=['Sníh a zimní modř','Zimní hry','První jarní procházky','Květy a jarní světlo','Rozkvetlá louka','Začátek léta','Voda a slunce','Zlaté letní světlo','Jablka a sklizeň','Zlaté listí a teplé barvy','Mlha a klidné barvy','Vánoční světla'];
const locale=new Intl.NumberFormat('cs-CZ');
const nextPaint=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));

async function fingerprint(file) {
  const bytes=await file.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  throw new Error('Pro bezpečný import otevřete aplikaci přes HTTPS nebo localhost.');
}

function formatFor(photo, preferred) {
  const other=preferred==='square'?'portrait':'square';
  return selectCrop(photo,preferred).fits || !selectCrop(photo,other).fits ? preferred : other;
}

function selectCrop(photo, format) {
  return suggestCrop(photo,format==='square'?1:2/3);
}

const app=Vue.createApp({
  data(){
    return {
      tab:'import',index:0,preferGaze:false,guide:false,gallery:false,query:'',manualPhoto:null,conflict:null,
      dragOver:false,dragging:null,uploads:[],importKeys:new Set(),exportSummary:false,
      message:'',timer:null,busy:false,progress:0,progressLabel:'',exporting:false,exportProgress:'',failure:'',
      print:{w:20,square:21,ppi:300},
      tabs:[{id:'import',label:'Fotografie'},{id:'calendar',label:'Výběr pro kalendář'},{id:'print',label:'Kontrola tisku'}],
      formats:[{id:'portrait',label:'2:3 na výšku'},{id:'square',label:'1:1 čtverec'}],
      months:names.map((name,i)=>({name,motive:motives[i],photo:null,locked:false,reviewed:false,ratio:'portrait',x:50,y:50,angle:0})),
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
      const {faces,stats,faceError,month}=photo.analysis;
      const light=stats.light<70?'Tmavší záběr':stats.light>190?'Hodně světlý záběr':'Střední jas';
      const contrast=stats.contrast<27?'nízký kontrast':stats.contrast>72?'vysoký kontrast':'střední kontrast';
      let eyes=faceError?'Model tváří nedostupný':faces.length===0?'Žádná zřetelná tvář':faces.length+' nalezené tváře';
      if(relevantFaces(photo).length===2 && relevantFaces(photo).every(f=>f.states.every(s=>s==='otevřené')))eyes='Dvě vybrané tváře · oči otevřené';
      const detected=stats.angle===null?'Nejistý · bez návrhu':stats.angle===0?'Vodorovná linie':'Navržené narovnání '+(-stats.angle)+'°';
      return [{title:'Oči a tváře',result:eyes},{title:'Sezónnost',result:photo.preferredMonth!==null?'Ruční označení · '+names[photo.preferredMonth]:month!==null?'Barvy a datum · '+names[month]:'Odhad podle barev'},{title:'Světlo a kontrast',result:light+' · '+contrast},{title:'Horizont',result:detected},{title:'Ostrost',result:stats.sharpness<12?'Méně detailů v náhledu':'Detaily patrné v náhledu'}];
    },
    cropWarning(){return this.chosen && this.faceCropWarning(this.current,this.chosen)},
    cropStyle(){
      const m=this.current;
      return {objectPosition:m.x+'% '+m.y+'%',transform:'rotate('+m.angle+'deg) scale('+zoomFor(this.ratio(m),m.angle)+')'};
    },
  },
  methods:{
    backToCollection(){window.ArcadeHost.back()},
    changeTab(tab){this.tab=tab;this.gallery=false;this.exportSummary=false},
    selectMonth(i){this.index=i;this.query=''},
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
      month.reviewed=false;
      if(photo)month.ratio=formatFor(photo,month.ratio);
      const crop=photo?selectCrop(photo,month.ratio):{x:50,y:50};
      month.x=crop.x;
      month.y=crop.y;
    },
    applySuggestedCrop(){
      const crop=selectCrop(this.chosen,this.current.ratio);
      Object.assign(this.current,{x:crop.x,y:crop.y,angle:0,reviewed:false});
    },
    setRatio(value){
      if(this.current.ratio===value)return;
      this.current.ratio=value;
      this.applySuggestedCrop();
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
      const {photo,from}=this.conflict;
      if(from.locked || this.current.locked)return;
      this.putPhoto(this.current,photo);
      const used=new Set(this.months.filter(m=>m!==from).map(m=>m.photo));
      const replacement=this.rankPhotos(this.months.indexOf(from)).find(p=>!used.has(p.id));
      this.putPhoto(from,replacement);
      this.gallery=false;
      this.conflict=null;
      this.notify(replacement?'Fotka přesunuta a volný měsíc doplněn.':'Fotka přesunuta. Uvolněný měsíc čeká na výběr.');
    },
    startDrag(event){
      this.dragging={x:event.clientX,y:event.clientY,startX:this.current.x,startY:this.current.y};
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    moveCrop(event){
      if(!this.dragging)return;
      const rect=event.currentTarget.getBoundingClientRect();
      const p=this.chosen,r=this.ratio(this.current);
      const cw=Math.min(p.width,p.height*r),ch=cw/r;
      const overflowX=rect.width*(p.width/cw-1),overflowY=rect.height*(p.height/ch-1);
      const factor=zoomFor(r,this.current.angle);
      if(overflowX>0)this.current.x=clamp(this.dragging.startX-(event.clientX-this.dragging.x)*100/(overflowX*factor),0,100);
      if(overflowY>0)this.current.y=clamp(this.dragging.startY-(event.clientY-this.dragging.y)*100/(overflowY*factor),0,100);
      this.current.reviewed=false;
    },
    ratio(month){return month.ratio==='square'?1:2/3},
    settings(month){return {ratio:this.ratio(month),x:month.x,y:month.y,angle:month.angle}},
    score(photo,index){
      const fits=selectCrop(photo,'portrait').fits || selectCrop(photo,'square').fits;
      const ratio=this.ratio(this.months[index]);
      const printWidth=this.months[index].ratio==='square'?this.print.square:this.print.w;
      const pixels=Math.min(photo.width,photo.height*ratio);
      const resolution=printWidth>0 ? pixels*2.54/printWidth : 300;
      const deficit=Math.max(0,(this.print.ppi||300)-resolution);
      const gaze=this.preferGaze?relevantFaces(photo).reduce((sum,f)=>sum+(f.gaze==='spíš k objektivu'?3:f.gaze==='spíš stranou'?-3:0),0):0;
      return seasonScore(photo,index)+qualityScore(photo)+gaze+(fits?5:-16)-Math.min(deficit*.11,30);
    },
    rankPhotos(index){
      return this.uploads.map(p=>({p,score:this.score(p,index)})).sort((a,b)=>b.score-a.score).map(row=>row.p);
    },
    printInfo(month){
      const photo=this.getPhoto(month.photo);
      if(!photo)return null;
      const {outWidth,outHeight}=geometry(photo,this.settings(month));
      const pixels=locale.format(outWidth)+' × '+locale.format(outHeight)+' px';
      const cm=month.ratio==='square'?this.print.square:this.print.w;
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
            this.uploads.push({id:key,name:file.name,file,src,thumb,width:image.naturalWidth,height:image.naturalHeight,preferredMonth:null,analysis:null,faceIds:null});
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
        for(let i=0;i<pending.length;i++){
          const photo=pending[i];
          this.progressLabel='Analýza '+(i+1)+' z '+pending.length+' · '+photo.name;
          this.progress=Math.round(i*100/pending.length);
          await nextPaint();
          try{
            photo.analysis=await inspectPhoto(await loadImage(photo.src),photo.file);
          }catch(error){
            console.warn('Fotku se nepodařilo vyhodnotit.',error);
          }
        }
        const reserved=new Set(this.months.filter(m=>m.locked).map(m=>m.photo));
        const pool=this.uploads.filter(p=>!reserved.has(p.id));
        const open=this.months.map((m,i)=>({m,i})).filter(({m})=>!m.locked);
        const scores=open.map(({i})=>pool.map(p=>this.score(p,i)));
        const selection=assign(scores);
        open.forEach(({m},i)=>this.putPhoto(m,pool[selection[i]]));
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
      if(event.key!=='Escape')return;
      if(this.conflict){this.conflict=null;return}
      this.gallery=false;this.exportSummary=false;this.manualPhoto=null;
    },
  },
  mounted(){window.addEventListener('keydown',this.closeOverlay)},
  beforeUnmount(){
    window.removeEventListener('keydown',this.closeOverlay);
    for(const photo of this.uploads)URL.revokeObjectURL(photo.src);
  },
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
