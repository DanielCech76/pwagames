import cities from './cities.js';
import {airportIndex,utcFromLocal} from './flight-search.js';
import {today} from './history.js';
import {sunPosition} from './sun.js';
import {Atmosphere} from './atmosphere.js';
import {lightMap,paintLights} from './light-data.js';
import {setupPlanner} from './planner.js';
import {drawPlan} from './planning-map.js';
import {displayDate} from './history.js';
import {DetailData,DetailRenderer} from './detail-renderer.js';
import {settings as normalizeMapSettings,plan as detailPlan,lonlat} from './detail-geo.js';
import {importTrack,at as trackAt,fractionAtDistance} from './tracks.js';
import {FlightOffline} from './offline.js';
const offline=new FlightOffline();
let loadedRoute=null,routeGeneration=0,details=null,detailData=null,detailDownloading=false,flightTrack=null,trackHash='direct',trackRestoreStarted=false,detailPlanGeneration=0;
import * as THREE from './vendor/three.module.js';
const G=globalThis.FlightGeo,$=s=>document.querySelector(s),H=window.ArcadeHost;
const featured=[['PRG','Praha',14.26,50.1008,.38],['VCE','Benátky',12.3519,45.5053,.002],['VIE','Vídeň',16.5697,48.1103,.183],['MUC','Mnichov',11.7861,48.3538,.448],['INN','Innsbruck',11.344,47.2602,.581],['SZG','Salcburk',13.0043,47.7933,.43],['ZRH','Curych',8.5492,47.4581,.432],['MXP','Milán',8.7281,45.6306,.234],['BTS','Bratislava',17.2127,48.1702,.133],['MLA','Malta',14.4775,35.8575,.091]].map(([id,name,lon,lat,alt])=>({id,name,lon,lat,alt}));
const airports=airportIndex(featured);
const findAirport=code=>airports.find(a=>a.id===code);
function includeAirport(code){
 const a=findAirport(code);
 if(!a)return;
 for(const id of ['departure','arrival']){
   const select=$('#'+id);
   if(![...select.options].some(o=>o.value===code))select.add(new Option(a.name+' · '+a.id,a.id));
 }
}
const places=[['Bratislava',17.1097,48.1486,'Město'],['Záhřeb',15.98,45.81,'Město'],['Split',16.44,43.51,'Město'],['Bari',16.87,41.12,'Město'],['Neapol',14.27,40.85,'Město'],['Řím',12.49,41.9,'Město'],['Palermo',13.36,38.12,'Město'],['Catania',15.09,37.51,'Město'],['Valletta',14.51,35.9,'Město'],['Etna',14.995,37.75,'Vrchol',3.35],['Gozo',14.24,36.04,'Ostrov'],['Budapešť',19.04,47.5,'Město'],['Balaton',17.74,46.84,'Jezero'],['Praha',14.4378,50.0755,'Město'],['Vídeň',16.3738,48.2082,'Město'],['Mnichov',11.582,48.1351,'Město'],['Salcburk',13.055,47.81,'Město'],['Innsbruck',11.404,47.269,'Město'],['Benátky',12.335,45.437,'Město'],['Verona',10.992,45.438,'Město'],['Trento',11.121,46.067,'Město'],['Bolzano',11.354,46.499,'Město'],['Curych',8.542,47.377,'Město'],['Linec',14.286,48.306,'Město'],['České Budějovice',14.474,48.975,'Město'],['Český Krumlov',14.316,48.811,'Město'],['Plzeň',13.377,49.748,'Město'],['Brno',16.607,49.195,'Město'],['Graz',15.439,47.07,'Město'],['Klagenfurt',14.307,46.624,'Město'],['Villach',13.85,46.615,'Město'],['Udine',13.235,46.071,'Město'],['Terst',13.77,45.65,'Město'],['Milán',9.19,45.464,'Město'],['Bergamo',9.67,45.698,'Město'],['Jezero Garda',10.66,45.66,'Jezero'],['Bodamské jezero',9.38,47.62,'Jezero'],['Chiemsee',12.47,47.87,'Jezero'],['Hallstätter See',13.65,47.57,'Jezero'],['Wolfgangsee',13.4,47.75,'Jezero'],['Lipno',14.2,48.69,'Přehrada'],['Wörthersee',14.15,46.63,'Jezero'],['Zugspitze',10.985,47.421,'Vrchol',2.962],['Grossglockner',12.694,47.074,'Vrchol',3.798],['Ortler',10.545,46.509,'Vrchol',3.905],['Marmolada',11.85,46.435,'Vrchol',3.343],['Dachstein',13.605,47.475,'Vrchol',2.995],['Triglav',13.836,46.378,'Vrchol',2.864],['Brennerský průsmyk',11.507,47.003,'Průsmyk',1.37],['Lago di Molveno',10.956,46.135,'Jezero']].map(([name,lon,lat,type,alt])=>({name,lon,lat,type,alt}));
let meta,dem,image,loadPromise,renderer,scene,camera,cabinScene,cabinCamera,plane,frameRoot;
let gpsError="",headingKnown=true,sessionGeneration=0,gpsGeneration=0;
let active=false,running=false,live=false,watch=null,lastFix=null,t=.58,raf=0,last=0,lastLabels=0,view='window',side='right',yaw=0,pitch=-23,zoom=1,head=.35,routeA=findAirport('PRG'),routeB=findAirport('VCE'),position={lon:12,lat:47,alt:10.6},course=185,speed=820,selected=null,ready=false,labels=[];
let saved={};try{saved=JSON.parse(H.storage.getItem('settings')||'{}')}catch{}
let mapSettings;try{mapSettings=normalizeMapSettings(JSON.parse(H.storage.getItem('mapSettings')||'{}'))}catch{mapSettings=normalizeMapSettings()}
for(const a of featured)includeAirport(a.id);
includeAirport(saved.departure);includeAirport(saved.arrival);
$('#departure').value=saved.departure||'PRG';$('#arrival').value=saved.arrival||'VCE';
function updateRoute(){routeA=airports.find(a=>a.id===$('#departure').value)||findAirport('PRG');routeB=airports.find(a=>a.id===$('#arrival').value)||findAirport('VCE');if(routeA===routeB){$('#arrival').value=featured.find(a=>a.id!==routeA.id).id;routeB=airports.find(a=>a.id===$('#arrival').value)}try{H.storage.setItem('settings',JSON.stringify({departure:routeA.id,arrival:routeB.id}))}catch{}drawMap($('#previewMap'),true);checkRoute().catch(e=>status(e.message));refreshDetailPlan().catch(e=>detailStatus(e.message))}
function baseKey(){
 const outside=p=>p.lat<32||p.lat>55.7||p.lon<0||p.lon>33.75;
 if(flightTrack){
   if(!flightTrack.baseLayer)flightTrack.baseLayer=flightTrack.points.some(outside)?'world':flightTrack.forecast||flightTrack.points.some(p=>p.lat<41||p.lat>52.48||p.lon<5.625||p.lon>22.5)?'mediterranean':'overview';
   return flightTrack.baseLayer;
 }
 if(routeA.international||routeB.international)return routePoints().some(outside)?'world':'mediterranean';
 return [routeA.id,routeB.id].some(code=>code==='MLA'||code==='BTS')?'mediterranean':offline.key(routeA.id,routeB.id);
}
function baseLabel(key){return key==='world'?'Svět':key==='mediterranean'?'Střední Evropa a Středomoří':key==='overview'?'Střední Evropa a Alpy':key}
function status(s){$('#dataState').textContent=s}
async function checkRoute(){
 const generation=++routeGeneration, key=baseKey();
 ready=loadedRoute===key;
 const planned=flightTrack?.forecast;
 refreshSky();$('.preview').classList.toggle('planned',!!planned);
 $('.preview-caption').textContent=planned?(planned.direct?'PŘÍMÁ · ':'ODHAD · ')+flightTrack.name:key==='world'?'SVĚT':key==='mediterranean'?'STŘEDNÍ EVROPA / STŘEDOMOŘÍ':'STŘEDNÍ EVROPA / ALPY';
 drawMap($('#previewMap'),true);
 const pack=await offline.cached(key);
 if(generation!==routeGeneration)return;
 status(pack?'✓ '+baseLabel(key)+' · staženo pro offline použití':baseLabel(key)+' · základní mapa zatím není stažena');
}
function disposeTerrain(){atmosphere=null;details?.dispose();details=null;if(!renderer)return;scene.traverse(o=>{o.geometry?.dispose();if(o.material){o.material.map?.dispose();o.material.dispose()}});cabinScene.traverse(o=>{o.geometry?.dispose();o.material?.dispose()});renderer.dispose();renderer=null;}
async function load(){if(loadPromise)return loadPromise;const key=baseKey();if(ready&&loadedRoute===key&&nightLayer)return true;loadPromise=(async()=>{setDownloading(true);try{const pack=await offline.prepare(key,(done,total)=>status('Stahuji '+baseLabel(key)+' · '+Math.round(done/total*100)+' % · '+Math.round(total/1024)+' kB'));const data=await offline.read(pack);
 const globalLights=key==='world'||routePoints().some(p=>p.lon<5.7||p.lon>22.4||p.lat<34.4||p.lat>54.1);
 lightController=new AbortController();
 const timer=setTimeout(()=>lightController?.abort(),18000);
 status('Připravuji noční světla měst…');
 try{nightLayer=await lightMap(offline.root,globalLights,lightController.signal)}
 catch{nightLayer=null}finally{clearTimeout(timer);lightController=null}
 if(key!==baseKey())return false;disposeTerrain();({meta,dem,image}=data);ready=true;loadedRoute=key;status('✓ '+baseLabel(key)+' · připraveno offline'+(nightLayer?'':' · bez světel měst'));drawMap($('#previewMap'),true);return true}catch(e){status(e.name==='AbortError'?'Stahování zrušeno nebo vypršel časový limit. Opakováním stáhneš zbývající soubory.':'Stažení selhalo: '+e.message);return false}finally{setDownloading(false);loadPromise=null}})();return loadPromise}
function setDownloading(b){const locked=b||detailDownloading;for(const id of ['historyOpen','trackClear','trackFile','trackLeg','departure','arrival','swap','offlineCheck','offlineDelete','simulate','live','detailDownload'])$('#'+id).disabled=locked;$('#offlineCancel').hidden=!b;}

function height(lon,lat){return details?.heightAt(lon,lat)??(meta?G.sample(meta,dem,lon,lat):null)}
function vec(lon,lat,alt){return new THREE.Vector3(...G.enu(lon,lat,alt))}
function frameShape(w,h,r){const s=new THREE.Shape();s.moveTo(-w/2+r,-h/2);s.lineTo(w/2-r,-h/2);s.quadraticCurveTo(w/2,-h/2,w/2,-h/2+r);s.lineTo(w/2,h/2-r);s.quadraticCurveTo(w/2,h/2,w/2-r,h/2);s.lineTo(-w/2+r,h/2);s.quadraticCurveTo(-w/2,h/2,-w/2,h/2-r);s.lineTo(-w/2,-h/2+r);s.quadraticCurveTo(-w/2,-h/2,-w/2+r,-h/2);return s}
function ring(w,h,r,color,z){const s=frameShape(12,12,.01);s.holes.push(new THREE.Path(frameShape(w,h,r).getPoints(24)));const mesh=new THREE.Mesh(new THREE.ShapeGeometry(s),new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide}));mesh.position.z=z;frameRoot.add(mesh)}
function init3D(){if(renderer)return;try{renderer=new THREE.WebGLRenderer({canvas:$('#terrain'),antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));renderer.outputColorSpace=THREE.SRGBColorSpace;scene=new THREE.Scene();scene.background=new THREE.Color('#94c9e7');scene.fog=new THREE.Fog('#c4dfeb',90,360);scene.add(new THREE.HemisphereLight(0xffffff,0x63765c,2.1));const sun=new THREE.DirectionalLight(0xfff3dd,1.3);sun.position.set(-100,200,60);scene.add(sun);camera=new THREE.PerspectiveCamera(64,1,.02,1600);
const n=meta.n,positions=new Float32Array(n*n*3),uv=new Float32Array(n*n*2),indices=[];for(let j=0;j<n;j++)for(let i=0;i<n;i++){let k=j*n+i;const p=G.unmercator((meta.x+i*meta.step/256)/64,(meta.y+j*meta.step/256)/64);positions.set(G.enu(p.lon,p.lat,dem[k]/1000),k*3);uv[k*2]=i/(n-1);uv[k*2+1]=1-j/(n-1);if(i<n-1&&j<n-1)indices.push(k,k+n,k+1,k+1,k+n,k+n+1)}const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(positions,3));geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));geo.setIndex(indices);geo.computeVertexNormals();const texture=new THREE.Texture(image);texture.needsUpdate=true;texture.colorSpace=THREE.SRGBColorSpace;scene.add(new THREE.Mesh(geo,new THREE.MeshLambertMaterial({map:texture,side:THREE.DoubleSide})));
const baseMesh=scene.children.find(x=>x.isMesh);details?.dispose();details=new DetailRenderer(scene,getDetailData(),mapSettings,detailRenderStatus);details.attachBase(baseMesh,meta);
const globe=new THREE.Mesh(new THREE.SphereGeometry(G.R-.08,128,64),new THREE.MeshLambertMaterial({color:'#648d9b'}));globe.position.set(0,-G.R,0);scene.add(globe);
plane=new THREE.Group();const material=new THREE.MeshStandardMaterial({color:'#f3f6f7',roughness:.5});function part(g,x,y,z,rotation){const m=new THREE.Mesh(g,material);m.position.set(x,y,z);if(rotation)m.rotation.x=rotation;plane.add(m)}part(new THREE.CylinderGeometry(.003,.003,.04,12),0,0,0,Math.PI/2);part(new THREE.SphereGeometry(.003,12,8),0,0,-.02);part(new THREE.BoxGeometry(.038,.001,.009),0,0,.002);part(new THREE.BoxGeometry(.014,.001,.005),0,.001,.016);part(new THREE.BoxGeometry(.001,.007,.007),0,.004,.015);plane.scale.setScalar(1);scene.add(plane);
cabinScene=new THREE.Scene();cabinCamera=new THREE.PerspectiveCamera(64,1,.01,20);frameRoot=new THREE.Group();cabinScene.add(frameRoot);ring(.39,.56,.13,'#cbd0d2',0);ring(.365,.535,.12,'#eef0ef',-.025);ring(.335,.50,.105,'#67747b',-.045);ring(.325,.49,.10,'#d9e1e3',-.052);atmosphere=new Atmosphere(scene,frameRoot.parent,details.lights);
 if(nightLayer){
   const texture=new THREE.Texture(nightLayer.image);
   texture.needsUpdate=true;details.lights.nightMap.value=texture;
   details.lights.nightBounds.value.set(...nightLayer.rect);
 }
 $('#renderError').hidden=true}catch(e){$('#renderError').hidden=false;$('#renderError').textContent='3D zobrazení není dostupné: '+e.message+'. Použij pohled Mapa.';if(renderer){renderer.dispose();renderer=null}if(!details){scene=new THREE.Scene();details=new DetailRenderer(scene,getDetailData(),mapSettings,detailRenderStatus)}throw e}}
function flightPosition(){if(live)return;if(flightTrack?.forecast){
 const p=trackAt(flightTrack,t);
 const ground=height(p.lon,p.lat)??0, level=routeA.alt*(1-t)+routeB.alt*t;
 const fraction=G.clamp(Math.min(t,1-t)/.16,0,1);
 position={lon:p.lon,lat:p.lat,alt:Math.max(ground,level+(10.6-level)*Math.sin(fraction*Math.PI/2))};
 course=G.bearing(trackAt(flightTrack,t-.0003),trackAt(flightTrack,t+.0003));
 speed=p.speed??0;return;
 }if(flightTrack){const p=trackAt(flightTrack,t);position={lon:p.lon,lat:p.lat,alt:p.alt??10.6};course=G.bearing(p,p.next);speed=p.speed??820;return;}const p=G.interpolate(routeA,routeB,t);const ground=height(p.lon,p.lat)||0;const climb=Math.min(1,t/.16,(1-t)/.16);position={...p,alt:Math.max(ground,routeA.alt*(1-t)+routeB.alt*t+(10.6-routeA.alt*(1-t)-routeB.alt*t)*Math.sin(G.clamp(climb,0,1)*Math.PI/2))};course=G.bearing(p,G.interpolate(routeA,routeB,Math.min(.999999,t+.0001)));if(t>=.9998)course=G.bearing(G.interpolate(routeA,routeB,.999),routeB);speed=820}
function basis(p){const a=p.lon*G.D,b=p.lat*G.D;const e=vec(p.lon+.001,p.lat,p.alt).sub(vec(p.lon,p.lat,p.alt)).normalize();const u=vec(p.lon,p.lat,p.alt+1).sub(vec(p.lon,p.lat,p.alt)).normalize();const n=new THREE.Vector3().crossVectors(u,e).normalize();return {e,u,n}}
function updateCamera(){if(!renderer)return;const w=$('#stage').clientWidth,h=$('#stage').clientHeight;if(w<1||h<1)return;if(renderer.domElement.width!==Math.round(w*renderer.getPixelRatio())||renderer.domElement.height!==Math.round(h*renderer.getPixelRatio()))renderer.setSize(w,h,false);camera.aspect=cabinCamera.aspect=w/h;camera.fov=64/zoom;cabinCamera.fov=64;camera.updateProjectionMatrix();cabinCamera.updateProjectionMatrix();const p=vec(position.lon,position.lat,position.alt),{e,u,n}=basis(position);const heading=course*G.D;const forward=n.clone().multiplyScalar(Math.cos(heading)).addScaledVector(e,Math.sin(heading));plane.position.copy(p);plane.up.copy(u);plane.lookAt(p.clone().sub(forward));plane.visible=view==='plane';let dir;if(view==='plane'){camera.position.copy(p).addScaledVector(forward,-.12).addScaledVector(u,.04);camera.up.copy(u);camera.lookAt(p.clone().addScaledVector(forward,.04));}else{const az=(course+(side==='right'?90:-90)+yaw)*G.D,el=pitch*G.D;dir=n.clone().multiplyScalar(Math.cos(az)*Math.cos(el)).addScaledVector(e,Math.sin(az)*Math.cos(el)).addScaledVector(u,Math.sin(el));camera.position.copy(p);camera.up.copy(u);camera.lookAt(p.clone().add(dir))}if(atmosphere){
 const ms=live?Date.now():(flightTrack?.forecast?.startUTC??((flightTrack?.timed&&!flightTrack?.forecast)?flightTrack.points[0].time*1000:clockInfo().start))+t*(flightTrack?.duration??G.distance(routeA,routeB)/820*3600)*1000;
 const illumination=sunPosition(ms,position,skySettings.mode);
 atmosphere.update(illumination,{e,n,u},skySettings.mode);
 camera.updateMatrixWorld();
 camera.userData.immersive=immersive;
 camera.userData.sun=illumination.above>-.5?atmosphere.uniforms.sun.value.clone().multiplyScalar(500).add(camera.position).project(camera):null;
 }details?.update(position,camera,view,zoom);renderer.autoClear=true;renderer.render(scene,camera);if(view==='window'&&$('#cabin').checked){frameRoot.position.z=-(.58-head*.44);cabinCamera.position.set(0,0,0);cabinCamera.rotation.order='YXZ';cabinCamera.rotation.set(pitch*G.D,-yaw*G.D,0);renderer.autoClear=false;renderer.clearDepth();renderer.render(cabinScene,cabinCamera);renderer.autoClear=true}}
function inCoverage(){return height(position.lon,position.lat)!==null||details?.available}
function fitCanvas(c){const r=c.getBoundingClientRect(),d=Math.min(devicePixelRatio,2);if(!r.width||!r.height)return null;if(c.width!==Math.round(r.width*d)||c.height!==Math.round(r.height*d)){c.width=Math.round(r.width*d);c.height=Math.round(r.height*d);}const ctx=c.getContext('2d');ctx.setTransform(d,0,0,d,0,0);return {ctx,w:r.width,h:r.height}}
function drawMap(c,preview=false){
 if(preview&&flightTrack?.forecast)return drawPlan(c,flightTrack,{nearKm:mapSettings.nearKm});
 if(preview&&!ready){
   const points=routePoints();
   const path=points.filter((p,i)=>i%Math.ceil(points.length/600)===0||i===points.length-1);
   return drawPlan(c,{points:path,forecast:{paths:[path],from:flightTrack?'Start':routeA.id,to:flightTrack?'Cíl':routeB.id}},{nearKm:0});
 }
 if(!ready)return;const f=fitCanvas(c);if(!f)return;const {ctx,w,h}=f;ctx.fillStyle='#a9c8d3';ctx.fillRect(0,0,w,h);const start=[meta.x/64,meta.y/64],end=[(meta.x+(meta.n-1)*meta.step/256)/64,(meta.y+(meta.n-1)*meta.step/256)/64],range=end[0]-start[0],scale=(flightTrack?.forecast?Math.max(w,h)*1.13:Math.min(w,h))/range*(preview?1:Math.max(1,zoom))*(meta.tiles===64&&!preview?Math.max(1,Math.min(23,24000/(flightTrack?.distance||G.distance(routeA,routeB)))):1);const center=preview?[(start[0]+end[0])/2,(start[1]+end[1])/2]:G.mercator(position.lon,position.lat);
 if(flightTrack?.forecast&&!preview&&(!live||!lastFix||inCoverage())){
   for(const [i,half] of [w/2/scale,h/2/scale].entries())center[i]=G.clamp(center[i],start[i]+half,end[i]-half);
 }
 const xy=p=>{const a=G.mercator(p.lon,p.lat);return [w/2+(a[0]-center[0])*scale,h/2+(a[1]-center[1])*scale]};ctx.drawImage(image,w/2+(start[0]-center[0])*scale,h/2+(start[1]-center[1])*scale,range*scale,(end[1]-start[1])*scale);if(!preview){details?.drawMap(ctx,xy,position);paintLights(ctx,nightLayer,solar,scale,center,w,h)}ctx.strokeStyle='#06e2e2';ctx.lineWidth=2;ctx.beginPath();const samples=flightTrack?.forecast?flightTrack.points.length-1:100;for(let i=0;i<=samples;i++){const [x,y]=xy(flightTrack?.forecast?flightTrack.points[i]:flightTrack?trackAt(flightTrack,i/100):G.interpolate(routeA,routeB,i/100));if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y)}ctx.stroke();drawMapLabels(ctx,xy,w,h,preview);if(!preview&&(!live||lastFix)){const [x,y]=xy(position),az=(course+(side==='right'?90:-90)+yaw-90)*G.D;ctx.fillStyle='#00d7d34d';ctx.beginPath();ctx.moveTo(x,y);ctx.arc(x,y,Math.min(w,h)*.45,az-.45,az+.45);ctx.closePath();ctx.fill();ctx.save();ctx.translate(x,y);ctx.rotate(course*G.D);ctx.fillStyle='#fff';ctx.strokeStyle='#123448';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(0,-14);ctx.lineTo(6,10);ctx.lineTo(0,6);ctx.lineTo(-6,10);ctx.closePath();ctx.stroke();ctx.fill();ctx.restore()}else for(const p of [routeA,routeB]){const [x,y]=xy(p);ctx.fillStyle='#00e6df';ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fill()}}
const cityIndex=cities.filter(([,x,y])=>!places.some(a=>Math.abs(a.lon-x)<.12&&Math.abs(a.lat-y)<.12)).map(([name,lon,lat])=>({name,lon,lat,type:'Město'}));
function nearby(){const nearbyCities=cityIndex.filter(p=>Math.abs(position.lat-p.lat)<3.6&&Math.abs(position.lon-p.lon)*Math.cos(position.lat*G.D)<4);const source=mapSettings.labels?[...(details?.places()||[]),...nearbyCities,...places]:places;const unique=[...new Map(source.map(p=>[p.name,p])).values()];return unique.map(p=>{const alt=p.alt??height(p.lon,p.lat)??(p.type==='Obec'?0:null);return {...p,alt,km:G.distance(position,p)}}).filter(p=>p.alt!==null&&p.km<390).sort((a,b)=>a.km-b.km)}
function showPlace(p){selected=p;$('#placeCard').hidden=false;$('#placeCard').replaceChildren();const close=document.createElement('button');close.textContent='×';close.onclick=()=>{$('#placeCard').hidden=true;selected=null};const title=document.createElement('strong');title.textContent=p.name;const detail=document.createElement('p');detail.textContent=`${p.type} · ${Math.round(G.distance(position,p))} km · směr ${Math.round(G.bearing(position,p))}°`;const coord=document.createElement('small');coord.textContent=`${p.lat.toFixed(3)}° N, ${p.lon.toFixed(3)}° E`;$('#placeCard').append(close,title,detail,coord)}
const labelPool=new Map();let labelCandidates=[],labelVisibility=new Map();
function labelImportance(p){return ['Praha','Vídeň','Mnichov','Milán','Curych','Benátky','Bratislava','Záhřeb','Split','Neapol','Řím','Valletta','Catania'].includes(p.name)?0:p.type==='Obec'?3:p.type==='Město'||p.type==='Vrchol'?1:2}
function labelLimit(detail,w,h){return Math.max(4,Math.min(60,Math.round((6+Math.log2(Math.max(1,detail))*5)*Math.sqrt(w*h/(390*700)))))}
function drawMapLabels(ctx,xy,w,h,preview){const detail=preview?1:zoom,limit=labelLimit(detail,w,h),occupied=[],source=[...places,...(!preview&&mapSettings.labels?(details?.places()||[]):[])],unique=[...new Map(source.map(p=>[p.name,p])).values()];unique.sort((a,b)=>labelImportance(a)-labelImportance(b)||G.distance(position,a)-G.distance(position,b));ctx.font='11px system-ui';ctx.lineWidth=3;let count=0;for(const p of unique){if(labelImportance(p)>Math.min(3,Math.floor(Math.log2(detail))))continue;const [x,y]=xy(p),width=ctx.measureText(p.name).width,left=x+5,top=y-15;if(left<2||top<2||left+width>w-2||y>h-2)continue;const box={left,top,right:left+width+8,bottom:y+5};if(occupied.some(a=>box.left<a.right&&box.right>a.left&&box.top<a.bottom&&box.bottom>a.top))continue;ctx.fillStyle='#fff';ctx.beginPath();ctx.arc(x,y,2.3,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#203b4d';ctx.strokeText(p.name,left,y-4);ctx.fillText(p.name,left,y-4);occupied.push(box);if(++count>=limit)break}}
function refreshLabels(){labelCandidates=nearby().sort((a,b)=>labelImportance(a)-labelImportance(b)||a.km-b.km);labelVisibility.clear();const keys=new Set(labelCandidates.map(p=>p.name+'|'+p.lon+'|'+p.lat));for(const [key,row] of labelPool)if(!keys.has(key)){row.el.remove();labelPool.delete(key)}}
function updateLabels(){const visible=new Set();if(view!=='map'&&renderer&&inCoverage()&&(!live||lastFix&&!lastFix.altMissing&&headingKnown)){const stage=$('#stage'),w=stage.clientWidth,h=stage.clientHeight,occupied=[],sun=camera.userData?.sun;if(sun&&sun.z<1&&sun.z>0)occupied.push([(sun.x+1)*w/2,(1-sun.y)*h/2+17]);for(const p of labelCandidates){const target=vec(p.lon,p.lat,p.alt+.15).project(camera);if(target.z<0||target.z>1||Math.abs(target.x)>.88||Math.abs(target.y)>.70)continue;const x=(target.x+1)*w/2,y=(1-target.y)*h/2;if(camera.userData?.immersive&&(y>h-100||y<130&&x<540))continue;if(view==='plane'&&Math.abs(x-w/2)<w*.17&&Math.abs(y-h*.6)<100)continue;if(occupied.some(a=>Math.abs(a[0]-x)<149&&Math.abs(a[1]-y)<64))continue;if(view==='window'&&$('#cabin').checked&&!G.aperture(target.x,target.y,w/h,yaw,pitch,head))continue;const key=p.name+'|'+p.lon+'|'+p.lat;if(!labelVisibility.has(key))labelVisibility.set(key,G.visible(meta,dem,position,p,height));if(!labelVisibility.get(key))continue;let row=labelPool.get(key);if(!row){const el=document.createElement('button');el.className='poi';el.style.left=el.style.top='0';el.dataset.placeKey=key;const title=document.createElement('span'),small=document.createElement('small');el.append(title,small);row={el,title,small,place:p};el.onclick=()=>showPlace(row.place);$('#labels').append(el);labelPool.set(key,row)}row.place=p;if(row.title.textContent!==p.name)row.title.textContent=p.name;const text=`${p.type} · ${Math.round(G.distance(position,p))} km`;if(row.small.textContent!==text)row.small.textContent=text;const transform=`translate3d(${x}px,${y}px,0) translate(-50%,-100%)`;if(row.el.style.transform!==transform)row.el.style.transform=transform;row.el.hidden=false;visible.add(key);occupied.push([x,y]);if(visible.size>=labelLimit(zoom,w,h))break}}for(const [key,row] of labelPool)if(!visible.has(key))row.el.hidden=true;}
function updatePlaybackButton(){const button=$('#pause'),name=running?'Pozastavit':live?'Spustit GPS':'Spustit simulaci';button.setAttribute('aria-label',name);button.setAttribute('title',name);button.setAttribute('aria-pressed',String(running));$('#playIcon').toggleAttribute('hidden',running);$('#pauseIcon').toggleAttribute('hidden',!running);$('#playbackState').textContent=running?(live?'ŽIVÁ GPS':'LET BĚŽÍ'):'POZASTAVENO';}

function updateHUD(){refreshSky();const age=lastFix?(Date.now()-lastFix.time)/1000:Infinity;$('#speed').textContent=Number.isFinite(speed)?Math.round(speed)+' km/h':'—';$('#altitude').textContent=Number.isFinite(position.alt)?Math.round(position.alt*1000).toLocaleString('cs')+' m':'—';$('#heading').textContent=headingKnown&&Number.isFinite(course)?Math.round(course)+'°':'—';$('#positionState').textContent=live?(gpsError?'GPS · '+gpsError:lastFix?`GPS · ±${Math.round(lastFix.accuracy)} m · před ${Math.floor(age)} s${age>15?' · ZASTARALÁ POLOHA':''}`:'GPS · ČEKÁM NA POLOHU'):(flightTrack?(flightTrack.forecast?.direct?'PŘÍMÁ · ':flightTrack.forecast?'ODHAD · ':'ZÁZNAM · ')+flightTrack.name:'SIMULACE · PŘÍMÁ TRASA');$('#coverage').textContent=!inCoverage()?'Mimo staženou oblast':live&&lastFix?.altMissing?'Výška GPS není dostupná · 3D výhled vypnutý':live&&!headingKnown?'Kurz GPS není dostupný · 3D výhled vypnutý':'';updatePlaybackButton();$('#elapsed').textContent=`${Math.round(t*100)} % · ${flightTrack?flightTrack.name:routeA.id+' → '+routeB.id}`;if(!live&&flightTrack&&!flightTrack.forecast){const point=trackAt(flightTrack,t);$('#coverage').textContent=(point.gap?'Mezera záznamu · interpolovaná poloha. ':'')+(point.alt===null?'Chybí výška záznamu · simulováno 10 600 m. ':'')};const total=flightTrack?flightTrack.distance:G.distance(routeA,routeB),travelled=flightTrack?trackAt(flightTrack,t).distance:total*t;$('#progress').value=total?travelled/total:0;$('#immersiveRoute').textContent=flightTrack?(flightTrack.forecast?.direct?'Přímá · ':flightTrack.forecast?'Odhad · ':'')+flightTrack.name:routeA.id+' → '+routeB.id;$('#immersiveDistance').textContent=`${Math.round(total?travelled/total*100:0)} % · ${Math.round(travelled)} / ${Math.round(total)} km`;$('#immersiveWarning').textContent=$('#coverage').textContent||(live?$('#positionState').textContent:'');$('#immersiveZoomValue').textContent=zoom.toFixed(1)+'×';$('#zoomIn').disabled=zoom>=(view==='map'?64:8);$('#zoomOut').disabled=zoom<=1;$('#zoomValue').value=zoom.toFixed(1)+'×';$('#zoom').value=zoom}
let mapDrawSignature='',mapDrawAt=0;
function tick(now){if(!active)return;const dt=Math.min((now-last)/1000,.2)||0;last=now;details?.noteFrame(dt,now);if(view==='map')details?.update(position,null,view,zoom);if(running&&!live){t=Math.min(1,t+dt*Number($('#rate').value)/((flightTrack?flightTrack.duration:G.distance(routeA,routeB)/820*3600)));if(t>=1){running=false;updatePlaybackButton()}flightPosition()}if(view==='map'){const signature=[position.lon.toFixed(5),position.lat.toFixed(5),position.alt.toFixed(3),zoom,details?.revision||0,routeA.id,routeB.id].join();if(signature!==mapDrawSignature){drawMap($('#map'));mapDrawSignature=signature;mapDrawAt=now}}else if(!live||lastFix&&!lastFix.altMissing&&headingKnown)updateCamera();else if(renderer){renderer.setClearColor('#bfd5dd');renderer.clear()}if(now-lastLabels>650){updateHUD();refreshLabels();lastLabels=now}updateLabels();raf=requestAnimationFrame(tick)}
function stopGPS(){gpsGeneration++;if(watch!==null){navigator.geolocation?.clearWatch(watch);watch=null}}
function startGPS(){stopGPS();const generation=gpsGeneration;gpsError='';if(!navigator.geolocation){gpsError='Není dostupná';running=false;return}running=true;watch=navigator.geolocation.watchPosition(p=>{if(generation!==gpsGeneration||!running||!active)return;const c=p.coords;if(!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude))return;position={lon:c.longitude,lat:c.latitude,alt:Number.isFinite(c.altitude)?c.altitude/1000:0};speed=Number.isFinite(c.speed)?c.speed*3.6:NaN;course=Number.isFinite(c.heading)?c.heading:lastFix&&G.distance(lastFix,position)>.03?G.bearing(lastFix,position):NaN;lastFix={...position,time:p.timestamp||Date.now(),accuracy:c.accuracy,altMissing:!Number.isFinite(c.altitude)};headingKnown=Number.isFinite(course);if(!headingKnown)course=0;lastLabels=0},e=>{if(generation!==gpsGeneration||!active)return;stopGPS();running=false;gpsError=e.message;$('#positionState').textContent='GPS: '+e.message;$('#coverage').textContent='Poloha není dostupná. Obnov GPS nebo použij simulaci.';updatePlaybackButton()},{enableHighAccuracy:true,maximumAge:0,timeout:20000})}
async function start(isLive){const generation=++sessionGeneration;$('#simulate').disabled=$('#live').disabled=true;try{if(!await load()||generation!==sessionGeneration)return;updateRoute();live=isLive;gpsError='';headingKnown=!isLive;lastFix=null;selected=null;$('#placeCard').hidden=true;t=flightTrack?.forecast?0:.58;mapDrawSignature='';flightPosition();if(isLive){position={lon:routeA.lon,lat:routeA.lat,alt:0};speed=course=NaN}$('#home').hidden=true;$('#flight').hidden=false;$('#timeline').hidden=live;$('#mode').textContent=live?'ŽIVÝ LET':flightTrack?.forecast&&!flightTrack.forecast.direct?'SIMULACE ODHADU':'SIMULACE';active=true;running=false;if(flightTrack?.forecast){if(flightTrack.forecast.side!=='both')document.querySelector('[data-side='+flightTrack.forecast.side+']').click();zoom=1;setView('map')}try{init3D()}catch{setView('map');$('#viewHint').textContent='3D není v tomto prohlížeči dostupné · detailní mapa funguje ve 2D'}if(live)startGPS();updateHUD();refreshLabels();last=performance.now();cancelAnimationFrame(raf);raf=requestAnimationFrame(tick);lastLabels=0}catch(e){status('Let nelze spustit: '+e.message)}finally{$('#simulate').disabled=$('#live').disabled=detailDownloading}}
function pause(){running=false;stopGPS();updateHUD()}
let immersive=false;
function setImmersive(enabled){immersive=!!enabled&&active;document.body.classList.toggle('immersive',immersive);const session=$('#immersiveSession');if(immersive&&!session.open)session.show();else if(!immersive&&session.open)session.close();$('#fullscreen').setAttribute('aria-pressed',String(immersive));mapDrawSignature='';lastLabels=0;if(active){updateHUD();requestAnimationFrame(()=>{mapDrawSignature='';lastLabels=0})}if(immersive)$('#exitImmersive').focus();else if(active)$('#fullscreen').focus()}
function changeZoom(factor){zoom=G.clamp(zoom*factor,1,view==='map'?64:8);mapDrawSignature='';lastLabels=0;updateHUD()}
$('#immersiveSession').addEventListener('close',()=>{if(immersive)setImmersive(false)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&immersive&&!document.querySelector('dialog[open]:not(#immersiveSession)')){e.preventDefault();setImmersive(false)}});
function home(){setImmersive(false);sessionGeneration++;active=false;pause();cancelAnimationFrame(raf);$('#flight').hidden=true;$('#home').hidden=false;$('#mode').textContent='PŘÍPRAVA LETU';refreshSky();drawMap($('#previewMap'),true)}
function setView(v){view=v;$('#zoom').max=v==='map'?64:8;if(v!=='map')zoom=Math.min(zoom,8);if(v==='map')$('#renderError').hidden=true;$('#map').hidden=v!=='map';$('#terrain').hidden=v==='map';$('#windowControls').hidden=v!=='window';$('#zoomControl').hidden=false;$('#viewHint').textContent=v==='map'?'Poloha letadla a směr výhledu':v==='plane'?'Pohled za letadlem · Detail mění zorný úhel':'Táhni pro rozhlížení · dvěma prsty zvětši detail';document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('selected',b.dataset.view===v));lastLabels=0;if(v!=='map'&&!renderer)try{init3D()}catch{view='map';$('#map').hidden=false;$('#terrain').hidden=true}}
$('#simulate').onclick=()=>start(false);$('#live').onclick=()=>start(true);$('#departure').onchange=$('#arrival').onchange=()=>{clearTrack();updateRoute()};$('#swap').onclick=()=>{clearTrack();const a=$('#departure').value;$('#departure').value=$('#arrival').value;$('#arrival').value=a;updateRoute()};$('#offlineCheck').onclick=()=>load();$('#offlineCancel').onclick=()=>{offline.cancel();lightController?.abort()};$('#offlineDelete').onclick=async()=>{try{await offline.remove(baseKey());ready=false;loadedRoute=null;await checkRoute()}catch(e){status(e.message)}};$('#pause').onclick=()=>{if(running)pause();else{if(live)startGPS();else{if(t===1)t=0;running=true}last=performance.now();updateHUD()}};$('#progress').oninput=e=>{t=flightTrack?fractionAtDistance(flightTrack,Number(e.target.value)):Number(e.target.value);flightPosition();lastLabels=0;updateHUD()};$('#head').oninput=e=>{head=Number(e.target.value);lastLabels=0};$('#zoom').oninput=e=>{zoom=Number(e.target.value);mapDrawSignature='';lastLabels=0;updateHUD()};$('#reset').onclick=()=>{yaw=0;pitch=-23;zoom=1;head=.35;$('#head').value=head;lastLabels=0;updateHUD()};$('#cabin').onchange=()=>{lastLabels=0};document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));document.querySelectorAll('[data-side]').forEach(b=>b.onclick=()=>{side=b.dataset.side;yaw=0;document.querySelectorAll('[data-side]').forEach(x=>x.classList.toggle('selected',x===b));lastLabels=0});
for(const id of ['help','sources'])$('#'+id+'Open').onclick=()=>$('#'+id).showModal();document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());$('#fullscreen').onclick=()=>setImmersive(true);$('#exitImmersive').onclick=()=>setImmersive(false);$('#zoomIn').onclick=()=>changeZoom(1.25);$('#zoomOut').onclick=()=>changeZoom(1/1.25);
$('#placesOpen').onclick=()=>{if(live&&!lastFix){$('#horizon').textContent='Nejdřív je potřeba získat polohu GPS.';$('#placeList').replaceChildren();$('#places').showModal();return}const h=Math.max(0,position.alt);$('#horizon').textContent=`Geometrický horizont: přibližně ${Math.round(G.R*Math.acos(G.R/(G.R+h)))} km. Počasí může dohlednost výrazně zkrátit.`;$('#placeList').replaceChildren();for(const p of nearby()){const b=document.createElement('button');b.className='place-row';const span=document.createElement('span');span.textContent=p.name;const small=document.createElement('small');small.textContent=p.type+(G.visible(meta,dem,position,p,height)?' · geometricky viditelné':' · zakryté / mimo podklady');span.append(small);const km=document.createElement('b');km.textContent=Math.round(p.km)+' km';b.append(span,km);b.onclick=()=>{$('#places').close();showPlace(p)};$('#placeList').append(b)}$('#places').showModal()};
$('#back').onclick=()=>{const d=document.querySelector('dialog[open]');if(d)d.close();else if(immersive)setImmersive(false);else if(active)home();else H.back()};
const pointers=new Map();let gesture=null;function snapshot(){const p=[...pointers.values()];gesture={yaw,pitch,zoom,x:p[0]?.x||0,y:p[0]?.y||0,dist:p.length>1?Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y):0}}
const canvas=$('#terrain');canvas.addEventListener('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});snapshot()});canvas.addEventListener('pointermove',e=>{if(!pointers.has(e.pointerId)||!gesture)return;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});const p=[...pointers.values()];if(p.length===1){yaw=G.view(gesture.yaw-(e.clientX-gesture.x)*.16,0,1,0).yaw;pitch=G.view(0,gesture.pitch+(e.clientY-gesture.y)*.16,1,0).pitch}else if(gesture.dist>0)zoom=G.clamp(gesture.zoom*Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y)/gesture.dist,1,8);lastLabels=0;updateHUD()});$('#map').addEventListener('wheel',e=>{e.preventDefault();zoom=G.clamp(zoom*Math.exp(-e.deltaY*.001),1,64);updateHUD()},{passive:false});
for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,e=>{pointers.delete(e.pointerId);snapshot()});canvas.addEventListener('wheel',e=>{e.preventDefault();zoom=G.clamp(zoom*Math.exp(-e.deltaY*.001),1,8);lastLabels=0;updateHUD()},{passive:false});

function getDetailData(){return detailData??=new DetailData()}
function detailStatus(text){$('#detailState').textContent=text}
function detailRenderStatus(info){$('#detailHUD').textContent=info.error?'Detailní mapa: '+info.error:info.near||info.mid?`Mapa · plné ${info.near} / přehled ${info.mid} · ~${info.mb} MB textur · ${info.fps} FPS${info.missing?' · čeká '+info.missing+' dlaždic':''}${info.adaptive?' · úsporný dosah':''}`:'Detailní mapa zde není stažena · připrav ji před letem'}
function routePoints(){if(flightTrack)return flightTrack.points;return Array.from({length:31},(_,i)=>G.interpolate(routeA,routeB,i/30))}
let preparedPlan;
function makePlan(forecast,settings){
 const key=JSON.stringify([forecast.side,forecast.paths,settings.nearKm,settings.midKm,settings.nearZoom]);
 if(preparedPlan?.key!==key)preparedPlan={key,promise:getDetailData().call('forecast',{forecast,settings})};
 return preparedPlan.promise;
}
function currentPlan(){
 return flightTrack?.forecast?makePlan(flightTrack.forecast,mapSettings):detailPlan(routePoints(),mapSettings);
}
function routeSignature(){return [flightTrack?trackHash:routeA.id+'-'+routeB.id,mapSettings.nearKm,mapSettings.midKm,mapSettings.nearZoom].join('_')}
async function refreshDetailPlan(){const gen=++detailPlanGeneration;if(detailDownloading)return;detailStatus('Kontroluji uložené podklady…');$('#detailEstimate').textContent='';const signature=routeSignature(),plan=await currentPlan();if(gen!==detailPlanGeneration)return;$('#detailEstimate').textContent=`${plan.tiles.length} mapových + ${plan.dem.length} výškových dlaždic · orientačně ${Math.ceil(plan.estimate/1048576)} MB (skutečná velikost se liší)`;const pack=await getDetailData().call('check',{signature});if(gen!==detailPlanGeneration)return;detailStatus(pack?'✓ Detailní mapa celé trasy je připravená offline · '+Math.round(pack.bytes/1048576)+' MB':'Detailní mapa této trasy ještě není úplně stažena.');}
function settingsToUI(){const s=mapSettings;$('#nearDistance').value=s.nearKm;$('#midDistance').value=s.midKm;$('#nearOutput').textContent=s.nearKm+' km';$('#midOutput').textContent=s.midKm+' km';$('#mapResolution').value=s.nearZoom;$('#mapProfile').value=s.profile;$('#mapBuildings').checked=s.buildings;$('#mapContours').checked=s.contours;$('#mapLabels').checked=s.labels;$('#mapAdaptive').checked=s.adaptive;$('#contourInterval').value=s.interval}
function saveMapSettings(){mapSettings=normalizeMapSettings({nearKm:$('#nearDistance').value,midKm:$('#midDistance').value,nearZoom:$('#mapResolution').value,profile:$('#mapProfile').value,buildings:$('#mapBuildings').checked,contours:$('#mapContours').checked,labels:$('#mapLabels').checked,adaptive:$('#mapAdaptive').checked,interval:$('#contourInterval').value});try{H.storage.setItem('mapSettings',JSON.stringify(mapSettings))}catch{}settingsToUI();details?.setOptions(mapSettings);lastLabels=0;if(flightTrack?.forecast)drawMap($('#previewMap'),true);refreshDetailPlan().catch(e=>detailStatus(e.message))}
for(const id of ['nearDistance','midDistance','mapResolution','mapProfile','mapBuildings','mapContours','mapLabels','mapAdaptive','contourInterval'])$('#'+id).onchange=saveMapSettings;
$('#mapSettingsOpen').onclick=$('#mapSettingsFlight').onclick=()=>{$('#mapSettings').showModal()};
function detailLock(locked){detailDownloading=locked;for(const id of ['historyOpen','detailDownload','detailDelete','mapSettingsOpen','departure','arrival','swap','simulate','live','trackFile','trackClear','trackLeg','offlineCheck','offlineDelete'])$('#'+id).disabled=locked;$('#detailCancel').hidden=!locked;$('#detailProgress').hidden=!locked;}
$('#detailDownload').onclick=async()=>{try{$('#detailProgress').value=0;detailPlanGeneration++;detailLock(true);const signature=routeSignature(),plan=await currentPlan();detailStatus('Připravuji stažení detailní mapy…');if(!await load())throw Error('Základní podklady se nepodařilo připravit: '+$('#dataState').textContent);const result=await getDetailData().call('download',{plan,signature,route:flightTrack?flightTrack.name:routeA.id+' → '+routeB.id,limitMB:Number($('#downloadLimit').value)},p=>{$('#detailProgress').value=p.completed/p.total;detailStatus(`Stahuji ${p.completed}/${p.total} · ${Math.round(p.bytes/1048576)} MB`)});detailStatus('✓ Detailní mapa trasy připravena offline · '+Math.round(result.bytes/1048576)+' MB');details?.setOptions(mapSettings);navigator.storage?.persist?.().catch(()=>{})}catch(e){detailStatus(e.message==='Failed to fetch'?'Zdroj podrobných map není dostupný. Zkontroluj připojení a opakuj stažení. Uložené části zůstanou v telefonu.':e.message)}finally{detailLock(false)}};
$('#detailCancel').onclick=()=>{offline.cancel();lightController?.abort();getDetailData().cancel()};$('#detailDelete').onclick=async()=>{try{await getDetailData().call('delete');details?.setOptions(mapSettings);await refreshDetailPlan()}catch(e){detailStatus(e.message)}};
const trackURL=new URL('../../../flight-cache/imported-track',location.href);
let atmosphere,nightLayer,lightController,solar;
let skySettings={mode:'auto',theme:'auto',date:today(),time:'12:00'};
try{Object.assign(skySettings,JSON.parse(H.storage.getItem('sky')||'{}'))}catch{}
const phases={auto:'Automaticky',day:'Den',dawn:'Východ',dusk:'Západ',night:'Noc'};
const skyDialog=$('#sunPanel');
let clockKey,clockStart;
function departureTime(date,time,zone){
 const key=[date,time,zone].join('|');
 if(clockKey!==key){
   clockStart=utcFromLocal(date,time,zone);
   clockKey=key;
 }
 return clockStart;
}
function clockInfo(){
 const f=flightTrack?.forecast;
 const recorded=flightTrack&&!f&&flightTrack.timed;
 const zone=f?.zone||(recorded?'UTC':routeA.zone||'UTC');
 const date=f?.date||skySettings.date,time=f?.time||skySettings.time;
 const start=f?.startUTC??(recorded?flightTrack.points[0].time*1000:departureTime(date,time,zone));
 const duration=flightTrack?.duration??G.distance(routeA,routeB)*3600/820;
 return {zone,date,time,recorded,start,ms:active&&live?Date.now():start+(active?t*duration*1000:0)};
}
let solarKey='';
function refreshSky(){
 const info=clockInfo(), p=active?position:routeA;
 const key=[info.ms,p.lat,p.lon,p.alt,skySettings.mode].join('|');
 if(key!==solarKey){solarKey=key;solar=sunPosition(info.ms,p,skySettings.mode)}
 const dark=skySettings.theme==='dark'||(skySettings.theme==='auto'&&solar.above<2);
 document.body.classList.toggle('night',dark);
 $('#labels').hidden=skySettings.cleanView===true;
 const icon=solar.above<-9?'☾':'☀';
 $('#skyOpen').textContent=icon;
 const time=new Intl.DateTimeFormat('cs-CZ',{timeZone:info.zone,hour:'2-digit',minute:'2-digit'}).format(info.ms);
 $('#skyBadge').textContent=icon+' '+(skySettings.mode==='auto'?solar.phase+' · '+time:phases[skySettings.mode]+' · ukázka');
 $('#skyFlight').textContent=icon+' Obloha';
 $('#skyReadout').textContent=solar.phase+' · '+Math.round(solar.azimuth)+'° · '+(solar.above>0?'+':'')+Math.abs(solar.above).toFixed(1).replace('.',',')+'° '+(solar.above>=0?'nad':'pod')+' obzorem';
 $('#skyZone').textContent='Časové pásmo · '+info.zone+' · '+time;
 if(skyDialog.open){
   $('#sunExplain').textContent=skySettings.mode==='auto'?
    (active&&live?'Slunce podle aktuálního času a polohy GPS.':info.recorded?'Čas a poloha podle importovaného záznamu.':'Slunce podle odletu, polohy a výšky v simulaci.'):
    'Ukázka osvětlení při zvolené denní době. Časová osa letu se nemění.';
   $('#aimSun').hidden=!active||!renderer||solar.above<-1||(live&&(!lastFix||!headingKnown||lastFix.altMissing));
   for(const b of skyDialog.querySelectorAll('[data-light]'))b.setAttribute('aria-pressed',String(b.dataset.light===skySettings.mode));
 }
}
function persistSky(){
 try{H.storage.setItem('sky',JSON.stringify(skySettings))}catch{}
 mapDrawSignature='';refreshSky();
}
function openSky(){
 const info=clockInfo();
 $('#sunInputs').hidden=!!(active&&live||info.recorded);
 $('#skyDate').value=info.date;$('#skyTime').value=info.time;
 $('#themeMode').value=skySettings.theme;
 $('#showPlaces').checked=!skySettings.cleanView;
 $('#skyValidation').textContent='';
 skyDialog.showModal();refreshSky();
}
$('#skyOpen').onclick=$('#skyBadge').onclick=$('#skyFlight').onclick=openSky;
for(const b of skyDialog.querySelectorAll('[data-light]'))b.onclick=()=>{skySettings.mode=b.dataset.light;persistSky()};
$('#showPlaces').onchange=e=>{skySettings.cleanView=!e.target.checked;persistSky()};
$('#themeMode').onchange=e=>{skySettings.theme=e.target.value;persistSky()};
async function acceptClock(){
 if(!$('#sunInputs').hidden){
   const date=$('#skyDate').value,time=$('#skyTime').value;
   try{
     if(!date||!time)throw Error('Zadej datum i čas.');
     const startUTC=utcFromLocal(date,time,clockInfo().zone);
     const f=flightTrack?.forecast;
     if(f){
       if(f.dates.some(d=>d>=date))throw Error('Zadej datum po vybraných záznamech, nebo změň výběr letu.');
       const updated={...flightTrack,forecast:{...f,date,time,startUTC}};
       const store=await caches.open('letadlo-tracks-v1');
       await store.put(trackURL,new Response(JSON.stringify(updated)));
       flightTrack=updated;trackBanner(updated.forecast);
     }else Object.assign(skySettings,{date,time});
   }catch(e){$('#skyValidation').textContent=e.message;return false}
 }
 persistSky();skyDialog.close();return true;
}
$('#skyDone').onclick=acceptClock;
$('#aimSun').onclick=async()=>{
 if(!await acceptClock())return;
 const delta=((solar.azimuth-course+540)%360)-180;
 side=delta>=0?'right':'left';
 document.querySelector('[data-side='+side+']').click();
 yaw=delta-(side==='right'?90:-90);
 pitch=G.clamp(solar.elevation+1,-85,40);
 if(Math.abs(yaw)>26||pitch>23)$('#cabin').checked=false;
 head=1;$('#head').value=1;zoom=1.6;
 setView('window');updateHUD();
};
skyDialog.addEventListener('cancel',e=>{if(parent===window){e.preventDefault();skyDialog.close()}});

const historyURL=new URL('../../../flight-cache/flight-history-v1',location.href);
let trackGeneration=0;
function trackBanner(f){
 $('#historyTitle').textContent=f?flightTrack.name:'Vybrat let';
 $('#historySubtitle').textContent=f?(f.direct?'Přímá · ':'Odhad · ')+displayDate(f.date)+' · upravit výběr':'Podle čísla letu nebo letišť · historie ADS-B';
 $('#trackClear').hidden=!flightTrack;
 $('#trackLegControl').hidden=!flightTrack?.legs;
 $('.route-fields').hidden=!!flightTrack;
 $('#trackLeg').replaceChildren();
 $('#routeDescription').textContent=f?.direct?'Přímá trasa bez historie.':f?'Odhad ze zvolených letů ('+f.dates.length+'). Simulovaná rychlost a výška. Detailní mapa: '+({both:'obě strany',left:'levá strana',right:'pravá strana'})[f.side]+'.':flightTrack?'Přehrávání importované dráhy. Čas, poloha a dostupná výška pocházejí ze záznamu.':'Simulace přímé trasy mezi letišti.';
}
async function useTrack(track,persist=true){
 const gen=++trackGeneration,f=track.forecast;
 const bytes=new TextEncoder().encode(JSON.stringify(f?[f.paths,f.side]:track.points));
 const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,24);
 if(gen!==trackGeneration)return;
 if(persist){
   const cache=await caches.open('letadlo-tracks-v1');
   await cache.put(trackURL,new Response(JSON.stringify(track)));
 }
 if(gen!==trackGeneration)return;
 flightTrack=track;trackHash=hash;ready=false;
 if(f){
   includeAirport(f.from);includeAirport(f.to);
   $('#departure').value=f.from;$('#arrival').value=f.to;
   routeA=airports.find(a=>a.id===f.from);routeB=airports.find(a=>a.id===f.to);
 }
 trackBanner(f);
 if(track.legs)track.legs.forEach((leg,i)=>{
   const o=document.createElement('option');o.value=i;
   o.textContent=(i+1)+'. '+(leg.timed?new Date(leg.points[0].time*1000).toLocaleString('cs'):leg.name)+' · '+Math.round(leg.distance)+' km';
   $('#trackLeg').append(o);
 });
 $('#trackLeg').value=track.legIndex||0;
 $('#trackState').textContent=track.name+' · '+Math.round(track.distance)+' km · '+(f?.direct?'přímá trasa':f?'vybraná stopa z '+displayDate(f.reference):track.points.length+' bodů · '+track.source);
 await checkRoute();
 if(gen===trackGeneration)refreshDetailPlan().catch(e=>detailStatus(e.message));
}
function clearTrack(){
 if(!flightTrack)return;
 trackGeneration++;flightTrack=null;ready=false;trackHash='direct';
 trackBanner(null);$('#trackFile').value='';
 $('#trackState').textContent='GPX, KML, GeoJSON nebo ADS-B/readsb JSON či JSON.gz.';
 caches.open('letadlo-tracks-v1').then(c=>c.delete(trackURL)).catch(()=>{});
 updateRoute();
}
setupPlanner({
 airports,historyURL,currentPair:()=>({from:routeA.id,to:routeB.id}),getTrack:()=>flightTrack,getSettings:()=>mapSettings,makePlan,
 async apply(track,download){
   skySettings.mode='auto';
   await useTrack(track);persistSky();
   if(download==='simulate'){requestAnimationFrame(()=>start(false));return}
   if(download){
     $('#detailDownload').click();
     requestAnimationFrame(()=>$('.detail-card').scrollIntoView({block:'center'}));
   }else requestAnimationFrame(()=>$('#historyOpen').scrollIntoView({block:'center'}));
 }
});
$('#trackLeg').onchange=async()=>{try{const i=Number($('#trackLeg').value),legs=flightTrack.legs;await useTrack({...legs[i],legs,legIndex:i})}catch(e){$('#trackState').textContent=e.message}};
$('#trackFile').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{await useTrack(await importTrack(f))}catch(e){$('#trackState').textContent='Záznam nelze načíst: '+e.message}};$('#trackClear').onclick=clearTrack;
function initializeHome(){settingsToUI();updateRoute();if(!trackRestoreStarted){trackRestoreStarted=true;caches.open('letadlo-tracks-v1').then(c=>c.match(trackURL)).then(async r=>{if(r&&!trackGeneration)await useTrack(await r.json(),false)}).catch(e=>{$('#trackState').textContent='Uložený záznam nelze načíst: '+e.message})}}
document.addEventListener('visibilitychange',()=>{if(document.hidden){pause();pointers.clear();gesture=null}});window.addEventListener('resize',()=>{drawMap($('#previewMap'),true);mapDrawSignature='';lastLabels=0});H.register({start(){initializeHome()},pause,stop(){setImmersive(false);offline.cancel();lightController?.abort();detailData?.cancel();details?.dispose();details=null;sessionGeneration++;active=false;pause();cancelAnimationFrame(raf);pointers.clear();for(const d of document.querySelectorAll('dialog[open]'))d.close()},dialogs:{help:()=>$('#help').showModal()}});if(parent===window){initializeHome()}
