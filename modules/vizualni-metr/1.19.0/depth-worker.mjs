import { reconstructDetail } from './scan-detail.mjs';
import { MODEL, RUNTIME_VERSION } from './depth-config.mjs';
import { checkedInference } from './camera-model.mjs';
import { aidScanViews, reconstructScan } from './scan-geometry.mjs';
import { createScanFusion } from './scan-fusion.mjs';

const CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + RUNTIME_VERSION + '/dist/';
const CACHE = 'vizualni-metr-da3-v1';
const ASSETS = [CDN + 'ort.webgpu.bundle.min.mjs', CDN + 'ort-wasm-simd-threaded.jsep.mjs',
  CDN + 'ort-wasm-simd-threaded.jsep.wasm', MODEL];
const MEAN = [.485, .456, .406];
const STD = [.229, .224, .225];

let runtime;
let session;
let backend;

function progress(message, portion) {
  self.postMessage({ type: 'progress', message, portion });
}

async function download(url, index) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.blob();
  const response = await fetch(url);
  if (!response.ok || response.type === 'opaque') throw new Error('Stažení modelu nebo knihovny selhalo.');
  const copy = response.clone();
  const reader = response.body?.getReader();
  if (!reader) {
    const blob = await response.blob();
    await cache.put(url, copy).catch(() => {});
    return blob;
  }
  const total = Number(response.headers.get('Content-Length'));
  const chunks = [];
  let size = 0;
  let lastPercent = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    const percent = total > 0 ? Math.min(100, Math.round(size / total * 100)) : null;
    if (percent !== lastPercent) {
      progress('Stahuji soubory pro DA3 (' + (index + 1) + '/' + ASSETS.length + ')',
        percent == null ? null : (index + percent / 100) / ASSETS.length);
      lastPercent = percent;
    }
  }
  await cache.put(url, copy).catch(() => {});
  return new Blob(chunks);
}

async function openSession() {
  const [script, wasmScript, wasm, weights] = await (async () => {
    const data = [];
    for (const [index, url] of ASSETS.entries()) {
      progress('Připravuji soubory pro DA3 (' + (index + 1) + '/' + ASSETS.length + ')', index / ASSETS.length);
      data.push(await download(url, index));
    }
    return data;
  })();
  progress('Načítám hloubkový model…');
  const jsUrl = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
  const imports = [
    URL.createObjectURL(new Blob([wasmScript], { type: 'text/javascript' })),
    URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))
  ];
  try {
    runtime = await import(jsUrl);
    runtime.env.wasm.numThreads = 1;
    runtime.env.wasm.wasmPaths = { mjs: imports[0], wasm: imports[1] };
    const weightsBuffer = await weights.arrayBuffer();
    if (await navigator.gpu?.requestAdapter().catch(() => null)) {
      try {
        session = await runtime.InferenceSession.create(weightsBuffer.slice(0), { executionProviders: ['webgpu', 'wasm'] });
        backend = 'WebGPU / WASM';
      } catch {
        progress('WebGPU není pro model dostupné. Zkouším CPU…');
      }
    }
    if (!session) {
      session = await runtime.InferenceSession.create(weightsBuffer, { executionProviders: ['wasm'] });
      backend = 'CPU / WASM';
    }
  } finally {
    URL.revokeObjectURL(jsUrl);
    imports.forEach(URL.revokeObjectURL);
  }
}

async function analyze(frames) {
  const { width, height } = frames[0];
  const size = width * height;
  const pixels = new Float32Array(frames.length * size * 3);
  const grays = frames.map(({ data }, frame) => {
    const gray = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      for (let c = 0; c < 3; c++) pixels[(frame * 3 + c) * size + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
      gray[i] = (77 * data[i * 4] + 150 * data[i * 4 + 1] + 29 * data[i * 4 + 2]) >> 8;
    }
    return gray;
  });
  const input = new runtime.Tensor('float32', pixels, [1, frames.length, 3, height, width]);
  const start = performance.now();
  async function run() {
    const output = await session.run({ pixel_values: input }, ['predicted_depth', 'intrinsics', 'extrinsics']);
    try {
      return grays.map((gray, i) => ({
        width, height, gray, tracks:frames[i].tracks, sensor:frames[i].sensor,
        textureKey:frames[i].textureKey,
        depth: output.predicted_depth.data.slice(i * size, (i + 1) * size),
        intrinsics: output.intrinsics.data.slice(i * 9, (i + 1) * 9),
        extrinsics: output.extrinsics.data.slice(i * 12, (i + 1) * 12)
      }));
    } finally {
      Object.values(output).forEach(tensor => tensor.dispose());
    }
  }

  async function retryOnCpu(error) {
    progress(error.code === 'camera-geometry' ? error.message + ' Opakuji výpočet na CPU…' :
      'Výpočet přes WebGPU selhal. Zkouším CPU…');
    await session.release();
    session = null;
    const cache = await caches.open(CACHE);
    const hit = await cache.match(MODEL);
    const response = hit ?? await fetch(MODEL);
    if (!response.ok) throw new Error('Model není k dispozici.');
    session = await runtime.InferenceSession.create(await response.arrayBuffer(), { executionProviders: ['wasm'] });
    backend = 'CPU / WASM';
  }

  try {
    const views = await checkedInference(run, backend === 'CPU / WASM' ? null : retryOnCpu);
    return { views, ms: performance.now() - start, backend };
  } finally {
    input.dispose();
  }
}

function report(type, { views, ms, backend: provider }, preparation) {
  const buffers = views.flatMap(view => [view.gray, view.depth, view.intrinsics, view.extrinsics].map(value => value.buffer));
  self.postMessage({ type, views, ms, provider, preparation }, buffers);
}

async function analyzeFrames({frames}) {
  try {
    const start = performance.now();
    if (!session) await openSession();
    const preparation = performance.now() - start;
    progress('Počítám hloubku prvního snímku…');
    report('single', await analyze(frames.slice(0, 1)), preparation);
    if (frames.length === 3) {
      progress('Porovnávám tři záběry…');
      report('series', await analyze(frames));
    }
    self.postMessage({ type: 'done' });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message, code: error.code });
  }
}


let streaming=null;
async function scanMessage(data) {
  if (data.type==='scan-begin') {
    const started=performance.now();
    if (!session) await openSession();
    streaming={fusion:createScanFusion(data.checkpoint),preparation:performance.now()-started,first:!data.checkpoint};
    self.postMessage({type:'scan-ready'});
    return;
  }
  if (!streaming) throw new Error('Analýza průletu není připravená.');
  if (data.type==='scan-finish') {
    self.postMessage({type:'scan',model:streaming.fusion.finish()});
    self.postMessage({type:'done'});
    streaming=null;
    return;
  }
  const {frames,start}=data;
  if (streaming.first) {
    streaming.first=false;
    try {
      report('single',await analyze(frames.slice(0,1)),streaming.preparation);
    } catch {
      progress('Odhad z jedné fotky není k dispozici. Pokračuji analýzou pohybu kamery.');
    }
  }
  let issue=null;
  try {
    progress('Odhaduji změny polohy a natočení kamery…');
    const geometry=await analyze(frames);
    streaming.fusion.add(start,aidScanViews(geometry.views),reconstructScan,()=>progress('Ověřuji společné body a čistím mračno…'));
  } catch (error) {
    issue=error.message;
    streaming.fusion.add(start,[],reconstructScan);
  }
  self.postMessage({type:'scan-window',start,count:frames.length,issue,...streaming.fusion.progress(),checkpoint:streaming.fusion.checkpoint()});
}

async function detailMessage({frames,anchors,region}) {
  if (!session) await openSession();
  progress('Zarovnávám nové záběry se scénou…');
  const {views}=await analyze(frames);
  self.postMessage({type:'detail-result',detail:reconstructDetail(views,anchors,region)});
}

self.onmessage=({data})=>{
  const task=data.type==='detail-scan'?detailMessage(data):data.type?.startsWith('scan-')?scanMessage(data):analyzeFrames(data);
  void task.catch(error=>self.postMessage({type:'error',message:error.message,code:error.code}));
};
