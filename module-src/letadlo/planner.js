import {routes, sameRoute, lookup, estimate, flightId, validId, historyEntry, displayDate, today} from './history.js';
import {importTrack} from './tracks.js';
import {drawPlan, colors} from './planning-map.js';

const $=id=>document.getElementById(id);
const button=(name,action)=>{
  const el=document.createElement('button');
  el.type='button'; el.textContent=name; el.onclick=action; return el;
};
const distance=track=>Math.round(track.distance).toLocaleString('cs-CZ')+' km';
const title={form:'Příprava letu',estimate:'Odhadovaná trasa',compare:'Porovnat stopy',offline:'Mapa offline'};

export function setupPlanner({airports, getTrack, historyURL, getSettings, makePlan, apply}) {
  const dialog=$('planner'), form=$('planForm'), next=$('planNext'), error=$('planError');
  let imports=[], matches=[], track, screen='form', selected=-1, focus='all', plan, generation=0, busy=false;
  const customCache=()=>caches.open('letadlo-tracks-v1');
  const airport=id=>airports.find(a=>a.id===id);
  const number=()=>flightId($('flightNumber').value);
  const query=()=>({number:number(),date:$('flightDate').value,from:$('historyFrom').value,to:$('historyTo').value});
  const chosen=()=>matches.filter((r,i)=>$('flightList').children[i].querySelector('input').checked);
  const message=e=>{error.textContent=e?.message||String(e)};
  const available=()=>[...routes,...imports].filter((r,i,rows)=>rows.findIndex(x=>sameRoute(x,r))===i);
  for (const id of ['historyFrom','historyTo']) for(const a of airports)
    $(id).add(new Option(a.id+' · '+a.name,a.id));

  async function save(rows) {
    const cache=await customCache();
    await cache.put(historyURL,new Response(JSON.stringify(rows)));
    imports=rows;
  }
  function resetResults() {
    matches=[]; $('flightList').replaceChildren(); next.disabled=true;error.textContent='';
    $('planHint').textContent='Hledání v místním katalogu a vlastních záznamech funguje i offline.';
  }
  function updateRoute(preferred) {
    resetResults();
    const list=available(), value=number(), fixed=routes.find(r=>r.number===value);
    const route=preferred||list.find(r=>r.number===value);
    if(route) {
      $('historyFrom').value=route.from;
      $('historyTo').value=route.to;
    }
    $('chooseRoute').hidden=!!fixed;
    $('flightPair').hidden=!fixed;
    if(fixed) for(const key of ['from','to']) {
      $(key+'Code').textContent=fixed[key];
      $(key+'Label').textContent=airport(fixed[key]).name;
    }
    $('catalogue').replaceChildren(...list.map(r=>{
      const b=button(r.number+' · '+r.from+' → '+r.to,()=>{
        $('flightNumber').value=r.number; updateRoute(r); search();
      });
      b.setAttribute('aria-pressed',String(sameRoute(r,query())));
      return b;
    }));
    $('customRecords').replaceChildren(...imports.filter(r=>sameRoute(r,query())).map(r=>{
      const b=button('Odebrat '+displayDate(r.date),async()=>{
        if(!confirm('Odebrat tento záznam z místní historie?'))return;
        try{await save(imports.filter(x=>x!==r));updateRoute(query());search()}catch(e){message(e)}
      });
      return b;
    }));
    if(!fixed && value) $('planHint').textContent='Pro další čísla letů vyber letiště a přidej vlastní záznam.';
  }
  function search(selection) {
    resetResults();
    const q=query();
    try {
      if(!validId(q.number))throw Error('Zadej číslo letu, například FR1529.');
      if(q.from===q.to)throw Error('Vyber dvě různá letiště.');
      matches=lookup(q,imports);
      if(!matches.length){
        $('planHint').textContent='Pro '+q.number+' · '+q.from+' → '+q.to+' nemáme před tímto datem žádnou stopu. Změň datum nebo přidej záznam.';
        return;
      }
      $('planHint').textContent=matches.length===1?'Pouze jedna stopa. Odchylky trasy nelze porovnat.':'Vyber lety pro odhad trasy.';
      for(const row of matches) {
        const label=document.createElement('label'), box=document.createElement('input');
        const date=document.createElement('b'), info=document.createElement('small');
        box.type='checkbox';box.checked=!selection||selection.includes(row.date);
        box.onchange=()=>{next.disabled=!chosen().length};
        date.textContent=displayDate(row.date);
        info.textContent=(row.custom?'Vlastní':row.reg)+' · '+distance(row.track)+(row.gaps?' · mezery':'');
        label.className='flight-row';label.append(box,date,info);$('flightList').append(label);
      }
      next.disabled=!chosen().length;
    } catch(e){message(e)}
  }
  $('searchHistory').onsubmit=e=>{e.preventDefault();search()};
  $('flightNumber').oninput=()=>updateRoute();
  $('flightDate').oninput=resetResults;
  $('historyFrom').onchange=$('historyTo').onchange=()=>updateRoute(query());
  $('historyFile').onchange=async e=>{
    const f=e.target.files[0]; if(!f || busy)return;
    const q=query(), date=$('recordDate').value;
    e.target.value='';error.textContent='';busy=true;form.inert=true;next.disabled=true;
    try {
      const row=historyEntry(await importTrack(f),q,date,airports);
      if(lookup(q,imports).some(r=>r.date===date) || imports.some(r=>sameRoute(r,q)&&r.date===date))
        throw Error('Tento let už je pro vybraný den uložen.');
      if(imports.length>=50)throw Error('V místní historii je 50 záznamů. Nejdřív některý odeber.');
      await save([row,...imports]);
      updateRoute(q);search();$('addHistory').open=false;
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
      if(count>1)$('actions').append(button('Porovnat stopy',()=>show('compare')));
      $('actions').append(button('Mapa offline',()=>show('offline')));
    }
    if(view==='offline'){
      $('actions').append(button('Mapa a výkon',()=>{next.disabled=true;$('mapSettings').showModal()}),button('Jen použít odhad',()=>commit(false)));
      offline(id);
    }
    render();
  }
  $('mapSettings').addEventListener('close',()=>{if(dialog.open&&screen==='offline')show('offline')});
  $('planBack').onclick=()=>show(screen==='estimate'?'form':'estimate');
  dialog.addEventListener('close',()=>{generation++});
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
      const prior=getTrack()?.forecast;
      track=estimate(query(),chosen(),prior&&sameRoute(prior,query())?prior.side:'both');
      show('estimate');
    }catch(e){message(e)}
  };
  $('historyOpen').onclick=async()=>{
    if(busy)return;
    const old=getTrack()?.forecast;
    $('flightNumber').value=old?.number||routes[0].number;
    $('flightDate').value=old?.date||(today()<='2026-12-26'?'2026-12-26':today());
    $('historyFrom').value=old?.from||'BTS';$('historyTo').value=old?.to||'MLA';
    $('recordDate').max=today();$('recordDate').value='';$('addHistory').open=false;
    resetResults();show('form');dialog.showModal();form.scrollTop=0;form.inert=true;
    const request=++generation;
    try {
      const response=await (await customCache()).match(historyURL);
      const rows=response?await response.json():[];
      if(request!==generation)return;
      imports=rows;updateRoute(old);search(old?.dates);
    } catch(e){updateRoute(old);search();message('Místní historii se nepodařilo přečíst. '+e.message)}finally{form.inert=false}
  };
}
