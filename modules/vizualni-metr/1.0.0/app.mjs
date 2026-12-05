import { contain, depthPoint, meterEstimate, seriesPoint } from './geometry.mjs';

const $ = id => document.getElementById(id);
const main = $('meter');
const video = $('video');
const stage = $('scene');
const photo = $('photo');
const marks = $('marks');
const loupe = $('loupe');
const context = photo.getContext('2d');
const ink = marks.getContext('2d');
const dialog = $('info');
const host = window.ArcadeHost;
const length = new Intl.NumberFormat('cs-CZ', { maximumSignificantDigits: 2 });
const times = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const formatted = value => '≈ ' + length.format(value) + ' m';
const formatter = value => times.format(value / 1000) + ' s';
const limit = (value, min, max) => Math.min(max, Math.max(min, value));
const supportsCamera = Boolean(navigator.mediaDevices?.getUserMedia);

let stream;
let cameraRequest = 0;
let starting = false;
let captures = [];
let frame;
let captureMode = 'single';
let measureMode = 'camera';
let points = [];
let anchors = [];
let reference;
let scaling = false;
let worker;
let busy = false;
let failed = false;
let taskTime;
let single;
let series;
let drag;
let box;

function status(message = '', progress = false, portion = null) {
  $('status').textContent = message;
  $('progress').hidden = !progress;
  if (portion == null) $('progress').removeAttribute('value');
  else $('progress').value = portion;
}

function stopCamera() {
  cameraRequest++;
  starting = false;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
}

async function startCamera() {
  if (!supportsCamera || starting || stream) return;
  const request = ++cameraRequest;
  starting = true;
  status('Zapínám zadní kameru…');
  render();
  try {
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }
    });
    if (request !== cameraRequest) {
      opened.getTracks().forEach(track => track.stop());
      return;
    }
    stream = opened;
    opened.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (opened !== stream) return;
      stopCamera();
      status('Kamera byla odpojena.');
      render();
    }, { once: true });
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    if (request === cameraRequest) status();
  } catch {
    if (request === cameraRequest) {
      stopCamera();
      status('Kameru se nepodařilo otevřít. Povolte přístup nebo použijte Vybrat snímek.');
    }
  } finally {
    if (request === cameraRequest) starting = false;
    render();
  }
}

function frameFrom(source, width, height) {
  const scale = Math.min(1, 1500 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function thumbnail(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(source, 0, 0, width, height);
  return canvas;
}

function tooSimilar(first, other) {
  const preview = source => thumbnail(source, 32, 24).getContext('2d').getImageData(0, 0, 32, 24).data;
  const a = preview(first), b = preview(other);
  let delta = 0;
  for (let i = 0; i < a.length; i += 4) {
    delta += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return delta / (32 * 24 * 3) < 3;
}

function acceptFrame(image) {
  if (captures.length && (Math.abs(image.width / image.height - captures[0].width / captures[0].height) > .025 ||
    tooSimilar(captures.at(-1), image))) {
    status('Záběry se téměř neliší nebo mají jiný výřez. Posuňte telefon do strany a zachovejte orientaci.');
    return;
  }
  captures.push(image);
  if (captureMode === 'series' && captures.length < 3) {
    status();
    render();
    return;
  }
  frame = captures[0];
  stopCamera();
  infer();
}

function cancelAnalysis() {
  clearTimeout(taskTime);
  worker?.terminate();
  worker = null;
  busy = false;
}

function infer() {
  clearTimeout(taskTime);
  single = series = undefined;
  failed = false;
  busy = true;
  status('Připravuji Depth Anything 3…', true);
  render();
  try {
    worker ??= new Worker(new URL('./depth-worker.mjs', import.meta.url), { type: 'module' });
    const running = worker;
    function fail(message) {
      cancelAnalysis();
      failed = true;
      status(message);
      render();
    }
    function watchdog() {
      clearTimeout(taskTime);
      taskTime = setTimeout(() => fail('Výpočet trval příliš dlouho. Zkontrolujte připojení nebo zkuste jeden snímek.'), 120000);
    }
    watchdog();
    worker.onerror = () => fail('Hloubkový model se nepodařilo spustit.');
    worker.onmessage = ({ data }) => {
      if (running !== worker) return;
      if (data.type === 'progress') {
        watchdog();
        status(data.message, true, data.portion);
      } else if (data.type === 'single' || data.type === 'series') {
        if (data.type === 'single') single = data;
        else series = data;
        watchdog();
        render();
      } else if (data.type === 'done') {
        clearTimeout(taskTime);
        busy = false;
        status();
        render();
      } else if (data.type === 'error') {
        console.warn('Vizuální metr:', data.message);
        fail(single ? 'Sérii se nepodařilo zpracovat. K dispozici je odhad z prvního snímku.' :
          'Model se nepodařilo načíst nebo spustit. Při prvním použití je potřeba připojení.');
      }
    };
    const ratio = 322 / Math.max(frame.width, frame.height);
    const width = Math.max(28, Math.round(frame.width * ratio / 14) * 14);
    const height = Math.max(28, Math.round(frame.height * ratio / 14) * 14);
    const frames = captures.map(image => ({ width, height,
      data: thumbnail(image, width, height).getContext('2d').getImageData(0, 0, width, height).data }));
    worker.postMessage({ frames }, frames.map(image => image.data.buffer));
  } catch (error) {
    console.warn('Vizuální metr:', error);
    cancelAnalysis();
    failed = true;
    status('Hloubkový model se nepodařilo spustit.');
    render();
  }
}

function reset(keepCamera = false) {
  if (busy) cancelAnalysis();
  if (!keepCamera) stopCamera();
  captures = [];
  frame = single = series = reference = drag = undefined;
  photo.width = photo.height = marks.width = marks.height = 1;
  scaling = failed = false;
  points = [];
  anchors = [];
  $('known').value = '';
  loupe.hidden = true;
  status();
  render();
}

function estimates() {
  const ready = points.length === (measureMode === 'pair' ? 2 : 1);
  if (!ready) return {};
  const memo = new Map();
  function seriesSample(point) {
    if (!memo.has(point)) memo.set(point, seriesPoint(series.views, point));
    return memo.get(point);
  }
  return { one: single && meterEstimate(point => depthPoint(single.views[0], point), points, reference),
    multi: series && meterEstimate(seriesSample, points, reference) };
}

function paint() {
  if (!frame || $('photo-area').hidden) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr));
  box = contain(w, h, frame.width, frame.height);
  if (photo.width !== width || photo.height !== height) {
    photo.width = marks.width = width;
    photo.height = marks.height = height;
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, w, h);
  context.drawImage(frame, box.x, box.y, box.width, box.height);
  ink.setTransform(dpr, 0, 0, dpr, 0, 0);
  ink.clearRect(0, 0, w, h);
  const active = scaling ? anchors : points;
  const plotted = active.map(point => [box.x + point.x * box.width, box.y + point.y * box.height]);
  const accent = scaling ? '#ffc477' : '#b7fa43';
  ink.lineWidth = 2;
  ink.strokeStyle = accent;
  if (plotted.length === 2) {
    ink.beginPath();
    ink.moveTo(...plotted[0]);
    ink.lineTo(...plotted[1]);
    ink.stroke();
  }
  for (const [i, [x, y]] of plotted.entries()) {
    ink.fillStyle = accent;
    ink.strokeStyle = '#09140e';
    ink.beginPath();
    ink.arc(x, y, 7, 0, Math.PI * 2);
    ink.fill();
    ink.stroke();
    if (scaling || measureMode === 'pair') {
      const labelX = limit(x, 12, w - 12);
      const labelY = y < 32 ? y + 22 : y - 22;
      ink.fillRect(labelX - 10, labelY - 9, 20, 18);
      ink.fillStyle = '#092015';
      ink.font = 'bold 13px system-ui';
      ink.textAlign = 'center';
      ink.textBaseline = 'middle';
      ink.fillText(i === 0 ? 'A' : 'B', labelX, labelY);
    }
  }
}

function render() {
  const measuring = Boolean(frame);
  $('capture-tabs').hidden = $('capture-controls').hidden = measuring;
  $('measure-tabs').hidden = !measuring || scaling;
  $('welcome').hidden = Boolean(stream) || measuring;
  $('enable-camera').disabled = starting || !supportsCamera;
  video.hidden = !stream || measuring;
  $('target').hidden = video.hidden;
  $('photo-area').hidden = !measuring;
  $('result').hidden = !measuring || scaling;
  $('scale-controls').hidden = !measuring || !scaling;
  $('shutter').disabled = starting || !stream || video.readyState < 2;
  $('retry').hidden = !failed;
  $('shots').hidden = captureMode !== 'series';
  $('frame-count').hidden = video.hidden || captureMode !== 'series';
  $('frame-count').textContent = 'Snímek ' + (captures.length + 1) + ' ze 3';
  $('capture-instruction').textContent = captures.length ? 'Posuňte telefon do strany a cíl držte v záběru.' : 'Zamiřte a vyfoťte scénu.';
  $('open-files').textContent = captureMode === 'series' ? 'Přidat snímek do série' : 'Vybrat snímek';
  if (!measuring) {
    $('shots').replaceChildren(...Array.from({ length: 3 }, (_, i) =>
      captures[i] ? thumbnail(captures[i], 54, 44) : document.createElement('span')));
  }
  for (const tab of document.querySelectorAll('[data-mode]')) {
    tab.setAttribute('aria-pressed', String([captureMode, measureMode].includes(tab.dataset.mode)));
  }
  $('retake').querySelector('span').textContent = captureMode === 'series' ? 'Nová série' : 'Nový snímek';
  $('apply-scale').disabled = anchors.length !== 2;
  $('result-title').textContent = measureMode === 'camera' ? 'Od kamery' : 'Bod A – bod B';
  if (measuring) {
    const { one, multi } = estimates();
    const useSeries = Boolean(multi && (!reference || multi.meters !== null));
    const best = useSeries ? multi : one;
    $('distance').textContent = best?.meters != null ? formatted(best.meters) : '—';
    $('method').textContent = best?.meters != null ?
      (useSeries ? 'Série · známý rozměr' : 'Jeden snímek · známý rozměr') :
      best ? 'Pro odhad v metrech nastavte měřítko.' :
      points.length === 0 ? 'Klepněte na místo v obraze.' :
      measureMode === 'pair' && points.length < 2 ? 'Označte druhý bod.' : 'Čekám na hloubku vybraného místa.';
    const notes = [];
    if (series && one && !useSeries) notes.push('Body série se neshodují. Zkuste lépe rozpoznatelný detail nebo větší boční posun.');
    if (best?.edge) notes.push('Bod leží u hloubkové hrany. Zkuste klepnout těsně uvnitř povrchu.');
    $('quality').textContent = notes.join(' ');
    $('compare').hidden = !single;
    paint();
  }
}

function pointAt(event, clamp = false) {
  if (!box) return null;
  const rect = marks.getBoundingClientRect();
  const x = (event.clientX - rect.left - box.x) / box.width;
  const y = (event.clientY - rect.top - box.y) / box.height;
  if (!clamp && (x < 0 || y < 0 || x >= 1 || y >= 1)) return null;
  return { x: limit(x, 0, .99999), y: limit(y, 0, .99999) };
}

function showLoupe(point) {
  const ctx = loupe.getContext('2d');
  const x = box.x + point.x * box.width, y = box.y + point.y * box.height;
  loupe.style.left = limit(x - 50, 0, Math.max(0, stage.clientWidth - 100)) + 'px';
  loupe.style.top = limit(y > 125 ? y - 115 : y + 22, 0, Math.max(0, stage.clientHeight - 100)) + 'px';
  loupe.hidden = false;
  ctx.fillStyle = '#09140e';
  ctx.fillRect(0, 0, 100, 100);
  ctx.drawImage(frame, point.x * frame.width - 22, point.y * frame.height - 22, 44, 44, 0, 0, 100, 100);
  ctx.strokeStyle = scaling ? '#ffc477' : '#b7fa43';
  ctx.beginPath();
  ctx.moveTo(40, 50); ctx.lineTo(60, 50);
  ctx.moveTo(50, 40); ctx.lineTo(50, 60);
  ctx.stroke();
}

marks.onpointerdown = event => {
  if (drag || !event.isPrimary || event.button !== 0) return;
  const point = pointAt(event);
  if (!point) return;
  const active = scaling ? anchors : points;
  const max = scaling || measureMode === 'pair' ? 2 : 1;
  let index = active.findIndex(item =>
    Math.hypot((item.x - point.x) * box.width, (item.y - point.y) * box.height) <= 23);
  if (index < 0) {
    if (active.length >= max) active.length = 0;
    index = active.length;
    active.push(point);
  }
  drag = { id: event.pointerId, index };
  marks.setPointerCapture(event.pointerId);
  showLoupe(active[index]);
  paint();
};

marks.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  const point = pointAt(event, true);
  (scaling ? anchors : points)[drag.index] = point;
  showLoupe(point);
  paint();
};
const finishDrag = event => {
  if (drag?.id !== event.pointerId) return;
  drag = undefined;
  loupe.hidden = true;
  render();
};
marks.onpointerup = marks.onpointercancel = marks.onlostpointercapture = finishDrag;

marks.onkeydown = event => {
  const active = scaling ? anchors : points;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const max = scaling || measureMode === 'pair' ? 2 : 1;
    if (active.length >= max) active.length = 0;
    active.push({ x: active.length ? .62 : .5, y: .5 });
    render();
    return;
  }
  const axes = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const last = active.at(-1);
  if (!last || !axes[event.key]) return;
  event.preventDefault();
  const [dx, dy] = axes[event.key];
  const step = event.shiftKey ? .025 : .005;
  last.x = limit(last.x + dx * step, 0, .99999);
  last.y = limit(last.y + dy * step, 0, .99999);
  render();
};

function details(title, entries) {
  $('dialog-title').textContent = title;
  const list = document.createElement('dl');
  for (const [name, value] of entries) {
    const term = document.createElement('dt'), definition = document.createElement('dd');
    term.textContent = name;
    definition.textContent = value;
    list.append(term, definition);
  }
  $('dialog-content').replaceChildren(list);
  dialog.showModal();
}
$('help').onclick = () => details('Jak měřit', [
  ['Od kamery', 'Označte jeden bod. Vzdálenost se počítá od polohy kamery při prvním snímku.'],
  ['Bod–bod', 'Označte dva body. Výsledkem je jejich přímá vzdálenost v prostoru.'],
  ['Série', 'Pořiďte tři překrývající se záběry při bočním posunu telefonu. Cíl musí být ve všech.'],
  ['Měřítko', 'Pro metry je potřeba známá délka v obraze. Výsledky jsou přibližné.'],
  ['Soukromí', 'Fotky zůstávají v telefonu. První výpočet stáhne asi 51 MB modelu a knihovny.']
]);
$('compare').onclick = () => {
  const { one, multi } = estimates();
  const measure = item => item?.meters != null ? formatted(item.meters) : item ? 'Chybí měřítko' : 'Bez výsledku';
  const lines = [
    ['Jeden snímek', measure(one)],
    ['Výpočet jednoho snímku', formatter(single.ms)],
    ['Příprava modelu (včetně případného stažení)', formatter(single.preparation)],
    ['Výpočetní režim', single.provider]
  ];
  if (captureMode === 'series') {
    lines.splice(1, 0, ['Série', measure(multi)]);
    if (series) lines.push(['Výpočet série', formatter(series.ms)], ['Výpočetní režim série', series.provider]);
  }
  details('Porovnání a výkon', lines);
};

for (const tab of document.querySelectorAll('[data-mode]')) tab.onclick = () => {
  const mode = tab.dataset.mode;
  if (mode === captureMode || mode === measureMode) return;
  if (mode === 'single' || mode === 'series') {
    captureMode = mode;
    reset(true);
  } else {
    measureMode = mode;
    points = points.slice(0, 1);
    render();
  }
};
$('back').onclick = () => host?.back();
$('enable-camera').onclick = startCamera;
video.onloadeddata = render;
$('shutter').onclick = () => {
  if (stream && video.readyState >= 2 && video.videoWidth && video.videoHeight && !frame) {
    acceptFrame(frameFrom(video, video.videoWidth, video.videoHeight));
  }
};
$('open-files').onclick = () => $('files').click();
$('files').onchange = async () => {
  const [file] = $('files').files;
  $('files').value = '';
  if (!file || frame) return;
  const url = URL.createObjectURL(file);
  const expected = captures;
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    if (captures === expected && !frame && !main.hidden) acceptFrame(frameFrom(image, image.naturalWidth, image.naturalHeight));
  } catch {
    status('Snímek se nepodařilo otevřít.');
  } finally {
    URL.revokeObjectURL(url);
  }
};
$('retake').onclick = () => {
  reset();
  if (supportsCamera) void startCamera();
};
$('scale').onclick = () => {
  anchors = reference?.points.map(point => ({ ...point })) ?? [];
  scaling = true;
  render();
};
$('cancel-scale').onclick = () => {
  scaling = false;
  $('known').value = reference ? String(reference.meters * 100).replace('.', ',') : '';
  render();
};
$('scale-form').onsubmit = event => {
  event.preventDefault();
  const value = Number($('known').value.trim().replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0 || anchors.length !== 2 ||
      Math.hypot((anchors[0].x - anchors[1].x) * frame.width, (anchors[0].y - anchors[1].y) * frame.height)
        < Math.max(frame.width, frame.height) * .02) {
    status('Označte dva dostatečně vzdálené body a zadejte kladnou délku v centimetrech.');
    return;
  }
  reference = { points: anchors, meters: value / 100 };
  scaling = false;
  if (!busy) status();
  render();
};
$('retry').onclick = infer;
new ResizeObserver(paint).observe(stage);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (stream || starting)) {
    stopCamera();
    render();
  }
});
const lifecycle = {
  start() { main.hidden = false; render(); },
  pause() { stopCamera(); render(); },
  stop() { reset(); cancelAnalysis(); if (dialog.open) dialog.close(); main.hidden = true; },
  dialogs: { close() { if (dialog.open) dialog.close(); } }
};
if (host && window.parent !== window) host.register(lifecycle);
else lifecycle.start();
