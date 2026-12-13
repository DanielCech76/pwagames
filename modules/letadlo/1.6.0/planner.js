import {sameRoute,lookup,estimate,flightId,historyEntry,displayDate,today} from './history.js';
import {examples,suggestions,resolveNumber,searchArchive,selectFlights,utcFromLocal,directEstimate} from './flight-search.js';
import {importTrack} from './tracks.js';
import {drawPlan,colors} from './planning-map.js';

const $=id=>document.getElementById(id);
const button=(name,action)=>{
  const el=document.createElement('button');
  el.type='button'; el.textContent=name; el.onclick=action; return el;
};
const distance=track=>Math.round(track.distance).toLocaleString('cs-CZ')+' km';
const title={form:'Příprava letu',estimate:'Odhadovaná trasa',compare:'Porovnat stopy',offline:'Mapa offline'};

export function setupPlanner({airports,getTrack,historyURL,getSettings,makePlan,apply,currentPair}){
  const dialog=$('planner'),form=$('planForm'),next=$('planNext'),error=$('planError');
  let imports=[],matches=[],track,screen='form',selected=-1,focus='all',plan,generation=0,busy=false;
  let mode='number',request,route,online=[];
  const cache=()=>caches.open('letadlo-tracks-v1');
  const archiveURL=new URL('search-results-v1',historyURL);
  const airport=id=>airports.find(a=>a.id===id);
  const chosen=()=>matches.filter((r,i)=>$('flightList').children[i].querySelector('input').checked);
  const number=()=>mode==='number'?flightId($('flightNumber').value):'';
  const query=()=>({number:number(),from:$('historyFrom').value.trim().toUpperCase(),to:$('historyTo').value.trim().toUpperCase(),date:$('flightDate').value});
  const message=e=>{error.textContent=e.message||String(e)};
  const save=async rows=>{await (await cache()).put(historyURL,new Response(JSON.stringify(rows)));imports=rows};
  const stored=async url=>{const r=await (await cache()).match(url);return r?await r.json():[]};
  const local=q=>selectFlights(q,[...lookup(q,imports),...online]);
  function resetResults(){
    request?.abort();request=null;route=null;matches=[];
    $('customRecords').replaceChildren();$('flightList').replaceChildren();next.disabled=true;error.textContent='';
    $('planHint').textContent='';$('flightPair').hidden=true;$('directInstead').hidden=true;
    $('searchNow').textContent='Najít předchozí lety';
    $('recordDate').max=today();
  }
  function selectMode(value){
    mode=value;resetResults();
    $('chooseRoute').hidden=mode!=='airports';$('flightField').hidden=mode!=='number';
    $('flightNumber').required=mode==='number';
    $('manualField').hidden=mode==='number';
    $('manualNumber').value='';
    $('customRecords').replaceChildren();
    $('numMode').setAttribute('aria-pressed',String(mode==='number'));
    $('airMode').setAttribute('aria-pressed',String(mode==='airports'));
    $('zone').textContent=mode==='number'?'Čas v místě odletu':'Odlet · '+(airport(query().from)?.zone||'místní čas');
    $('catalogue').hidden=mode==='airports';
    $('addHistory').open=false;
  }
  function shortcuts(){
    const links=[...examples,...imports,...online].filter((r,i,rows)=>r.number&&rows.findIndex(x=>sameRoute(x,r))===i).slice(0,8);
    $('catalogue').replaceChildren(...links.map(r=>{
      const b=button(r.number,()=>{
        $('flightNumber').value=r.number;selectMode('number');shortcuts();
        if(local({...query(),from:r.from,to:r.to}).length)present({...query(),from:r.from,to:r.to});
        else search();
      });
      b.setAttribute('aria-pressed',String(number()===r.number));return b;
    }));
  }
  function identify(q){
    route=q;
    for(const key of ['from','to']){
      const a=airport(q[key]);
      $('history'+(key==='from'?'From':'To')).value=a.id;
      $(key+'Code').textContent=a.id;$(key+'Label').textContent=a.name;
    }
    $('zone').textContent='Odlet · '+airport(q.from).zone;
    $('flightPair').hidden=false;
    $('customRecords').replaceChildren(...imports.filter(r=>sameRoute(q,r)).map(r=>
      button('Odebrat '+displayDate(r.date),async()=>{
        if(!confirm('Odebrat tento záznam z místní historie?'))return;
        try{await save(imports.filter(x=>x!==r));present(q)}catch(e){message(e)}
      })
    ));
  }
  function present(q,selection,status=''){
    resetResults();identify(q);
    matches=local(q);
    const sameNumber=matches.some(r=>!r.remote||r.exact);
    const hint=!matches.length?'Žádná použitelná stopa. Zkus jiné datum nebo přímou trasu.':
      !sameNumber?(q.number?'Číslo nepotvrzeno. ':'')+'Zobrazuji lety mezi stejnými letišti.':
      'Vyber předchozí lety pro odhad.';
    $('planHint').textContent=[status,hint,matches.length===1?'Pouze jedna stopa.':''].filter(Boolean).join(' ');
    $('directInstead').hidden=!!matches.length;
    for(const row of matches){
      const label=document.createElement('label'),box=document.createElement('input');
      const date=document.createElement('b'),info=document.createElement('small');
      box.type='checkbox';box.checked=!selection||selection.includes(row.date);
      box.onchange=()=>{next.disabled=!chosen().length};
      date.textContent=displayDate(row.date);
      info.textContent=(row.custom?'Vlastní':row.observed||row.reg||'ADS-B')+' · '+distance(row.track)+(row.gaps?' · mezery':'');
      label.className='flight-row';label.append(box,date,info);$('flightList').append(label);
    }
    next.disabled=!chosen().length;
  }
  async function search(){
    if(request){resetResults();return}
    resetResults();
    const q=query(),controller=new AbortController();request=controller;
    $('searchNow').textContent='Zrušit hledání';
    const known=[...examples,...online,...imports].find(r=>r.number===q.number);
    try{
      if(mode==='number'){
        $('planHint').textContent='Hledám letiště podle čísla letu…';
        const flight=known||await resolveNumber(q.number,airports,controller.signal);
        if(request!==controller)return;
        Object.assign(q,{from:flight.from,to:flight.to,call:flight.call});
      }
      const a=airport(q.from),b=airport(q.to);
      if(!a||!b||a===b)throw Error('Zadej dvě různá letiště pomocí třípísmenných kódů.');
      identify(q);
      $('planHint').textContent='Hledám v archivu za posledních 7 dní před odletem nebo dneškem…';
      const rows=await searchArchive(q,a,b,controller.signal);
      if(request!==controller)return;
      online=[...rows,...online].filter((r,i,list)=>list.findIndex(x=>sameRoute(x,r)&&x.date===r.date&&x.exact===r.exact)===i).slice(0,100);
      let status=rows.length?'Archiv ADS-B.':'Archiv nemá nové záznamy.';
      try{await (await cache()).put(archiveURL,new Response(JSON.stringify(online)))}
      catch{status+=' Uložení na zařízení se nezdařilo.'}
      if(request!==controller)return;
      shortcuts();present(q,undefined,status);
    }catch(e){
      if(request!==controller)return;
      if(route)present(q,undefined,e.message+' Používám místní data.');
      else{resetResults();message(e)}
    }finally{
      if(request===controller)request=null;
      $('searchNow').textContent=request?'Zrušit hledání':'Najít předchozí lety';
    }
  }
  $('numMode').onclick=()=>{selectMode('number');shortcuts()};
  $('airMode').onclick=()=>{
    const typed=number();
    selectMode('airports');$('manualNumber').value=typed;
  };
  $('searchHistory').onsubmit=e=>{e.preventDefault();search()};
  $('flightNumber').oninput=()=>{resetResults();shortcuts();$('zone').textContent='Čas v místě odletu'};
  $('flightDate').oninput=()=>{
    const known=route;
    resetResults();
    if(known&&$('flightDate').value)present({...known,date:$('flightDate').value},undefined,'Místní historie.');
  };
  $('reversePair').onclick=()=>{
    const q=query();$('historyFrom').value=q.to;$('historyTo').value=q.from;selectMode('airports');
  };
  for(const id of ['historyFrom','historyTo']){
    const el=$(id);
    function options(){
      $(id+'List').replaceChildren(...suggestions(airports,el.value).map(a=>new Option(a.name+' · '+a.country,a.id)));
    }
    el.onfocus=()=>{el.select();options()};
    el.oninput=()=>{resetResults();options();$('zone').textContent='Odlet · '+(airport(query().from)?.zone||'místní čas')};
  }
  function parameters(){
    if(!route||!$('takeoffTime').reportValidity())throw Error('Vyber trasu a čas odletu.');
    const zone=airport(route.from).zone;
    const time=$('takeoffTime').value;
    return {...route,time,zone,startUTC:utcFromLocal(route.date,time,zone)};
  }
  $('directInstead').onclick=()=>{
    try{
      const q=parameters();track=directEstimate(q,airport(q.from),airport(q.to),globalThis.FlightGeo);
      focus='all';show('estimate');
    }catch(e){message(e)}
  };
  $('historyFile').onchange=async e=>{
    const f=e.target.files[0];if(!f||busy)return;
    const q=query(),date=$('recordDate').value;
    if(mode==='airports')q.number=flightId($('manualNumber').value);
    e.target.value='';error.textContent='';busy=true;form.inert=true;next.disabled=true;
    try{
      if(mode==='number'&&!route)throw Error('Nejdřív vyhledej let. Pro ruční přiřazení čísla k letištím otevři kartu Letiště.');
      if(!$('flightDate').value)throw Error('Zadej datum plánovaného odletu.');
      const row=historyEntry(await importTrack(f),q,date,airports);
      if(lookup(q,imports).some(r=>r.date===date)||imports.some(r=>sameRoute(r,q)&&r.date===date))throw Error('Tento let už je pro vybraný den uložen.');
      if(imports.length>=50)throw Error('V místní historii je 50 záznamů. Nejdřív některý odeber.');
      await save([row,...imports]);
      $('flightNumber').value=q.number;selectMode('number');shortcuts();present(q);$('addHistory').open=false;
    }catch(e){message(e)}finally{busy=false;form.inert=false;next.disabled=!chosen().length}
  };
  function render() {
    if(!dialog.open || screen==='form')return;
    drawPlan($('historyMap'),track,{mode:screen,focus,plan,selected,nearKm:getSettings().nearKm});
    for(const b of dialog.querySelectorAll('[data-focus]'))b.setAttribute('aria-pressed',String(b.dataset.focus===focus));
  }
  new ResizeObserver(render).observe($('historyMap'));
  for(const b of dialog.querySelectorAll('[data-focus]'))b.onclick=()=>{focus=b.dataset.focus;render()};
  for(const b of dialog.querySelectorAll('[data-window]'))b.onclick=()=>{
    track.forecast.side=b.dataset.window;show('offline');
  };
  function compare() {
    const legends=$('planLegends');
    legends.replaceChildren(...track.forecast.dates.map((date,i)=>{
      const b=button(displayDate(date).replace(/\s*\d{4}$/,''),()=>{
        selected=selected===i?-1:i;compare();render();
      });
      b.className='legend-row';
      const mark=document.createElement('i');mark.style.background=colors[i];b.prepend(mark);
      b.setAttribute('aria-pressed',String(i===selected)); return b;
    }));
    $('planInfo').textContent=selected<0?'Klepni na datum pro zvýraznění stopy. Detaily uvidíš ve výřezu odletu a příletu.':
      displayDate(track.forecast.dates[selected])+' · '+distance(chosen()[selected].track)+' · klepnutím znovu zobrazíš všechny.';
  }
  async function offline(id) {
    const f=track.forecast, s=getSettings();
    for(const b of dialog.querySelectorAll('[data-window]')) b.setAttribute('aria-pressed',String(b.dataset.window===f.side));
    plan=null;next.disabled=true;
    $('planInfo').textContent='Počítám oblast a velikost podkladů…';
    try {
      const ready=await makePlan(f,s);
      if(id!==generation)return;
      plan=ready;next.disabled=false;
      const mb=Math.ceil(plan.estimate/1048576), limit=+$('downloadLimit').value;
      $('planInfo').textContent='Detail do '+s.nearKm+' km · okolí do '+s.midKm+' km · dál základní mapa. Odhad '+mb+' MB, limit '+limit+' MB.';
      if(mb>limit)$('planNotice').textContent='Odhad překračuje limit. Uprav dosah nebo limit v nastavení mapy.';
      render();
    } catch(e) {if(id===generation)message(e)}
  }
  function show(view) {
    const id=++generation;
    screen=view;
    const isForm=view==='form';
    error.textContent='';$('planTitle').textContent=title[view];$('planBack').disabled=isForm;
    form.hidden=!isForm;
    for(const key of ['planView','planControls','planSummary'])$(key).hidden=isForm;
    $('planLegends').hidden=view!=='compare';
    $('offlineOptions').hidden=view!=='offline';
    $('actions').replaceChildren();$('planNotice').textContent='';
    next.disabled=false;dialog.scrollTop=0;
    if(isForm){
      next.textContent='Vypočítat odhad'; next.disabled=!chosen().length;return;
    }
    const f=track.forecast;
    $('planSummary').firstElementChild.textContent=track.name;
    $('planSummary').lastElementChild.textContent=distance(track);
    next.textContent=view==='offline'?'Použít a stáhnout balíček':'Použít odhad';
    if(view==='compare')compare();
    if(view==='estimate'){
      const count=f.dates.length;
      $('planInfo').textContent=(count===1?'Jediný podklad · ':count+' '+(count===5?'letů':'lety')+' · vybraná stopa z ')+displayDate(f.reference)+'. Skutečný let se může lišit.'+(f.gaps?' Některé stopy mají mezery.':'');
      if(f.divergent.length){
        $('planNotice').textContent='Výrazně jiná trasa ('+f.divergent.map(displayDate).join(', ')+') rozšiřuje oblast ke stažení.';
      }
      if(f.direct)$('planInfo').textContent='Přímá trasa mezi letišti bez historických dat.';
      else if(f.byPair&&f.number)$('planInfo').textContent+=' Podle letišť, číslo letu nebylo ověřeno.';
      if(count>1)$('actions').append(button('Porovnat stopy',()=>show('compare')));
      $('actions').append(button('Mapa offline',()=>show('offline')));
      $('actions').append(button('Simulace',()=>commit('simulate')));
    }
    if(view==='offline'){
      $('actions').append(button('Mapa a výkon',()=>{next.disabled=true;$('mapSettings').showModal()}),button('Jen použít odhad',()=>commit(false)));
      offline(id);
    }
    render();
  }
  $('mapSettings').addEventListener('close',()=>{if(dialog.open&&screen==='offline')show('offline')});
  $('planBack').onclick=()=>show(screen==='estimate'?'form':'estimate');
  dialog.addEventListener('close',()=>{generation++;request?.abort();request=null});
  dialog.addEventListener('cancel',e=>{
    if(parent===window){e.preventDefault();if(screen==='form')dialog.close();else $('planBack').click()}
  });
  async function commit(download) {
    if(busy)return;
    busy=true;next.disabled=true;
    try{await apply(track,download);dialog.close()}
    catch(e){message(e)}finally{busy=false;next.disabled=false}
  }
  next.onclick=()=>{
    if(screen!=='form')return commit(screen==='offline');
    try{
      focus='all';selected=-1;
      const prior=getTrack()?.forecast,q=parameters(),rows=chosen();
      q.byPair=rows.every(r=>r.remote&&!r.exact);
      track=estimate(q,rows,prior&&sameRoute(prior,q)?prior.side:'both');
      if(!q.number||q.byPair)track.name=q.from+' → '+q.to;
      show('estimate');
    }catch(e){message(e)}
  };

  $('historyOpen').onclick=async()=>{
    if(busy)return;
    const old=getTrack()?.forecast;
    const pair=old||currentPair();
    $('flightNumber').value=old?.number||'FR1529';
    $('flightDate').value=old?.date||(today()<='2026-12-26'?'2026-12-26':today());
    $('takeoffTime').value=old?.time||'18:10';
    $('historyFrom').value=pair.from;$('historyTo').value=pair.to;
    $('recordDate').value='';$('addHistory').open=false;
    selectMode(old&&!old.number?'airports':'number');show('form');dialog.showModal();form.scrollTop=0;form.inert=true;
    const id=++generation;
    try{
      [imports,online]=await Promise.all([stored(historyURL),stored(archiveURL)]);
      if(id!==generation)return;
      shortcuts();
      const q=old?{number:old.number,from:old.from,to:old.to,date:old.date,call:old.call}:{...examples[0],date:$('flightDate').value};
      present(q,old?.direct?undefined:old?.dates,'Místní historie.');
    }catch(e){shortcuts();message(e)}finally{form.inert=false}
  };
}
