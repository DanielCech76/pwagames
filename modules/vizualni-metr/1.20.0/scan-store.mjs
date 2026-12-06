const databaseName='vizualni-metr-scan-v1';
const storeName='draft';
const stateKey='state';

export function createScanStore(factory=()=>indexedDB) {
  let opening;
  function database() {
    return opening??=new Promise((resolve,reject)=>{
      const request=factory().open(databaseName,1);
      request.onupgradeneeded=()=>request.result.createObjectStore(storeName);
      request.onsuccess=()=>{
        request.result.onversionchange=()=>{
          request.result.close();
          opening=undefined;
        };
        resolve(request.result);
      };
      request.onerror=()=>reject(request.error);
    }).catch(error=>{opening=undefined;throw error;});
  }
  async function transaction(mode,work) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(storeName,mode);
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error??new Error('Uložení průjezdu bylo přerušeno.'));
      work(tx.objectStore(storeName),value=>{result=value;});
    });
  }
  return {
    state() {
      return transaction('readonly',(store,done)=>{
        const request=store.get(stateKey);
        request.onsuccess=()=>done(request.result);
      });
    },
    load(id) {
      return transaction('readonly',(store,done)=>{
        const state=store.get(stateKey), rows=store.getAll();
        rows.onsuccess=()=>{
          if (state.result?.id===id) done({state:state.result,
            frames:rows.result.filter(row=>Number.isInteger(row?.index)).sort((a,b)=>a.index-b.index),
            tracks:rows.result.filter(row=>row?.kind==='track'),
            checkpoint:rows.result.find(row=>row?.fusion),
            photo:rows.result.find(row=>row?.kind==='photo')?.value,
            detail:rows.result.find(row=>row?.kind==='detail')?.value,
            detailImages:rows.result.filter(row=>row?.kind==='detail-image'),
            result:rows.result.find(row=>row?.kind==='result')?.value,
            video:rows.result.find(row=>row?.kind==='video')?.value});
        };
      });
    },
    write(id,state,entries=[]) {
      return transaction('readwrite',(store,done)=>{
        const request=store.get(stateKey);
        request.onsuccess=()=>{
          if (request.result?request.result.id!==id:!state) {
            done(false);
            return;
          }
          for (const [key,value] of entries) {
            if (value===undefined) store.delete(key);
            else store.put(value,key);
          }
          if (state) store.put(state,stateKey);
          done(true);
        };
      });
    },
    discard(id) {
      return transaction('readwrite',(store,done)=>{
        const request=store.get(stateKey);
        request.onsuccess=()=>{
          const matches=request.result?.id===id;
          if (matches) store.clear();
          done(matches);
        };
      });
    }
  };
}

export function storeScanImage(canvas) {
  return new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Záběr se nepodařilo uložit.')),'image/png');
  });
}

export async function restoreScanImage(blob) {
  const bitmap=await createImageBitmap(blob);
  try {
    const canvas=document.createElement('canvas');
    canvas.width=bitmap.width;
    canvas.height=bitmap.height;
    canvas.getContext('2d').drawImage(bitmap,0,0);
    return canvas;
  } finally {bitmap.close();}
}
