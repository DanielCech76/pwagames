import { detectObjectArea, sampleArea } from './area-detect.mjs';
import { compareArea, fitAreas } from './area-calibration.mjs';
import { matchScene, moveScenePoint, readSceneProfiles, sceneSignature, SCENES_KEY } from './scene-profiles.mjs';
import { A4, LIBRARY_KEY, readReferenceLibrary, storeReferenceObject } from './reference-library.mjs';
import { calibrateRangeCurve, calibrateRanges, estimateWithRangeCurve, estimateWithRanges } from './range-calibration.mjs';
import { snapEdge, snapRectangle } from './edge-snap.mjs';
import { edgeReferenceQuality, preferredSurfaceSide } from './edge-depth.mjs';
import { calibrateSegments, calibratedEstimate } from './calibration.mjs';
import { createDepthMap } from './depth-map.mjs';
import { calibratePlane, cameraPointOnPlane, imageFromPlane, planeArea, planeEstimate, planeVanishingPoints, projectOnPlane, projectPlaneSegment, rectangleCameraDistance } from './plane.mjs';
import { depthPoint, referenceQuality, repeatsReference, seriesPoint, suggestCorrespondence } from './geometry.mjs';
import { imageBox, initialView, MAX_ZOOM, zoomAt } from './viewport.mjs';
import { exportEntries, snapshotFrame } from './export.mjs';
import { INPUT_LONG_EDGE } from './depth-config.mjs';
import { bindScanWorkspace } from './scan-ui.mjs';

const $ = id => document.getElementById(id);
const main = $('meter');
const video = $('video');
const stage = $('scene');
const scan = bindScanWorkspace();
const photo = $('photo');
const marks = $('marks');
const loupe = $('loupe');
const context = photo.getContext('2d');
const ink = marks.getContext('2d');
const dialog = $('info');
const exportDialog = $('export-dialog');
const host = window.ArcadeHost;
const libraryStorage = host?.storage ?? window.localStorage;
const dimensionsKey = 'image-dimensions-v1';
let showDimensions = libraryStorage.getItem(dimensionsKey) !== 'off';
let labelBoxes = [];
let orientationLocked = false;
let planeTool = 'length';
let surfacePoints = [];
let selectedVertex = -1;
let editorFromWorkspace = false;
let priorMeasureMode;
let gridVisible = false;
let gridId;
let gridEdge = '';
const gridSettings = new Map();
let gridLines = [];
let gridDraft;
let promoteRange = false;
let localReferenceId;
let surfaceParts = [];
const surfaceActive = () => measureMode === 'plane' && planeTool === 'area' && !scaling && !reviewingAreas;
let objectLibrary = readReferenceLibrary(libraryStorage);
let objectId = '';
let objectEditing = false;
let objectAreaMode = 'manual';
let areaMessage = '';
let autoArea = false;
let returnFromArea = null;
let planeReferences = [];
let editingAreaId;
let reviewingAreas = false;
let fromAreaReview = false;
let nextAreaNumber = 1;
let appliedScene;
let mergedRanges;
function effectiveRanges() {
  const profile = appliedScene?.ranges;
  if (!profile?.length || rangeReferences.some(reference => !reference.control)) return rangeReferences;
  if (rangeReferences.length === 0) return profile;
  if (mergedRanges?.local !== rangeReferences || mergedRanges.profile !== profile) {
    mergedRanges = { local: rangeReferences, profile, references: [...rangeReferences, ...profile] };
  }
  return mergedRanges.references;
}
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
const pointSets = { camera: [], pair: [], plane: [] };
const validation = { camera: null, pair: null, plane: null };
let points = pointSets.camera;
let anchors = [];
let references = [];
let rangeReferences = [];
let rangeEnabled = true;
let rangeEditing = false;
let rangeIndex = 0;
let rangeCache;
let editingSegment = 0;
let snapProposal;
let surfaceSide;
let snapOrigin;
let snapNote = '';
let snapPixels;
let calibrationView = 0;
let segmentFrames = [];
let showDepth = false;
let overlayCache;
let spectrumCache;
let calibrationCache;
let areaCache;
let comparisonCache = new WeakMap();
let planeReference;
let scaling = false;
let worker;
let busy = false;
let failed = false;
let taskTime;
let single;
let series;
let box;
let view = initialView();
const pointers = new Map();
let gesture;
let events = [];
let lastIssue = null;

function log(kind, message) {
  const previous = events.at(-1);
  if (previous?.kind === kind && previous?.message === message) return;
  events.push({ time: new Date().toISOString(), kind, message });
  if (events.length > 50) events.shift();
}

function status(message = '', progress = false, portion = null) {
  if (message) log(progress ? 'progress' : 'status', message);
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
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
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

function acceptFrame(image, source) {
  if (captures.length && (Math.abs(image.width / image.height - captures[0].image.width / captures[0].image.height) > .025 ||
    tooSimilar(captures.at(-1).image, image))) {
    status('Záběry se téměř neliší nebo mají jiný výřez. Posuňte telefon do strany a zachovejte orientaci.');
    return;
  }
  const pixels = image.getContext('2d').getImageData(0, 0, image.width, image.height).data;
  const firstVisible = pixels.findIndex((value, i) => i % 4 === 3 && value > 0);
  if (firstVisible < 0) {
    status('Snímek je prázdný. Pořiďte nový snímek nebo vyberte jinou fotografii.');
    return;
  }
  const witness = Math.floor(firstVisible / 4);
  const snapshot = snapshotFrame(image, { x: witness % image.width, y: Math.floor(witness / image.width) })
    .catch(() => null);
  captures.push({ image, source, snapshot });
  log('capture', source + ' · ' + captures.length);
  if (captureMode === 'series' && captures.length < 3) {
    status();
    render();
    return;
  }
  frame = captures[0].image;
  stopCamera();
  const automatic = readSceneProfiles(libraryStorage).find(profile => profile.automatic);
  if (automatic) {
    try {
      useSceneProfile(automatic, true);
    } catch (error) {
      console.warn('Vizuální metr – profil scény:', error);
    }
  }
  if (measureMode === 'plane' && captureMode !== 'series') {
    status();
    render();
  } else infer();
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
  lastIssue = null;
  busy = true;
  status('Připravuji Depth Anything 3…', true);
  render();
  try {
    worker ??= new Worker(new URL('./depth-worker.mjs', import.meta.url), { type: 'module' });
    const running = worker;
    function fail(message, detail = message) {
      lastIssue = detail;
      log('error', detail);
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
    worker.onerror = event => fail('Hloubkový model se nepodařilo spustit.', event.message);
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
        const message = data.code === 'camera-geometry' ? data.message +
          (single ? ' Pro sérii nelze určit vzdálenost. K dispozici je první snímek.' :
            ' Vzdálenost nelze určit. Zkuste nový snímek.') :
          single ? 'Sérii se nepodařilo zpracovat. K dispozici je odhad z prvního snímku.' :
            'Model se nepodařilo načíst nebo spustit. Při prvním použití je potřeba připojení.';
        fail(message, data.message);
      }
    };
    const ratio = INPUT_LONG_EDGE / Math.max(frame.width, frame.height);
    const width = Math.max(28, Math.round(frame.width * ratio / 14) * 14);
    const height = Math.max(28, Math.round(frame.height * ratio / 14) * 14);
    const frames = captures.map(({ image }) => ({ width, height,
      data: thumbnail(image, width, height).getContext('2d').getImageData(0, 0, width, height).data }));
    worker.postMessage({ frames }, frames.map(image => image.data.buffer));
  } catch (error) {
    console.warn('Vizuální metr:', error);
    lastIssue = error.message;
    log('error', lastIssue);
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
  frame = single = series = planeReference = undefined;
  objectId = '';
  objectEditing = autoArea = reviewingAreas = fromAreaReview = false;
  planeReferences = [];
  editingAreaId = appliedScene = undefined;
  nextAreaNumber = 1;
  objectAreaMode = 'manual';
  areaMessage = '';
  returnFromArea = null;
  $('object-message').textContent = '';
  references = [];
  rangeReferences = [];
  rangeEnabled = true;
  rangeEditing = false;
  rangeIndex = 0;
  rangeCache = undefined;
  editingSegment = calibrationView = 0;
  segmentFrames = [];
  clearSnap();
  snapPixels = undefined;
  showDepth = false;
  orientationLocked = false;
  planeTool = 'length';
  surfacePoints = [];
  surfaceParts = [];
  selectedVertex = -1;
  editorFromWorkspace = gridVisible = false;
  priorMeasureMode = gridId = localReferenceId = undefined;
  gridEdge = '';
  gridSettings.clear();
  gridLines = [];
  gridDraft = undefined;
  promoteRange = false;
  overlayCache = calibrationCache = areaCache = undefined;
  comparisonCache = new WeakMap();
  pointers.clear();
  gesture = undefined;
  view = initialView();
  events = [];
  lastIssue = null;
  $('export-notes').value = '';
  photo.width = photo.height = marks.width = marks.height = 1;
  scaling = failed = false;
  pointSets.camera = [];
  pointSets.pair = [];
  pointSets.plane = [];
  validation.camera = validation.pair = validation.plane = null;
  points = pointSets[measureMode];
  anchors = [];
  $('known').value = $('plane-width').value = $('plane-height').value = '';
  loupe.hidden = true;
  status();
  render();
}

function calibrations() {
  const object = areaCalibration();
  if (!calibrationCache || calibrationCache.single !== single || calibrationCache.series !== series ||
      calibrationCache.references !== references || calibrationCache.object !== object) {
    const objectFactor = object.factor;
    const one = calibrateSegments(single?.views, references);
    calibrationCache = { single, series, references, object, segmentOne: one,
      one: Number.isFinite(objectFactor) && objectFactor > 0 ? { factor: objectFactor, segments: one?.segments ?? [],
        issue: null, object: true } : one, multi: calibrateSegments(series?.views, references) };
  }
  return calibrationCache;
}

function rangeCalibrations() {
  const scale = calibrations();
  const ranges = effectiveRanges();
  if (!rangeCache || rangeCache.scale !== scale || rangeCache.references !== ranges) {
    const one = calibrateRanges(single && (point => depthPoint(single.views[0], point)), ranges, scale.one?.factor);
    rangeCache = { scale, references: ranges, one,
      curve: calibrateRangeCurve(rangeReferences.some(reference => !reference.control) ? one : null),
      multi: calibrateRanges(series && (point => seriesPoint(series.views, point)), ranges, scale.multi?.factor) };
  }
  return rangeCache;
}

function estimates(selected = points, mode = measureMode) {
  if (mode === 'plane') return { planar: planeEstimate(planeReference?.calibration, selected) };
  if (selected.length !== (mode === 'camera' ? 1 : 2)) return {};
  const { one, multi } = calibrations();
  const fitted = rangeCalibrations();
  const automaticOne = single && calibratedEstimate(point => depthPoint(single.views[0], point), selected, one);
  const automaticMulti = series && calibratedEstimate(point => seriesPoint(series.views, point), selected, multi);
  const correctedOne = (mode === 'camera' ? estimateWithRangeCurve(automaticOne, fitted.curve) : null) ??
    estimateWithRanges(automaticOne, fitted.one);
  const correctedMulti = estimateWithRanges(automaticMulti, fitted.multi);
  const local = single && localReferenceId && planeReferences.find(reference => reference.id === localReferenceId);
  let localEstimate;
  if (local && selected.every(point => projectOnPlane(local.calibration, point)?.outside === false)) {
    const pose = comparisonFor(local).pose;
    const coordinates = selected.map(point => cameraPointOnPlane(single.views[0], pose?.cameraFrame, point));
    if (coordinates.every(Boolean)) {
      const [a, b = [0, 0, 0]] = coordinates;
      localEstimate = { meters: Math.hypot(...a.map((value, i) => value - b[i])), localReferenceId: local.id };
    }
  }
  return {
    one: rangeEnabled && correctedOne ? correctedOne : localEstimate ?? automaticOne,
    // If anchored single-frame depth is available, prefer it over an unrelated automatic series scale.
    multi: rangeEnabled && (correctedOne || correctedMulti) ? correctedMulti : localEstimate ? null : automaticMulti,
    automaticOne, automaticMulti, correctedOne, correctedMulti
  };
}

const metersFrom = id => Number($(id).value.trim().replace(',', '.')) / 100;

function draftPlane() {
  return calibratePlane(anchors, metersFrom('plane-width'), metersFrom('plane-height'));
}

function isCalibrationSegment(mode, values) {
  if (!frame) return false;
  if (mode === 'camera') return values.length === 1 && effectiveRanges().some(reference => !reference.control &&
    Math.hypot((values[0].x - reference.point.x) * frame.width, (values[0].y - reference.point.y) * frame.height) <
      Math.max(frame.width, frame.height) * .015);
  if (mode === 'pair' && references.some(segment => repeatsReference(values, segment, frame.width, frame.height))) return true;
  return planeReferences.some(area => area.points.some((a, i) => area.points.slice(i + 1).some(b =>
    repeatsReference(values, { points: [a, b] }, frame.width, frame.height))));
}

function draftQuality() {
  const first = calibrationView === 0 ? anchors : segmentFrames[0];
  if (!single || first?.length !== 2) return null;
  const depthView = single.views[0];
  return surfaceSide ? edgeReferenceQuality(depthView, first, surfaceSide) :
    referenceQuality(point => depthPoint(depthView, point), first, depthView);
}

function scaleWarning(quality) {
  if (quality?.uncertain) return 'Úsek lze použít s vyšší nejistotou. Pro kontrolu přidejte druhou známou délku.';
  if (!quality?.issue) return '';
  if (quality.issue === 'surface') return 'Hloubku na zvolené straně u bodu ' +
    (quality.pointIndex === 0 ? 'A' : 'B') + ' nelze spolehlivě odhadnout. Zkuste změnit stranu nebo upravit bod.';
  if (quality.issue === 'unstable') {
    const spread = quality.spread > 1 ? 'o více než 100 %' : 'o ' + Math.round(quality.spread * 100) + ' %';
    return 'Měřítko je nestabilní. Posun bodů o jediný pixel hloubkové mapy mění délku až ' + spread +
      '. Vyberte delší známý úsek nebo pořiďte bližší snímek.';
  }
  if (quality.issue === 'sensitivity-missing') return 'V okolí bodů je málo platných dat. Zvolte jiný úsek.';
  const point = quality.pointIndex === 0 ? 'A' : 'B';
  if (quality.issue === 'edge') return 'Bod ' + point + ' má v okolí proměnlivou hloubku. Posuňte ho na známý povrch nebo zvolte jiný úsek.';
  if (quality.issue === 'missing') return 'Pro bod ' + point + ' chybí hloubka. Zvolte jiný kalibrační bod.';
  return 'Zvolte dva odlišné kalibrační body.';
}

function displayedFrame() {
  return scaling && measureMode !== 'plane' ? captures[calibrationView]?.image ?? frame : frame;
}

function sceneSize() {
  const image = displayedFrame();
  return { width: stage.clientWidth, height: stage.clientHeight, imageWidth: image.width, imageHeight: image.height };
}

function depthOverlay() {
  if (!single || reviewingAreas || !rangeEditing && (!showDepth || scaling || measureMode === 'plane')) return null;
  const spectrum = rangeEditing || measureMode === 'camera' && effectiveRanges().length > 0;
  const { one, multi } = calibrations();
  const fitted = rangeCalibrations();
  const useRange = rangeEnabled && (fitted.one?.factor || fitted.multi?.factor);
  const seriesFactor = useRange ? fitted.multi?.factor : one?.object ? null : multi?.factor;
  const depthView = !spectrum && seriesFactor ? series.views[0] : single.views[0];
  const factor = spectrum ? undefined : seriesFactor ?? (useRange ? fitted.one?.factor : one?.factor);
  if (overlayCache?.view === depthView && overlayCache.factor === factor && overlayCache.spectrum === spectrum) return overlayCache;
  const map = createDepthMap(depthView, factor);
  if (!map) return null;
  const image = document.createElement('canvas');
  image.width = map.width;
  image.height = map.height;
  image.getContext('2d').putImageData(new ImageData(map.pixels, map.width, map.height), 0, 0);
  overlayCache = { ...map, view: depthView, factor, spectrum, image };
  return overlayCache;
}

const imagePosition = point => [box.x + point.x * box.width, box.y + point.y * box.height];
const lengthLabel = meters => meters < 1 ? times.format(meters * 100) + ' cm' : times.format(meters) + ' m';
const areaFormat = new Intl.NumberFormat('cs-CZ', { maximumSignificantDigits: 3 });
const areaLabel = value => areaFormat.format(value) + ' m²';

function imageLabel([x, y], value, color, direction = [0, -1], translucent = false) {
  const width = stage.clientWidth, height = stage.clientHeight;
  if (x < 0 || y < 0 || x > width || y > height) return;
  ink.save();
  ink.font = '700 13px system-ui';
  const w = Math.ceil(ink.measureText(value).width) + 14;
  for (const offset of [14, -14, 28, -28, 0]) {
    const left = limit(x + direction[0] * offset - w / 2, 4, width - w - 4);
    const top = limit(y + direction[1] * offset - 11, 4, height - 23);
    const rect = { left, top, right: left + w, bottom: top + 22 };
    if (labelBoxes.some(other => rect.left < other.right + 3 && rect.right > other.left - 3 &&
        rect.top < other.bottom + 3 && rect.bottom > other.top - 3)) continue;
    labelBoxes.push(rect);
    ink.fillStyle = translucent ? '#091d1685' : '#091d16f5';
    ink.strokeStyle = color;
    ink.lineWidth = 1;
    ink.beginPath();
    ink.roundRect(left, top, w, 22, 6);
    ink.fill();
    ink.stroke();
    ink.fillStyle = color;
    ink.textAlign = 'center';
    ink.textBaseline = 'middle';
    ink.fillText(value, left + w / 2, top + 11);
    break;
  }
  ink.restore();
}

function edgeLabels(corners, lengths, color, approximate = false) {
  const pixels = corners.map(imagePosition);
  for (const [i, meters] of lengths.entries()) {
    const [x, y] = pixels[i], [u, v] = pixels[(i + 1) % pixels.length];
    const side = Math.hypot(u - x, v - y);
    if (side >= 24) imageLabel([(x + u) / 2, (y + v) / 2], (approximate ? '≈ ' : '') + lengthLabel(meters),
      color, [(v - y) / side, (x - u) / side]);
  }
}

function paintMeasurements(active, accent) {
  if (!showDimensions || !active.length) return;
  if (scaling) {
    if (rangeEditing) return;
    const marks = snapProposal?.points ?? active;
    if (measureMode === 'plane' && marks.length === 4) {
      const width = metersFrom('plane-width'), height = metersFrom('plane-height');
      if (width > 0 && height > 0) edgeLabels(marks, [width, height, width, height], accent);
    } else if (marks.length === 2 && metersFrom('known') > 0) edgeLabels(marks, [metersFrom('known')], accent);
  } else if (surfaceActive()) {
    const result = planeArea(planeReference?.calibration, surfacePoints);
    if (result?.squareMeters != null) {
      const center = surfacePoints.reduce(([x, y], point) =>
        [x + point.x / surfacePoints.length, y + point.y / surfacePoints.length], [0, 0]);
      imageLabel(imagePosition({ x: center[0], y: center[1] }), '≈ ' + areaLabel(result.squareMeters), accent);
      edgeLabels(surfacePoints, result.lengths, accent, true);
    }
  } else {
    const result = estimates(active);
    const meters = measureMode === 'plane' ? result.planar?.meters : resultChoice(result).best?.meters;
    if (meters != null) {
      if (active.length === 1) imageLabel(imagePosition(active[0]), '≈ ' + lengthLabel(meters), accent, [0, -1], measureMode === 'camera');
      else edgeLabels(active, [meters], accent, true);
    }
  }
}

function resultChoice({ one, multi, automaticOne, automaticMulti, correctedOne, correctedMulti }, calibration = calibrations()) {
  const useSeries = Boolean(!(rangeEnabled && correctedOne?.rangeCurve) && multi?.meters != null && (rangeEnabled && correctedMulti || !calibration.one?.object));
  const best = useSeries ? multi : one;
  const automatic = useSeries ? automaticMulti : automaticOne;
  const correction = useSeries ? correctedMulti : correctedOne;
  return { useSeries, best, automatic, applied: Boolean(rangeEnabled && correction && best === correction) };
}

const pointCaption = index => index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
const spectrumMeters = value => value == null ? '—' : times.format(value) + ' m';

function selectSpectrumPoint(index, point) {
  if (rangeEditing) {
    if (index >= rangeReferences.length || index === rangeIndex && anchors.length) return;
    loadRange(index);
  } else {
    points.splice(0, points.length, { ...point });
    anchorsChanged(true);
  }
  render();
}

function spectrumButton(tag, className) {
  const item = document.createElement(tag);
  item.className = className;
  if (tag === 'button') item.type = 'button';
  return item;
}

function positionSpectrumRows(entries, height) {
  const spacing = 44;
  const capacity = Math.max(1, Math.floor(height / spacing));
  const ranked = entries.slice().sort((a, b) => Number(b.selected) - Number(a.selected) || a.y - b.y);
  const visible = new Set(ranked.slice(0, capacity));
  const rows = entries.filter(entry => visible.has(entry));
  let floor = spacing / 2;
  for (const [index, entry] of rows.entries()) {
    entry.rowY = limit(entry.y, floor, Math.max(floor, height - (rows.length - index - .5) * spacing));
    floor = entry.rowY + spacing;
  }
  return entries.length - rows.length;
}

function paintRangeSpectrum(overlay) {
  const rail = $('range-spectrum'), photoPoints = $('range-image-points');
  rail.hidden = photoPoints.hidden = !overlay?.spectrum;
  if (rail.hidden) return [];
  const fitted = rangeCalibrations();
  const effective = effectiveRanges();
  const model = fitted.one?.segments ?? [];
  const height = $('range-spectrum').clientHeight;
  const anchor = rangeEditing ? anchors[0] : null;
  const entries = model.map(item => ({ ...item, point: effective[item.index].point, editable: item.index < rangeReferences.length }));
  if (anchor) {
    const sample = depthPoint(overlay.view, anchor);
    const raw = sample ? Math.hypot(...sample.xyz) : null;
    const automatic = calibrations().one?.factor;
    const draft = { index: rangeIndex, point: anchor, raw, selected: true, editable: true,
      automaticMeters: raw && automatic ? raw * automatic : null,
      meters: metersFrom('range-known') || null, control: $('range-control').checked };
    const position = entries.findIndex(item => item.editable && item.index === rangeIndex);
    if (position < 0) entries.unshift(draft);
    else entries[position] = draft;
  }
  const span = overlay.far - overlay.near;
  for (const entry of entries) {
    entry.selected ||= !rangeEditing && points[0] &&
      Math.hypot(points[0].x - entry.point.x, points[0].y - entry.point.y) < .001;
    entry.xy = imagePosition(entry.point);
    if (!entry.raw) continue;
    entry.y = span > 0 ? height * (1 - limit((entry.raw - overlay.near) / span, 0, 1)) : height / 2;
    const relative = { relative: entry.raw };
    entry.corrected = estimateWithRangeCurve(relative, fitted.curve) ?? estimateWithRanges(relative, fitted.one);
  }
  const positioned = entries.filter(entry => entry.y != null).sort((a, b) => a.y - b.y);
  const overflow = positionSpectrumRows(positioned, height);
  $('spectrum-overflow').hidden = !overflow;
  $('spectrum-overflow').textContent = '+' + overflow + ' v nabídce bodů';

  // Keep the keyboard focus and the button under the pointer during redraws and drag gestures.
  const key = entries.map(entry => entry.index + (entry.editable ? 'e' : 'p')).join();
  if (spectrumCache?.key !== key) {
    const controls = entries.map(() => {
      const row = spectrumButton('button', 'spectrum-row');
      const badge = spectrumButton('span', 'spectrum-point');
      const values = spectrumButton('span', 'spectrum-values');
      const pin = spectrumButton('button', 'range-image-point');
      const tick = spectrumButton('span', 'spectrum-mark');
      const stem = spectrumButton('span', 'spectrum-stem');
      const cells = Array.from({ length: 3 }, () => values.appendChild(document.createElement('span')));
      row.append(badge, values);
      return { row, badge, pin, tick, stem, cells };
    });
    $('spectrum-points').replaceChildren(...controls.flatMap(({ row, tick, stem }) => [stem, tick, row]));
    photoPoints.replaceChildren(...controls.map(item => item.pin));
    spectrumCache = { key, controls };
  }
  for (const [index, entry] of entries.entries()) {
    const { row, badge, pin, tick, stem, cells } = spectrumCache.controls[index];
    const label = entry.editable || !rangeReferences.length ? pointCaption(entry.index) : 'P' + pointCaption(entry.index - rangeReferences.length);
    const values = [entry.automaticMeters, entry.meters, entry.corrected?.meters].map(spectrumMeters);
    const name = (entry.control ? 'Kontrolní bod ' : 'Bod ') + label;
    const selected = Boolean(entry.selected);
    badge.textContent = pin.textContent = label;
    cells.forEach((cell, index) => { cell.textContent = values[index]; });
    row.setAttribute('aria-label', name + ', automaticky ' + values[0] + ', zadáno ' + values[1] + ', po korekci ' + values[2]);
    pin.setAttribute('aria-label', name + ', po korekci ' + values[2]);
    for (const button of [pin, row]) {
      button.setAttribute('aria-pressed', String(selected));
      button.dataset.control = String(entry.control);
      button.onclick = () => selectSpectrumPoint(entry.index, entry.point);
      button.disabled = rangeEditing && !entry.editable;
    }
    tick.hidden = entry.y == null;
    tick.style.top = (entry.y ?? 0) + 'px';
    row.hidden = entry.rowY == null;
    row.style.top = (entry.rowY ?? 0) + 'px';
    stem.hidden = row.hidden || Math.abs(entry.rowY - entry.y) < 2;
    if (!stem.hidden) {
      stem.style.top = Math.min(entry.y, entry.rowY) + 'px';
      stem.style.height = Math.abs(entry.rowY - entry.y) + 'px';
    }
    const [x, y] = entry.xy;
    pin.hidden = x < 12 || y < 12 || x > stage.clientWidth - 12 || y > stage.clientHeight - 12;
    pin.style.left = x + 'px';
    pin.style.top = y + 'px';
    pin.classList.toggle('editing-pin', rangeEditing && selected);
  }
  return entries.filter((entry, index) => !spectrumCache.controls[index].pin.hidden);
}

function paint() {
  if (!frame || $('photo-area').hidden) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr));
  box = imageBox(sceneSize(), view);
  view = { zoom: view.zoom, x: box.x - (w - box.width) / 2, y: box.y - (h - box.height) / 2 };
  $('zoom-reset').textContent = times.format(view.zoom) + '×';
  $('zoom-out').disabled = $('zoom-reset').disabled = view.zoom <= 1;
  $('zoom-in').disabled = view.zoom >= MAX_ZOOM;
  if (photo.width !== width || photo.height !== height) {
    photo.width = marks.width = width;
    photo.height = marks.height = height;
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, w, h);
  context.drawImage(displayedFrame(), box.x, box.y, box.width, box.height);
  const overlay = depthOverlay();
  $('depth-legend').hidden = !overlay || overlay.spectrum;
  if (overlay && showDepth) {
    context.globalAlpha = .72;
    context.drawImage(overlay.image, box.x, box.y, box.width, box.height);
    context.globalAlpha = 1;
    $('depth-legend-near').textContent = overlay.metric ? 'Blíž ' + formatted(overlay.near) : 'Relativně blíž';
    $('depth-legend-far').textContent = overlay.metric ? 'Dál ' + formatted(overlay.far) : 'Dál';
  }
  ink.setTransform(dpr, 0, 0, dpr, 0, 0);
  ink.clearRect(0, 0, w, h);
  const spectrumPoints = paintRangeSpectrum(overlay);
  const sceneRect = stage.getBoundingClientRect();
  labelBoxes = ['zoom-tools', 'dimension-toggle', 'depth-legend', 'depth-toggle'].filter(id => !$(id).hidden)
    .map(id => {
      const rect = $(id).getBoundingClientRect();
      return { left: rect.left - sceneRect.left, right: rect.right - sceneRect.left,
        top: rect.top - sceneRect.top, bottom: rect.bottom - sceneRect.top };
    });
  for (const element of stage.querySelectorAll('#range-spectrum:not([hidden]) .spectrum-row, #range-spectrum:not([hidden]) .spectrum-columns, #range-spectrum:not([hidden]) .spectrum-track, #range-image-points:not([hidden]) button:not([hidden])')) {
    const rect = element.getBoundingClientRect();
    labelBoxes.push({ left: rect.left - sceneRect.left, right: rect.right - sceneRect.left,
      top: rect.top - sceneRect.top, bottom: rect.bottom - sceneRect.top });
  }
  for (const point of spectrumPoints) {
    if (point.corrected && showDimensions && (rangeEditing || rangeEnabled)) {
      const color = point.selected ? '#dbffe9' : '#f3fff8';
      for (const direction of [[0, -1.5], [0, 1.5], [2, 0], [-2, 0]]) {
        const previous = labelBoxes.length;
        imageLabel(point.xy, '≈ ' + lengthLabel(point.corrected.meters), color, direction, true);
        if (previous !== labelBoxes.length) break;
      }
    }
  }
  if (reviewingAreas) {
    if (gridVisible) {
      for (const reference of planeReferences.filter(item => gridSettings.get(item.id)?.visible)) paintGrid(reference);
      if (gridDraft) paintGridLine(gridDraft, true);
    }
    if (!gridDraft) paintAreas();
  }
  if (reviewingAreas) return;
  if (surfaceActive()) {
    for (const part of measuredParts()) {
      if (part.result?.squareMeters == null) continue;
      const coords = part.points.map(imagePosition);
      ink.save();
      ink.lineWidth = 1.5;
      ink.strokeStyle = '#b7fa43';
      ink.fillStyle = '#b7fa4328';
      ink.setLineDash([4, 3]);
      ink.beginPath();
      ink.moveTo(...coords[0]);
      for (const xy of coords.slice(1)) ink.lineTo(...xy);
      ink.closePath();
      ink.fill();
      ink.stroke();
      ink.restore();
      if (showDimensions) {
        const center = coords.reduce(([x, y], [u, v]) => [x + u / coords.length, y + v / coords.length], [0, 0]);
        imageLabel(center, '≈ ' + areaLabel(part.result.squareMeters), '#b7fa43');
      }
    }
  }
  const active = activePoints();
  const plotted = active.map(point => [box.x + point.x * box.width, box.y + point.y * box.height]);
  const accent = scaling ? (measureMode === 'plane' ? '#66dcff' : segmentColor(editingSegment)) : '#b7fa43';
  ink.lineWidth = 2;
  ink.strokeStyle = accent;
  if (plotted.length >= 2) {
    ink.beginPath();
    ink.moveTo(...plotted[0]);
    for (const point of plotted.slice(1)) ink.lineTo(...point);
    if ((plotted.length === 4 && scaling && measureMode === 'plane') || (surfaceActive() && plotted.length >= 3)) {
      ink.closePath();
      if (surfaceActive() || !snapProposal && scaling && measureMode === 'plane') {
        ink.fillStyle = surfaceActive() ? '#b7fa4330' : '#66dcff30';
        ink.fill();
      }
    }
    ink.stroke();
  }
  if (scaling && !rangeEditing && calibrationView === 0) paintEdgeProposal(plotted);
  for (const [i, [x, y]] of (rangeEditing && spectrumPoints.some(point => point.selected) ? [] : plotted).entries()) {
    ink.fillStyle = accent;
    ink.strokeStyle = '#09140e';
    ink.beginPath();
    ink.arc(x, y, surfaceActive() && i === selectedVertex ? 9 : 7, 0, Math.PI * 2);
    ink.fill();
    if (surfaceActive() && i === selectedVertex) ink.strokeStyle = '#fff';

    ink.stroke();
    if (!rangeEditing && (scaling || measureMode !== 'camera')) {
      const labelX = limit(x, 12, w - 12);
      const labelY = y < 32 ? y + 22 : y - 22;
      ink.fillRect(labelX - 10, labelY - 9, 20, 18);
      ink.fillStyle = '#092015';
      ink.font = 'bold 13px system-ui';
      ink.textAlign = 'center';
      ink.textBaseline = 'middle';
      ink.fillText(scaling && measureMode === 'plane' || surfaceActive() ? String(i + 1) : i === 0 ? 'A' : 'B', labelX, labelY);
    }
  }
  if (!(measureMode === 'camera' && rangeEnabled && spectrumPoints.some(point => point.selected && point.corrected))) {
    paintMeasurements(active.length ? active : snapProposal?.points ?? [], accent);
  }
}

function render() {
  const scanning = captureMode === 'scan';
  $('scan-workspace').hidden = !scanning;
  stage.hidden = scanning;
  if (scanning) {
    for (const id of ['capture-controls','measure-tabs','scale-controls','result','area-review','workspace-toggle','photo-files','progress','status']) {
      $(id).hidden = true;
    }
    $('export').disabled = !scan.canExport();
    $('capture-tabs').hidden = false;
    main.classList.remove('measuring');
    for (const tab of document.querySelectorAll('[data-capture]')) tab.setAttribute('aria-pressed',String(tab.dataset.capture==='scan'));
    return;
  }
  $('status').hidden = false;
  const measuring = Boolean(frame);
  $('capture-tabs').hidden = $('capture-controls').hidden = measuring;
  $('measure-tabs').hidden = !measuring || scaling || reviewingAreas;
  $('welcome').hidden = Boolean(stream) || measuring;
  $('enable-camera').disabled = starting || !supportsCamera;
  video.hidden = !stream || measuring;
  $('target').hidden = video.hidden;
  $('photo-area').hidden = $('zoom-tools').hidden = $('dimension-toggle').hidden = !measuring;
  $('dimension-toggle').setAttribute('aria-pressed', String(showDimensions));
  $('export').disabled = captures.length === 0;
  $('result').hidden = !measuring || scaling || reviewingAreas;
  $('area-review').hidden = !measuring || !reviewingAreas;
  $('workspace-toggle').hidden = !measuring || scaling;
  $('photo-files').hidden = !measuring || scaling;
  const switchLabel = reviewingAreas ? 'Zpět k měření' : 'Otevřít kalibraci';
  $('workspace-toggle').setAttribute('aria-pressed', String(reviewingAreas));
  $('workspace-toggle').setAttribute('aria-label', switchLabel);
  $('workspace-toggle').title = switchLabel;
  $('workspace-icon').setAttribute('href', reviewingAreas ? '#i-check' : '#i-grid');
  main.classList.toggle('measuring', measuring && !scaling && !reviewingAreas);
  if (reviewingAreas) {
    renderAreas();
    renderGrid();
  }
  $('scale-controls').hidden = !measuring || !scaling;
  $('shutter').disabled = starting || !stream || video.readyState < 2;
  const planarMode = measureMode === 'plane';
  $('plane-tools').hidden = !planarMode;
  $('surface-controls').hidden = !planarMode || planeTool !== 'area';
  $('surface-selection').hidden = !planarMode || planeTool !== 'area' || selectedVertex < 0;
  $('segment-review').hidden = !references.length;
  if (planarMode && measuring) renderPlaneTools();
  $('depth-toggle').hidden = !measuring || reviewingAreas || !rangeEditing && (scaling || planarMode) || !single;
  $('depth-toggle').setAttribute('aria-pressed', String(showDepth));
  if (!measuring) $('depth-legend').hidden = $('range-spectrum').hidden = $('range-image-points').hidden = true;
  $('retry').hidden = !failed || planarMode;
  $('shots').hidden = captureMode !== 'series';
  $('frame-count').hidden = video.hidden || captureMode !== 'series';
  $('frame-count').textContent = 'Snímek ' + (captures.length + 1) + ' ze 3';
  $('capture-instruction').textContent = captures.length ? 'Posuňte telefon do strany a cíl držte v záběru.' :
    measureMode === 'plane' ? 'Zaberte cíl i všechny čtyři rohy referenčního obdélníku.' : 'Zamiřte a vyfoťte scénu.';
  $('open-files').textContent = captureMode === 'series' ? 'Přidat snímek do série' : 'Vybrat snímek';
  if (!measuring) {
    $('shots').replaceChildren(...Array.from({ length: 3 }, (_, i) =>
      captures[i] ? thumbnail(captures[i].image, 54, 44) : document.createElement('span')));
  }
  for (const tab of document.querySelectorAll('[data-mode], [data-capture]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.capture ? captureMode === tab.dataset.capture : measureMode === tab.dataset.mode));
  }
  $('retake').querySelector('span').textContent = captureMode === 'series' ? 'Nová série' : 'Nový snímek';
  $('depth-dimension').hidden = planarMode;
  $('plane-dimensions').hidden = !planarMode || Boolean(selectedObject() && !objectEditing);
  $('range-calibrate').hidden = !measuring || !single;
  renderObjectComparison(measuring && reviewingAreas);
  $('scale-form').hidden = rangeEditing;
  $('range-form').hidden = !rangeEditing;
  $('scale-title').textContent = rangeEditing ? 'Kalibrace hloubky' : objectEditing && !selectedObject() && planarMode ? 'Nový předmět' : 'Měřítko';
  $('scale').hidden = false;
  $('scale-instruction').textContent = rangeEditing ?
    'Označte bod a zadejte přímou vzdálenost od telefonu k bodu. Můžete přidat více bodů.' : planarMode ?
    (anchors.length ? '' : 'Označte čtyři rohy po obvodu plochy.') :
    'Označte konce známé délky a uložte úsek. V sérii potvrďte stejné konce A a B také v dalších záběrech.';
  const draft = scaling && !planarMode && !rangeEditing ? draftQuality() : null;
  const rectangle = scaling && planarMode ?
    (snapProposal?.automatic ? calibratePlane(snapProposal.points, metersFrom('plane-width'), metersFrom('plane-height')) : draftPlane()) : null;
  const firstAnchors = calibrationView === 0 ? anchors : segmentFrames[0];
  const canSaveSegment = firstAnchors?.length === 2 &&
    (calibrationView === 0 || anchors.length === 0 || anchors.length === 2);
  $('apply-scale').disabled = Boolean(snapProposal && !snapProposal.automatic) || (planarMode ? !rectangle : !canSaveSegment);
  if (scaling && !rangeEditing) {
    renderReferenceLibrary();
    renderSnapControls();
    if (!planarMode) renderSegments();
  }
  if (rangeEditing) renderRangeEditor();
  $('apply-scale').textContent = planarMode ? editingAreaId ? 'Uložit plochu' : 'Použít plochu' : 'Uložit úsek';
  $('apply-scale').hidden = objectEditing && planarMode;
  $('scale-quality').textContent = rangeEditing ? '' : planarMode ?
    (scaling && anchors.length === 4 && !rectangle ? 'Zkontrolujte pořadí rohů a zadejte kladnou šířku i výšku.' : '') :
    scaleWarning(draft) || (scaling && !single ? 'Stabilitu úseku ověřím po dokončení výpočtu hloubky.' : '');
  $('result-title').textContent = planarMode ? 'Měření v rovině' :
    measureMode === 'camera' ? 'Od kamery' : 'Bod A – bod B';
  if (measuring) {
    const result = estimates();
    const { planar } = result;
    $('range-comparison').textContent = '';
    if (planarMode) {
      const polygon = planeTool === 'area' ? planeArea(planeReference?.calibration, surfacePoints) : null;
      const measuringSurface = planeTool === 'area';
      const hasArea = polygon?.squareMeters != null;
      $('distance').textContent = measuringSurface ? hasArea ? '≈ ' + areaLabel(polygon.squareMeters) : '—' :
        planar?.meters != null ? '≈ ' + lengthLabel(planar.meters) : '—';
      $('method').textContent = !planeReference ? 'Nastavte referenční obdélník.' : measuringSurface ?
        hasArea ? surfacePoints.length + ' vrcholy · obvod ≈ ' + lengthLabel(polygon.perimeter) :
          'Označte alespoň tři vrcholy po obvodu plochy.' :
        planar?.meters != null ? 'Délka A–B na ploše č. ' + planeReference.number :
          planar?.issue ? 'Body jsou mimo spolehlivou projekci.' : 'Označte dva body na stejné rovině.';
      $('quality').textContent = polygon?.issue === 'outline' ? 'Obrys se kříží nebo má překrývající se vrcholy.' :
        polygon?.issue ? 'Část obrysu je mimo spolehlivou projekci.' : (measuringSurface ? polygon?.outside : planar?.outside) ?
          'Měření sahá mimo referenční obdélník. Ověřte, že všechny body leží ve stejné rovině.' : '';
      $('compare').hidden = measuringSurface || planar?.meters == null;
      $('compare').disabled = false;
      paint();
      return;
    }
    const calibration = calibrations();
    const { useSeries, best, automatic, applied } = resultChoice(result, calibration);
    const rangeFit = applied && (useSeries ? rangeCalibrations().multi : rangeCalibrations().one);
    const rangeMethod = rangeReferences.length ?
      rangeFit?.source === 'measured' ? ' · kalibrace podle pásma' : ' · přibližná ruční kalibrace' : ' · uložený profil scény';
    if (applied) $('range-comparison').textContent = 'Automatický odhad ' +
      (automatic?.meters != null ? formatted(automatic.meters) : 'bez měřítka');
    else if (effectiveRanges().length && rangeEnabled && !rangeCalibrations().one?.factor && !rangeCalibrations().multi?.factor) {
      $('range-comparison').textContent = 'Ruční kalibraci nelze použít. U bodů chybí platný odhad hloubky.';
    }
    $('distance').textContent = best?.meters != null ? formatted(best.meters) : '—';
    $('method').textContent = best?.meters != null ?
      best.localReferenceId ? 'Lokální odhad z referenční roviny' :
      (useSeries ? 'Série' : 'Jeden snímek') + (best.rangeCurve ? ' · korekce podle křivky' : applied ? rangeMethod :
        !useSeries && calibration.one?.object ? ' · ' + (areaCalibration().used > 1 ? 'více známých předmětů' : 'známý předmět') : ' · známý rozměr') :
      best?.scaleIssue === 'disagreement' ? 'Kalibrační úseky se neshodují.' :
      best?.scaleIssue ? 'Zkontrolujte měřítko. Kalibrační body jsou nespolehlivé.' :
      best ? 'Pro odhad v metrech nastavte měřítko.' :
      points.length === 0 ? 'Klepněte na místo v obraze.' :
      measureMode === 'pair' && points.length < 2 ? 'Označte druhý bod.' :
      failed && !single ? 'Vzdálenost nelze určit.' : 'Čekám na hloubku vybraného místa.';
    const notes = [];
    if (best?.rangeOutside) notes.push('Mimo ověřený rozsah kalibračních bodů.');
    if (best?.rangeCurve && best.rangeUncertain) notes.push('Kalibrační bod leží u hloubkové hrany.');
    if (applied && best.rangeUncertain && !best.rangeCurve) {
      const fit = rangeFit;
      notes.push(fit.segments.filter(item => item.accepted).length === 1 ?
        'Vyšší nejistota: kalibrace vychází z jediného bodu.' :
        'Vyšší nejistota: největší odchylka kalibračního bodu ' + times.format(fit.largestDeviation * 100) + ' %.');
    }
    if (series && !calibration.multi?.factor && !(rangeEnabled && rangeCalibrations().multi?.factor)) notes.push('Pro výsledek série uložte shodné konce úseků v dalších záběrech.');
    else if (series && !useSeries && points.length) notes.push('Měřicí body série se neshodují. Zkuste lépe rozpoznatelný detail.');
    const areas = areaCalibration();
    if (areas.disagreement && best?.meters == null) notes.push('Otevřete kalibraci a zkontrolujte nesoulad referencí.');
    if (best?.edge) notes.push('Bod leží u hloubkové hrany. Zkuste klepnout těsně uvnitř povrchu.');
    $('quality').textContent = notes.join(' ');
    $('compare').hidden = !single;
    $('compare').disabled = busy;
    paint();
  }
}

function localPoint(event) {
  const rect = marks.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function pointAt(position, clamp = false) {
  if (!box) return null;
  const x = (position.x - box.x) / box.width;
  const y = (position.y - box.y) / box.height;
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
  const image = displayedFrame();
  ctx.drawImage(image, point.x * image.width - 22, point.y * image.height - 22, 44, 44, 0, 0, 100, 100);
  ctx.strokeStyle = scaling ? '#ffc477' : '#b7fa43';
  ctx.beginPath();
  ctx.moveTo(40, 50); ctx.lineTo(60, 50);
  ctx.moveTo(50, 40); ctx.lineTo(50, 60);
  ctx.stroke();
}

const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const separation = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const activePoints = () => gridDraft ? gridDraft.points : scaling ? anchors : surfaceActive() ? surfacePoints : points;
const pointLimit = () => gridDraft ? 2 : rangeEditing ? 1 : scaling ? (measureMode === 'plane' ? 4 : 2) : measureMode === 'camera' ? 1 : surfaceActive() ? 12 : 2;

function startPinch() {
  const [a, b] = pointers.values();
  gesture = { kind: 'pinch', origin: midpoint(a, b), distance: Math.max(1, separation(a, b)), zoom: view.zoom, box };
}

function addPoint(point) {
  const active = activePoints();
  const max = pointLimit();
  if (active.length >= max) {
    if (surfaceActive()) return;
    active.length = 0;
  }
  active.push(point);
  if (surfaceActive()) selectedVertex = active.length - 1;
}

marks.onpointerdown = event => {
  if (!frame || event.button !== 0 || pointers.size >= 2) return;
  const position = localPoint(event);
  pointers.set(event.pointerId, position);
  marks.setPointerCapture(event.pointerId);
  if (pointers.size === 2) {
    if (gesture?.kind === 'drag') activePoints()[gesture.index] = gesture.original;
    loupe.hidden = true;
    startPinch();
    paint();
    return;
  }
  const handles = gridDraft && gridLineProjection(gridDraft)?.imagePoints || activePoints();
  const index = reviewingAreas && !gridDraft ? -1 : handles.findIndex(point => separation(position,
    { x: box.x + point.x * box.width, y: box.y + point.y * box.height }) <= (surfaceActive() ? 14 : 23));
  gesture = { kind: 'tap', id: event.pointerId, origin: position, index, box, zoom: view.zoom };
};

marks.onpointermove = event => {
  if (!pointers.has(event.pointerId)) return;
  const position = localPoint(event);
  pointers.set(event.pointerId, position);
  if (gesture?.kind === 'pinch' && pointers.size === 2) {
    const [a, b] = pointers.values();
    view = zoomAt(sceneSize(), gesture.box, gesture.zoom * separation(a, b) / gesture.distance,
      gesture.origin, midpoint(a, b));
    paint();
    return;
  }
  if (gesture?.id !== event.pointerId) return;
  if (gesture.kind === 'tap' && separation(position, gesture.origin) > 5) {
    gesture.kind = gesture.index >= 0 ? 'drag' : 'pan';
    if (gesture.kind === 'drag') gesture.original = activePoints()[gesture.index];
  }
  if (gesture.kind === 'drag') {
    const point = pointAt(position, true);
    activePoints()[gesture.index] = point;
    showLoupe(point);
    paint();
  } else if (gesture.kind === 'pan') {
    view = zoomAt(sceneSize(), gesture.box, gesture.zoom, gesture.origin, position);
    paint();
  }
};

function endPointer(event, commit) {
  if (!pointers.delete(event.pointerId)) return;
  if (gesture?.id === event.pointerId) {
    const position = localPoint(event);
    if (gesture.kind === 'tap' && separation(position, gesture.origin) < 6 && commit) {
      const point = pointAt(position);
      if (point && gridDraft) {
        if (gesture.index < 0) addPoint(point);
      } else if (point && reviewingAreas) {
        const area = planeReferences.find(reference => {
          const label = areaLabelPoint(reference);
          return separation(position, label) < 22 || projectOnPlane(reference.calibration, point)?.outside === false;
        });
        if (area) editArea(area);
      } else if (point && surfaceActive() && gesture.index >= 0) {
        selectedVertex = gesture.index;
      } else if (point && gesture.index < 0 && scaling && !rangeEditing && measureMode === 'plane' && objectAreaMode === 'auto') {
        findObject(point);
      } else if (point && gesture.index < 0) {
        addPoint(point);
        anchorsChanged(true);
      }
    }
    if (gesture.kind === 'drag') {
      activePoints()[gesture.index] = commit ? pointAt(position, true) : gesture.original;
      if (commit) {
        if (surfaceActive()) selectedVertex = gesture.index;
        anchorsChanged();
      }
    }
  }
  gesture = pointers.size ? { kind: 'after-pinch' } : undefined;
  loupe.hidden = true;
  render();
}
marks.onpointerup = event => endPointer(event, true);
marks.onpointercancel = marks.onlostpointercapture = event => endPointer(event, false);

function setZoom(next, center = { x: stage.clientWidth / 2, y: stage.clientHeight / 2 }) {
  if (!frame) return;
  view = next <= 1 ? initialView() : zoomAt(sceneSize(), box, next, center);
  paint();
}
$('zoom-in').onclick = () => setZoom(view.zoom * 1.5);
$('zoom-out').onclick = () => setZoom(view.zoom / 1.5);
$('zoom-reset').onclick = () => setZoom(1);
marks.addEventListener('wheel', event => {
  if (!event.ctrlKey || !frame) return;
  event.preventDefault();
  setZoom(view.zoom * Math.exp(-event.deltaY * .006), localPoint(event));
}, { passive: false });

marks.onkeydown = event => {
  const active = activePoints();
  if (reviewingAreas && !gridDraft) return;
  if (surfaceActive() && ['Delete', 'Backspace'].includes(event.key) && selectedVertex >= 0) {
    event.preventDefault();
    removeVertex(selectedVertex);
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const max = pointLimit();
    if (surfaceActive()) {
      if (active.length >= max) return;
      const center = planeReference?.points.reduce(([x, y], point) => [x + point.x / 4, y + point.y / 4], [0, 0]) ?? [.5, .5];
      const angle = 2 * Math.PI * active.length / max;
      addPoint({ x: limit(center[0] + .1 * Math.cos(angle), 0, .99999),
        y: limit(center[1] + .1 * Math.sin(angle), 0, .99999) });
      render();
      return;
    }
    if (active.length >= max) active.length = 0;
    const grid = gridDraft && gridReference();
    const defaults = grid ? [imageFromPlane(grid.calibration, 0, 0),
      imageFromPlane(grid.calibration, grid.calibration.widthMeters, grid.calibration.heightMeters)] : max === 4 ? [{ x: .35, y: .35 }, { x: .65, y: .35 },
      { x: .65, y: .65 }, { x: .35, y: .65 }] : [{ x: .5, y: .5 }, { x: .62, y: .5 }];
    if (defaults[active.length]) active.push(defaults[active.length]);
    anchorsChanged(true);
    render();
    return;
  }
  const axes = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const last = surfaceActive() ? active[selectedVertex] : active.at(-1);
  if (!last || !axes[event.key]) return;
  event.preventDefault();
  const [dx, dy] = axes[event.key];
  const step = event.shiftKey ? .025 : .005;
  last.x = limit(last.x + dx * step, 0, .99999);
  last.y = limit(last.y + dy * step, 0, .99999);
  anchorsChanged();
  render();
};

function details(title, entries, compare = false) {
  $('validation').hidden = !compare;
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
  ['3D sken', 'Proveďte krátký boční průjezd kamerou nebo otevřete video. Známým úsekem nastavíte měřítko 3D modelu.'],
  ['Série', 'Pořiďte tři překrývající se záběry při bočním posunu telefonu. Cíl musí být ve všech.'],
  ['Měřítko', 'Uložte jeden nebo více úseků známé délky. Pro sérii vyberte stejné konce také v dalších záběrech.'],
  ['Hloubka', 'Barevná vrstva ukazuje vzdálenost od kamery. Metry se zobrazí po kalibraci.'],
  ['Kalibrace hloubky', 'Zadejte přibližnou vzdálenost od telefonu ke zvolenému bodu. Další nezávislý bod pomůže ověřit společnou korekci.'],
  ['Předměty', 'Přidejte více ploch se známými rozměry. Shodné plochy nastaví měřítko hloubky. V režimu Rovina si vyberte plochu stejného povrchu jako měřicí body.'],
  ['Profily scény', 'Uložte sadu shodných ploch nebo ručních bodů a obnovte ji u záběru ze stejného místa.'],
  ['Přiblížení', 'Roztáhněte dva prsty nad snímkem. Tažením mimo body posunete výřez.'],
  ['Export', 'Ikona stažení zabalí snímky, výsledky i prompt do ZIP.'],
  ['Soukromí', 'Fotky zůstávají v telefonu. První výpočet stáhne asi 51 MB modelu a knihovny.']
]);
$('export').onclick = () => {
  $('export-status').textContent = '';
  exportDialog.showModal();
};
$('close-export').onclick = () => exportDialog.close();
$('export-form').onsubmit = async event => {
  event.preventDefault();
  const button = $('save-export');
  if (captureMode === 'scan') {
    if (button.disabled || !scan.canExport()) return;
    button.disabled = true;
    $('export-status').textContent = 'Připravuji snímky, dráhu a mračno…';
    try {
      const entries = await scan.entries($('export-notes').value.trim());
      if (captureMode !== 'scan' || !exportDialog.open) return;
      const zip = window.fflate.zipSync(entries, { level: 0 });
      const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      const anchor = document.createElement('a');
      anchor.download = 'vizualni-metr-prulet-' + new Date().toISOString().replaceAll(':', '-') + '.zip';
      anchor.href = url;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      $('export-status').textContent = 'ZIP je připravený ke stažení.';
    } catch (error) {
      console.warn('Vizuální metr – export průletu:', error);
      $('export-status').textContent = 'Export průletu se nepodařil. Zkuste ho spustit znovu.';
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (button.disabled || !captures.length) return;
  const sessionFrames = captures;
  const exportedAt = new Date();
  const focusPoints = values => values.map(point => ({ ...point }));
  const measurements = Object.fromEntries(Object.entries(pointSets).map(([mode, values]) => {
    const { one, multi, planar, automaticOne, automaticMulti, correctedOne, correctedMulti } = estimates(values, mode);
    return [mode, { points: focusPoints(values), single: one ?? null, series: multi ?? null, planar: planar ?? null,
      automatic: { single: automaticOne ?? null, series: automaticMulti ?? null },
      rangeAdjusted: { single: correctedOne ?? null, series: correctedMulti ?? null },
      verifiedMeters: validation[mode]?.key === JSON.stringify(values) &&
        !isCalibrationSegment(mode, values) ?
        validation[mode].meters : null }];
  }));
  const metadata = {
    exportedAt: exportedAt.toISOString(),
    note: $('export-notes').value.trim(),
    settings: { captureMode, measurementMode: measureMode, zoom: view.zoom, panCssPixels: { x: view.x, y: view.y },
      dimensionLabels: showDimensions, planeTool, gridVisible, gridId: gridId ?? null, localReferenceId: localReferenceId ?? null,
      grids: planeReferences.map(reference => ({ referenceId: reference.id, ...settingsForGrid(reference) })),
      viewportCssPixels: { width: stage.clientWidth, height: stage.clientHeight }, pixelRatio: window.devicePixelRatio || 1 },
    coordinateSystem: 'Normalized x,y on the full first frame, origin top left',
    measurements,
    reference: references[0] ?? null,
    references,
    calibration: { single: calibrations().one, series: calibrations().multi },
    segmentCalibration: { single: calibrations().segmentOne, series: calibrations().multi },
    depthMap: { shown: showDepth },
    rangeCalibration: { enabled: rangeEnabled, references: rangeReferences,
      effectiveReferences: effectiveRanges(), profileName: appliedScene?.name ?? null,
      curve: rangeCalibrations().curve, single: rangeCalibrations().one, series: rangeCalibrations().multi,
      draft: rangeEditing ? { point: anchors[0] ?? null, inputCentimeters: $('range-known').value, source: rangeSource(), control: $('range-control').checked } : null },
    gridSegments: gridLines.map(line => ({ ...line, projection: gridLineProjection(line) })),
    gridSegmentDraft: gridDraft ? { ...gridDraft, projection: gridLineProjection(gridDraft) } : null,
    scaleDraft: scaling && !rangeEditing && measureMode !== 'plane' ? {
      inputCentimeters: $('known').value, segmentIndex: editingSegment, frameIndex: calibrationView, points: focusPoints(anchors), quality: draftQuality(), snapProposal, surfaceSide
    } : null,
    planeReference: planeReference ? exportArea(planeReference) : null,
    planeReferences: planeReferences.map(exportArea),
    surfaceMeasurement: { draft: { referenceId: planeReference?.id ?? null, points: focusPoints(surfacePoints),
        result: planeArea(planeReference?.calibration, surfacePoints) },
      parts: measuredParts(), totalSquareMeters: surfaceTotal(measuredParts()) },
    areaCalibration: { factor: areaCalibration().factor, used: areaCalibration().used,
      disagreement: areaCalibration().disagreement, activePlaneId: planeReference?.id ?? null },
    sceneProfile: appliedScene ? { name: appliedScene.name, alignmentError: appliedScene.error,
      shift: appliedScene.shift, manualPoints: appliedScene.ranges.length } : null,
    planeDraft: scaling && measureMode === 'plane' ? { points: focusPoints(anchors), orientationLocked,
      widthCentimeters: $('plane-width').value, heightCentimeters: $('plane-height').value,
      name: activeReferenceName(), placementMode: objectAreaMode,
      proposedPoints: snapProposal ? focusPoints(snapProposal.points) : null, message: areaMessage } : null,
    status: { analyzing: busy, failed, lastError: lastIssue, message: $('status').textContent,
      displayedDistance: frame ? $('distance').textContent : null, displayedMethod: frame ? $('method').textContent : null,
      quality: frame ? $('quality').textContent : null },
    events: events.slice()
  };
  button.disabled = true;
  $('export-status').textContent = 'Připravuji ZIP…';
  try {
    const files = await exportEntries(sessionFrames.slice(), metadata, single, series);
    if (sessionFrames !== captures || main.hidden) return;
    const zip = window.fflate.zipSync(files, { level: 0 });
    const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    const anchor = document.createElement('a');
    anchor.download = 'vizualni-metr-' + exportedAt.toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z') + '.zip';
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    $('export-status').textContent = 'ZIP je připravený ke stažení.';
  } catch (error) {
    console.warn('Vizuální metr – export:', error);
    $('export-status').textContent = error.code === 'snapshot' ?
      'Snímek chybí. Pořiďte ho znovu a opakujte měření.' :
      'Export se nepodařil. Zkuste ho spustit znovu.';
  } finally {
    button.disabled = false;
  }
};
$('compare').onclick = () => {
  const { one, multi, planar, automaticOne, automaticMulti, correctedOne, correctedMulti } = estimates();
  const mode = measureMode;
  const measure = item => item?.meters != null ? formatted(item.meters) :
    item?.scaleIssue ? 'Nespolehlivé měřítko' : item ? 'Chybí měřítko' : 'Bez výsledku';
  const candidates = mode === 'plane' ? [['Rovina', planar]] : [['Jeden snímek', one]];
  if (mode !== 'plane' && captureMode === 'series') candidates.push(['Série', multi]);
  const lines = candidates.map(([label, estimate]) => [label, measure(estimate)]);
  if (mode !== 'plane' && effectiveRanges().length) {
    lines.push(['Snímek · automatický odhad', measure(automaticOne)], ['Snímek · po kalibraci hloubky', measure(correctedOne)]);
    if (series) lines.push(['Série · automatický odhad', measure(automaticMulti)], ['Série · po kalibraci hloubky', measure(correctedMulti)]);
  }
  const calibration = calibrations();
  for (const [source, result] of [['Snímek', calibration.segmentOne], ['Série', calibration.multi]]) {
    if (mode === 'plane' || !result) continue;
    for (const item of result.segments) {
      const outcome = item.issue === 'matches' ? 'Chybí spolehlivá shoda konců' :
        item.issue ? 'Vyřazeno · ' + scaleWarning(item) :
        item.accepted ? (item.uncertain ? 'Použito s vyšší nejistotou · odchylka ' : 'Použito · odchylka ') + times.format(item.deviation * 100) + ' %' :
        result.issue === 'disagreement' ? 'Neshoda úseků' : 'Vyřazeno pro neshodu';
      lines.push([source + ' · úsek ' + (item.index + 1), outcome]);
    }
  }
  if (mode !== 'plane' && single) {
    lines.push(['Výpočet jednoho snímku', formatter(single.ms)],
      ['Příprava modelu (včetně případného stažení)', formatter(single.preparation)],
      ['Výpočetní režim', single.provider]);
    if (series) lines.push(['Výpočet série', formatter(series.ms)], ['Výpočetní režim série', series.provider]);
  }
  const input = $('validation-cm');
  const summary = $('validation-result');
  const key = JSON.stringify(points);
  const ready = points.length === (mode === 'camera' ? 1 : 2);
  const repeated = isCalibrationSegment(mode, points);
  input.disabled = !ready || repeated;
  input.value = !input.disabled && validation[mode]?.key === key ? validation[mode].input : '';
  $('validation-hint').textContent = !ready ? 'Nejprve označte měřicí body.' : repeated ?
    'Tento bod nebo úsek už slouží ke kalibraci. Pro kontrolu označte jiný cíl.' :
    'Zadejte hodnotu z pásma. Slouží ke kontrole odhadu a nemění měřítko.';
  const promote = $('validation-calibrate');
  promote.hidden = mode !== 'camera';
  promote.onclick = () => {
    const saved = validation.camera;
    if (promote.disabled || !saved || saved.key !== JSON.stringify(points)) return;
    dialog.close();
    beginCalibrationEditor();
    rangeEditing = scaling = true;
    calibrationView = 0;
    loadRange(rangeReferences.length, points[0]);
    promoteRange = true;
    $('range-known').value = saved.input;
    $('range-source').querySelector('[value="measured"]').checked = true;
    render();
  };
  function updateValidation() {
    const meters = metersFrom('validation-cm');
    const valid = !input.disabled && meters > 0 && Number.isFinite(meters);
    promote.disabled = !valid || mode !== 'camera' || !single || !depthPoint(single.views[0], points[0]);
    if (input.disabled || !(meters > 0) || !Number.isFinite(meters)) {
      if (!input.disabled) validation[mode] = null;
      summary.textContent = '';
      return;
    }
    validation[mode] = { key, input: input.value, meters };
    const differences = candidates.filter(([, estimate]) => estimate?.meters != null)
      .map(([label, estimate]) => ({ label, delta: (estimate.meters - meters) * 100 }));
    const rows = differences.map(({ label, delta }) => label + ' ' + (delta > 0 ? '+' : '') + times.format(delta) + ' cm');
    let conclusion = '';
    if (differences.length === 2) {
      const [a, b] = differences;
      const gap = Math.abs(a.delta) - Math.abs(b.delta);
      conclusion = Math.abs(gap) < .5 ? ' Podle pásma vyšly oba odhady podobně.' :
        ' Blíž hodnotě z pásma: ' + (gap < 0 ? a.label : b.label) + '.';
    }
    summary.textContent = rows.length ? 'Odchylka od pásma (' + rows.join(', ') + ').' + conclusion :
      'Odchylku lze vypočítat po získání odhadu v metrech.';
  }
  input.oninput = updateValidation;
  updateValidation();
  details(mode === 'plane' ? 'Porovnání s pásmem' : 'Porovnání a výkon', lines, true);
};

function selectPlane(reference) {
  if (planeReference?.id !== reference?.id) {
    surfacePoints = [];
    selectedVertex = -1;
    pointSets.plane = [];
    if (measureMode === 'plane') points = pointSets.plane;
  }
  planeReference = reference;
  validation.plane = null;
}

function measuredParts() {
  return surfaceParts.map(part => {
    const reference = planeReferences.find(area => area.id === part.referenceId);
    return { ...part, referenceName: reference ? areaName(reference) : part.referenceName,
      result: reference ? planeArea(reference.calibration, part.points) : { issue: 'reference' } };
  });
}

function surfaceTotal(parts) {
  return parts.length && parts.every(part => part.result?.squareMeters != null) ?
    parts.reduce((sum, part) => sum + part.result.squareMeters, 0) : null;
}

function renderPlaneTools() {
  const selector = $('plane-choice');
  const area = planeTool === 'area';
  $('plane-length').setAttribute('aria-pressed', String(!area));
  $('plane-area').setAttribute('aria-pressed', String(area));
  selector.replaceChildren(...planeReferences.map(reference => new Option(
    reference.number + ' · ' + areaName(reference), reference.id)));
  selector.disabled = !planeReferences.length;
  selector.value = planeReference?.id ?? '';
  if (!area) return;
  $('surface-remove').disabled = selectedVertex < 0;
  $('surface-selection').textContent = selectedVertex >= 0 ? 'Vrchol ' + (selectedVertex + 1) + ' z ' + surfacePoints.length : '';
  const draft = planeArea(planeReference?.calibration, surfacePoints);
  $('surface-undo').disabled = $('surface-clear').disabled = !surfacePoints.length;
  $('surface-save').disabled = draft?.squareMeters == null;
  const parts = measuredParts();
  const sum = surfaceTotal(parts);
  $('surface-parts').hidden = !parts.length;
  $('surface-total').textContent = sum == null ? 'Součet dílů čeká na referenci nebo nový obrys' :
    'Součet ' + parts.length + ' dílů · ≈ ' + areaLabel(sum);
  $('surface-list').replaceChildren(...parts.map((part, i) => {
    const row = document.createElement('div'), label = document.createElement('span');
    label.textContent = (i + 1) + '. ' + part.referenceName + ' · ' +
      (part.result?.squareMeters == null ? 'Měření není k dispozici' : '≈ ' + areaLabel(part.result.squareMeters));
    const remove = simpleButton('Odebrat', () => {
      surfaceParts = surfaceParts.filter(item => item.id !== part.id);
      render();
    });
    remove.setAttribute('aria-label', 'Odebrat díl ' + (i + 1));
    row.append(label, remove);
    return row;
  }));
}

$('plane-choice').onchange = event => {
  selectPlane(planeReferences.find(reference => reference.id === event.target.value));
  render();
};
$('plane-length').onclick = () => {
  planeTool = 'length';
  render();
};
$('plane-area').onclick = () => {
  planeTool = 'area';
  render();
};
function removeVertex(index) {
  if (index < 0 || index >= surfacePoints.length) return;
  surfacePoints.splice(index, 1);
  selectedVertex = surfacePoints.length ? Math.min(index, surfacePoints.length - 1) : -1;
  render();
}
$('surface-remove').onclick = () => removeVertex(selectedVertex);
$('surface-undo').onclick = () => removeVertex(surfacePoints.length - 1);
$('surface-clear').onclick = () => {
  surfacePoints = [];
  selectedVertex = -1;
  render();
};
$('surface-save').onclick = () => {
  if (!planeReference || planeArea(planeReference.calibration, surfacePoints)?.squareMeters == null) return;
  surfaceParts = [...surfaceParts, { id: crypto.randomUUID(), referenceId: planeReference.id,
    referenceName: areaName(planeReference), points: surfacePoints }];
  surfacePoints = [];
  selectedVertex = -1;
  $('surface-parts').open = true;
  render();
};
$('dimension-toggle').onclick = () => {
  showDimensions = !showDimensions;
  try {
    libraryStorage.setItem(dimensionsKey, showDimensions ? 'on' : 'off');
  } catch {
    // The visibility switch still works for the current session.
  }
  render();
};

function setMode(mode) {
  if (mode === measureMode) return;
  if (mode !== 'plane' && measureMode !== 'plane' && !pointSets[mode].length && points.length) {
    pointSets[mode].push({ ...points[0] });
  }
  measureMode = mode;
  points = pointSets[mode];
}

for (const tab of document.querySelectorAll('[data-capture]')) tab.onclick = () => {
  const mode = tab.dataset.capture;
  if (mode === captureMode && (mode === 'plane') === (measureMode === 'plane')) return;
  const wasScan = captureMode === 'scan';
  if (wasScan) scan.pause();
  captureMode = mode;
  if (mode === 'plane' || measureMode === 'plane') setMode(mode === 'plane' ? 'plane' : 'camera');
  reset(!wasScan && mode !== 'scan');
};

for (const tab of document.querySelectorAll('[data-mode]')) tab.onclick = () => {
  const mode = tab.dataset.mode;
  if (mode === measureMode) return;
  setMode(mode);
  reviewingAreas = false;
  if (mode !== 'plane' && !single && !busy && !failed) infer();
  else render();
};
$('back').onclick = () => host?.back();
$('enable-camera').onclick = startCamera;
video.onloadeddata = render;
$('shutter').onclick = () => {
  if (stream && video.readyState >= 2 && video.videoWidth && video.videoHeight && !frame) {
    acceptFrame(frameFrom(video, video.videoWidth, video.videoHeight), 'camera');
  }
};
$('open-files').onclick = $('photo-files').onclick = () => $('files').click();
$('files').onchange = async () => {
  const [file] = $('files').files;
  $('files').value = '';
  if (!file) return;
  const url = URL.createObjectURL(file);
  const expected = captures;
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    if (captures !== expected || main.hidden) return;
    const decoded = frameFrom(image, image.naturalWidth, image.naturalHeight);
    if (frame && !decoded.getContext('2d').getImageData(0, 0, decoded.width, decoded.height).data.some(
      (value, i) => i % 4 === 3 && value > 0)) {
      status('Vybraná fotografie je prázdná.');
      return;
    }
    const calibrationViewWasOpen = reviewingAreas;
    if (frame) {
      reset();
      captureMode = measureMode === 'plane' ? 'plane' : 'single';
      reviewingAreas = calibrationViewWasOpen;
    }
    acceptFrame(decoded, 'file');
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
function clearSnap() {
  snapProposal = surfaceSide = snapOrigin = undefined;
  snapNote = '';
}

function paintEdgeProposal(plotted) {
  const convert = points => points.map(p => [box.x + p.x * box.width, box.y + p.y * box.height]);
  const pair = snapProposal ? convert(snapProposal.points) : plotted;
  if (pair.length !== 2 && pair.length !== 4) return;
  const side = snapProposal?.side ?? surfaceSide;
  if (!side && !snapProposal && !snapOrigin) return;
  ink.save();
  function line(a, b, color, dash) {
    ink.strokeStyle = color;
    ink.setLineDash(dash);
    ink.beginPath(); ink.moveTo(...a); ink.lineTo(...b); ink.stroke();
  }
  if (snapProposal) {
    for (let i = 1; i < pair.length; i++) line(pair[i - 1], pair[i], '#66dcff', [5, 3]);
    if (pair.length === 4) {
      line(pair[3], pair[0], '#66dcff', [5, 3]);
      ink.beginPath(); ink.moveTo(...pair[0]);
      for (const point of pair.slice(1)) ink.lineTo(...point);
      ink.closePath(); ink.fillStyle = '#66dcff30'; ink.fill();
    }
    ink.fillStyle = '#66dcff';
    for (const [x, y] of pair) {
      ink.beginPath(); ink.arc(x, y, 4, 0, Math.PI * 2); ink.fill();
    }
  } else if (snapOrigin) {
    const original = convert(snapOrigin);
    for (let i = 1; i < original.length; i++) line(original[i - 1], original[i], '#e6e9e9', [4, 4]);
    if (original.length === 4) line(original[3], original[0], '#e6e9e9', [4, 4]);
  }
  const [a, b] = pair;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (side && length > 2) {
    const dx = (a[1] - b[1]) / length * 10 * side;
    const dy = (b[0] - a[0]) / length * 10 * side;
    line([a[0] + dx, a[1] + dy], [b[0] + dx, b[1] + dy], '#8af6a5', [2, 4]);
  }
  ink.restore();
}

function proposeSnap() {
  const planar = measureMode === 'plane';
  if (!frame || !scaling || rangeEditing || calibrationView !== 0 || anchors.length !== (planar ? 4 : 2)) return;
  if (!snapPixels || snapPixels.frame !== frame) {
    const ratio = Math.min(1, 960 / Math.max(frame.width, frame.height));
    const canvas = thumbnail(frame, Math.round(frame.width * ratio), Math.round(frame.height * ratio));
    snapPixels = { frame, image: canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height) };
  }
  const found = planar ? snapRectangle(snapPixels.image, anchors) : snapEdge(snapPixels.image, anchors);
  const match = found && (!planar || calibratePlane(found.points, 1, 1)) ? found : null;
  snapProposal = match ? { ...match, side: planar ? null : preferredSurfaceSide(single?.views[0], match.points) } : undefined;
  if (planar) {
    snapNote = !match ? 'V okolí rohů jsem nenašel spolehlivé hrany.' :
      'Modrý návrh ukazuje přichycené rohy. ' +
      (match.corners.every(Boolean) ? 'Zkontrolujte všechny čtyři rohy.' :
        'Ručně zkontrolujte rohy ' + match.corners.flatMap((ok, i) => ok ? [] : [i + 1]).join(', ') + '.');
    return;
  }
  snapNote = !found ? 'V okolí čáry jsem nenašel dostatečně zřetelnou hranu.' :
    found.corners.every(Boolean) ? 'Modrý návrh sleduje hranu mezi dvěma rohy. Tečkovaná čára ukazuje stranu povrchu.' :
      'Modrý návrh sleduje hranu. Zkontrolujte nejednoznačné konce ' +
        found.corners.map((corner, i) => corner ? '' : 'AB'[i]).filter(Boolean).join(' a ') + '.';
}

function anchorsChanged(replaced = false) {
  if (!scaling || rangeEditing || calibrationView !== 0) return;
  if (measureMode === 'plane') objectAreaMode = 'manual';
  if ((surfaceSide || (measureMode === 'plane' && snapOrigin)) && !replaced) {
    snapProposal = undefined;
    snapNote = measureMode === 'plane' ? 'Roh byl ručně doladěn.' :
      'Bod byl ručně doladěn. Zkontrolujte stranu povrchu vyznačenou tečkami.';
    return;
  }
  clearSnap();
  proposeSnap();
}

$('snap-edge').onclick = () => { proposeSnap(); render(); };
$('reject-snap').onclick = () => {
  snapProposal = undefined;
  snapNote = 'Původní body zůstaly vybrané.';
  render();
};
$('accept-snap').onclick = () => {
  if (!snapProposal) return;
  snapOrigin = anchors;
  anchors = snapProposal.points;
  surfaceSide = snapProposal.side;
  snapProposal = undefined;
  snapNote = measureMode === 'plane' ? 'Rohy jsou potvrzené.' :
    'Přichycená hrana. Tečkovaná čára označuje stranu pro odhad hloubky.';
  render();
};
$('flip-surface').onclick = () => {
  if (snapProposal) snapProposal.side *= -1;
  else if (surfaceSide) surfaceSide *= -1;
  render();
};

const rangeSource = () => $('range-source').querySelector(':checked').value;

function renderRangeEditor() {
  $('range-known-label').textContent = rangeSource() === 'measured' ?
    'Skutečná vzdálenost od kamery v cm' : 'Odhadnutá vzdálenost od kamery v cm';
  $('range-save').textContent = promoteRange ? 'Použít ke kalibraci' : 'Uložit bod';
  const menu = $('range-select');
  menu.replaceChildren(...rangeReferences.map((item, i) =>
    new Option('Bod ' + pointCaption(i) + ' · ' + times.format(item.meters * 100) + ' cm · ' +
      (item.control ? 'kontrola · ' : '') +
      (item.source === 'measured' ? 'pásmo' : 'odhad'), i)),
    new Option('Přidat nový bod', rangeReferences.length));
  menu.value = String(rangeIndex);
  $('range-remove').disabled = rangeIndex >= rangeReferences.length;
  $('range-enabled').checked = rangeEnabled;
  const { one } = calibrations();
  const { one: fitted, curve } = rangeCalibrations();
  const point = anchors[0];
  const sample = point && single ? depthPoint(single.views[0], point) : null;
  const estimate = sample ? Math.hypot(...sample.xyz) : null;
  const input = metersFrom('range-known');
  $('range-save').disabled = !(estimate > 0) || !(input > 0) || !Number.isFinite(input);
  const automatic = estimate && one?.factor ? estimate * one.factor : null;
  const adjusted = (estimateWithRangeCurve({ relative: estimate }, curve) ??
    estimateWithRanges(estimate ? { relative: estimate } : null, fitted))?.meters;
  const message = [];
  if (!point) message.push('Klepněte na bod ve snímku.');
  else if (!estimate) message.push('V tomto bodě chybí odhad hloubky.');
  else {
    message.push(automatic == null ? 'Automatický odhad zatím nemá měřítko.' : 'Automatický odhad ' + formatted(automatic) + '.');
    if (adjusted != null) message.push('Podle uložených bodů ' + formatted(adjusted) + '.');
    if (input > 0 && automatic != null) {
      const delta = (automatic - input) * 100;
      message.push('Odchylka od zadané vzdálenosti ' + (delta > 0 ? '+' : '') + times.format(delta) + ' cm.');
    }
    if (sample.edge) message.push('Bod je blízko hloubkové hrany.');
  }
  $('range-draft-result').textContent = message.join(' ');
  const summary = $('range-curve-summary');
  if (curve.points.length) {
    summary.textContent = 'Křivka: ' + curve.points.length + ' bodů · ' +
      lengthLabel(curve.points[0].meters) + ' až ' + lengthLabel(curve.points.at(-1).meters) +
      (curve.estimated ? ' · obsahuje odhady.' : ' · podle pásma.');
    if (curve.uncertain) summary.textContent += ' Některé body leží u hloubkové hrany.';
  } else if (curve.issue === 'conflict') {
    summary.textContent = 'Body ' + curve.conflict.map(pointCaption).join(' a ') +
      ' mají příliš podobnou hloubku nebo obrácené pořadí. Do opravy počítám se společným násobkem.';
  } else {
    summary.textContent = 'Pro korekci po úsecích uložte alespoň tři kalibrační body v různých vzdálenostech.';
  }
  if (!rangeEnabled) summary.textContent += ' Hodnoty po korekci jsou náhled.';
  const rows = (fitted?.segments ?? []).slice(0, rangeReferences.length).map(item => {
    const row = document.createElement('p');
    const corrected = estimateWithRangeCurve({ relative: item.raw }, curve);
    const after = corrected?.meters ?? item.calibratedMeters;
    const label = 'Bod ' + pointCaption(item.index);
    const baseline = item.automaticMeters > 0 && after != null ? ' · koeficient ×' + times.format(after / item.automaticMeters) : '';
    if (item.raw == null) row.textContent = label + ' · chybí hloubka.';
    else if (item.control && after != null) {
      const error = value => lengthLabel(Math.abs(value - item.meters));
      row.textContent = label + ' · kontrola · odchylka ' + error(after) + ' po korekci' +
        (item.automaticMeters != null ? ' · ' + error(item.automaticMeters) + ' automaticky' : '') +
        (corrected && item.calibratedMeters != null ? ' · ' + error(item.calibratedMeters) + ' se společným násobkem' : '') +
        (corrected?.rangeOutside ? ' · mimo ověřený rozsah' : '') + baseline;
    } else {
      row.textContent = label + ' · ' + (item.control ? 'kontrola' : item.source === 'measured' ? 'pásmo' : 'odhad') +
        (after != null ? ' · po korekci ' + lengthLabel(after) : '') + baseline +
        (corrected?.rangeOutside ? ' · mimo ověřený rozsah' : '') + (item.edge ? ' · hloubková hrana' : '');
    }
    return row;
  });
  $('range-points-list').replaceChildren(...rows);
}

function loadRange(index, point = null) {
  promoteRange = false;
  rangeIndex = index;
  const saved = rangeReferences[index];
  const initial = saved?.point ?? point;
  anchors = initial ? [{ ...initial }] : [];
  $('range-source').querySelector(saved?.source === 'measured' ? '[value="measured"]' : '[value="estimated"]').checked = true;
  $('range-known').value = saved ? String(saved.meters * 100).replace('.', ',') : '';
  $('range-control').checked = saved?.control === true;
}

$('range-calibrate').onclick = () => {
  beginCalibrationEditor();
  rangeEditing = scaling = true;
  calibrationView = 0;
  loadRange(rangeReferences.length, measureMode === 'camera' ? points[0] : null);
  render();
};
$('range-select').onchange = event => {
  loadRange(Number(event.target.value));
  render();
};
function updateRangeDraft() {
  renderRangeEditor();
  paint();
}
$('range-known').oninput = updateRangeDraft;
$('range-source').onchange = updateRangeDraft;
$('range-control').onchange = updateRangeDraft;
$('range-enabled').onchange = event => {
  rangeEnabled = event.target.checked;
  render();
};
$('range-remove').onclick = () => {
  rangeReferences = rangeReferences.filter((_, index) => index !== rangeIndex);
  loadRange(Math.min(rangeIndex, rangeReferences.length));
  render();
};
$('range-back').onclick = () => {
  promoteRange = false;
  rangeEditing = scaling = false;
  finishCalibrationEditor();
  if (!busy) status();
  render();
};
$('range-form').onsubmit = event => {
  event.preventDefault();
  if ($('range-save').disabled) return;
  const point = anchors[0];
  const meters = metersFrom('range-known');
  if (rangeReferences.some((item, index) => index !== rangeIndex &&
      Math.hypot((item.point.x - point.x) * frame.width, (item.point.y - point.y) * frame.height) <
        Math.max(frame.width, frame.height) * .015)) {
    status('Tento bod již slouží ke kalibraci. Upravte ho v nabídce kalibračních bodů.');
    return;
  }
  const source = rangeSource();
  rangeReferences = rangeReferences.toSpliced(rangeIndex, rangeIndex < rangeReferences.length ? 1 : 0,
    { point: { ...point }, meters, source, control: $('range-control').checked });
  if (promoteRange && !$('range-control').checked) {
    rangeEnabled = true;
    validation.camera = null;
  }
  log('range', 'Bod ' + (rangeIndex + 1) + (source === 'measured' ? ' · pásmo ' : ' · přibližně ') +
    times.format(meters * 100) + ' cm');
  if (!busy) status();
  loadRange(rangeIndex);
  render();
};

function comparisonFor(reference) {
  const ranges = effectiveRanges();
  const cached = comparisonCache.get(reference);
  if (cached?.single === single && cached?.ranges === ranges && cached?.enabled === rangeEnabled) return cached.result;
  const view = single?.views[0];
  const manual = calibrateRanges(view && (point => depthPoint(view, point)), ranges);
  const result = compareArea(reference, view, manual, rangeEnabled);
  comparisonCache.set(reference, { single, ranges, enabled: rangeEnabled, result });
  return result;
}

function areaCalibration() {
  const ranges = effectiveRanges();
  if (areaCache?.references === planeReferences && areaCache.single === single &&
      areaCache.ranges === ranges && areaCache.enabled === rangeEnabled) return areaCache.result;
  const result = fitAreas(planeReferences.map(reference => ({ id: reference.id, enabled: reference.enabled,
    ...comparisonFor(reference) })));
  areaCache = { references: planeReferences, single, ranges, enabled: rangeEnabled, result };
  return result;
}

function exportArea(reference) {
  const assessment = areaCalibration().areas.find(area => area.id === reference.id);
  return { id: reference.id, number: reference.number, points: reference.points,
    widthMeters: reference.calibration.widthMeters, heightMeters: reference.calibration.heightMeters,
    name: reference.name ?? null, enabled: reference.enabled, orientationLocked: Boolean(reference.orientationLocked), snapOrigin: reference.snapOrigin ?? null,
    recognition: reference.recognition ?? (reference.automatic ? 'automatic' : 'manual'),
    appliedToDepth: Boolean(assessment?.accepted), reason: assessment?.issue ?? null,
    cameraPose: assessment?.pose ?? null, centerComparison: assessment ?? null };
}

function renderObjectComparison(measuring) {
  const panel = $('plane-object-result');
  const comparison = measuring && planeReference ? comparisonFor(planeReference) : null;
  const pose = comparison?.pose;
  panel.hidden = !measuring || !planeReference || !single || gridVisible;
  if (panel.hidden) return;
  $('object-center-title').textContent = planeReference.name ?
    'Střed předmětu „' + planeReference.name + '“ od kamery' : 'Střed obdélníku od kamery';
  $('object-center-values').hidden = !pose;
  $('object-perspective').textContent = pose ? formatted(comparison.perspectiveMeters) : '—';
  $('object-manual-distance').textContent = comparison?.manualMeters != null ? formatted(comparison.manualMeters) : '—';
  $('object-manual-label').textContent = comparison?.manualMeters != null && !comparison.manualEnabled ?
    'Ruční kalibrace (vypnutá)' : 'Ruční kalibrace';
  const messages = [];
  if (comparison?.conflict) messages.push('Rozdíl ' + length.format(comparison.differenceMeters) +
    ' m. Pro měření zůstává ruční kalibrace.');
  if (pose?.rotated) messages.push('Pro perspektivní odhad byly rozměry otočeny.');
  if (!pose) messages.push('Z těchto rohů nelze spolehlivě vypočítat perspektivní vzdálenost.');
  $('object-center-note').textContent = messages.join(' ');
}

function objectKind() {
  return measureMode === 'plane' ? 'rectangle' : 'segment';
}

function selectedObject() {
  if (objectId === A4.id && objectKind() === 'rectangle') return A4;
  return objectLibrary.find(item => item.id === objectId && item.kind === objectKind());
}

function loadObjectSelection(id) {
  objectId = id ?? '';
  orientationLocked = false;
  const item = selectedObject();
  $('object-name').value = item && item.id !== A4.id ? item.name : '';
  $('object-message').textContent = '';
  objectEditing = false;
  objectAreaMode = 'manual';
  autoArea = false;
  areaMessage = '';
}

function objectDimensions() {
  return objectKind() === 'rectangle' ?
    { widthMeters: metersFrom('plane-width'), heightMeters: metersFrom('plane-height') } :
    { meters: metersFrom('known') };
}

function activeReferenceName() {
  const item = selectedObject();
  if (!item) return null;
  const dimensions = objectDimensions();
  const equal = (a, b) => Math.abs(a - b) < 1e-8;
  const match = item.kind === 'segment' ? equal(item.meters, dimensions.meters) :
    (equal(item.widthMeters, dimensions.widthMeters) && equal(item.heightMeters, dimensions.heightMeters)) ||
    (equal(item.heightMeters, dimensions.widthMeters) && equal(item.widthMeters, dimensions.heightMeters));
  return match ? item.name : null;
}

function dimensionsLabel(item) {
  return item.kind === 'rectangle' ? times.format(item.widthMeters * 100) + ' × ' +
    times.format(item.heightMeters * 100) + ' cm' : times.format(item.meters * 100) + ' cm';
}

function renderReferenceLibrary() {
  const item = selectedObject();
  $('object-current').textContent = item?.name ?? 'Vybrat předmět';
  const dimensions = objectDimensions();
  $('object-current-size').textContent = item ? dimensionsLabel({ kind: objectKind(), ...dimensions }) : '';
  $('object-editor').hidden = !objectEditing;
  $('object-delete').hidden = !item || item.id === A4.id;
  const plane = measureMode === 'plane';
  $('object-save-length').hidden = plane || objectEditing;
  $('area-actions').hidden = !plane || objectEditing && !item;
  $('object-orient').hidden = !plane || !(dimensions.widthMeters > 0 && dimensions.heightMeters > 0);
  $('object-axis-width').textContent = 'Hrana 1–2: ' + lengthLabel(dimensions.widthMeters);
  $('object-axis-height').textContent = 'Hrana 2–3: ' + lengthLabel(dimensions.heightMeters);
  $('object-detect').disabled = !item;
  $('object-detect').setAttribute('aria-pressed', String(objectAreaMode === 'auto'));
  $('object-manual').setAttribute('aria-pressed', String(objectAreaMode === 'manual'));
  $('area-message').textContent = areaMessage;
}

function writeDimensions(item) {
  if (item?.kind === 'rectangle') {
    $('plane-width').value = String(Number((item.widthMeters * 100).toPrecision(14))).replace('.', ',');
    $('plane-height').value = String(Number((item.heightMeters * 100).toPrecision(14))).replace('.', ',');
  } else if (item) $('known').value = String(item.meters * 100).replace('.', ',');
}

function openObject(item, edit) {
  $('object-dialog').close();
  const kind = item?.kind ?? 'rectangle';
  if (kind === 'rectangle' && measureMode !== 'plane') {
    returnFromArea = measureMode;
    setMode('plane');
    openScale(null);
  } else if (kind === 'segment' && measureMode === 'plane') {
    const next = returnFromArea ?? 'camera';
    returnFromArea = null;
    setMode(next);
    openScale();
  }
  if (kind === 'rectangle' && (!item || item.id !== objectId)) {
    clearSnap();
    anchors = [];
  }
  loadObjectSelection(item?.id);
  objectEditing = edit;
  if (item) writeDimensions(item);
  else {
    clearSnap();
    anchors = [];
    if (measureMode === 'plane') $('plane-width').value = $('plane-height').value = '';
  }
  if (kind === 'rectangle' && item && !edit) {
    objectAreaMode = 'auto';
    findObject();
  }
  render();
}

function showLibrary() {
  const query = $('object-search').value.toLocaleLowerCase('cs').trim();
  const entries = [A4, ...objectLibrary].filter(item => (!fromAreaReview || item.kind === 'rectangle') &&
    item.name.toLocaleLowerCase('cs').includes(query));
  const rows = entries.map(item => {
    const row = document.createElement('div');
    row.className = 'object-row';
    const choose = document.createElement('button');
    choose.type = 'button';
    const thumb = item.thumbnail && /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(item.thumbnail) ?
      document.createElement('img') : document.createElement('span');
    if (thumb.tagName === 'IMG') { thumb.src = item.thumbnail; thumb.alt = ''; }
    else { thumb.className = 'object-placeholder'; thumb.textContent = item.kind === 'rectangle' ? '▧' : '↔'; }
    const label = document.createElement('span');
    const name = document.createElement('strong');
    const dimensions = document.createElement('small');
    name.textContent = item.name;
    dimensions.textContent = dimensionsLabel(item);
    label.append(name, dimensions);
    choose.append(thumb, label);
    choose.onclick = () => openObject(item, false);
    row.append(choose);
    if (item.id !== A4.id) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = '✎';
      edit.setAttribute('aria-label', 'Upravit předmět ' + item.name);
      edit.onclick = () => openObject(item, true);
      row.append(edit);
    }
    return row;
  });
  $('object-list').replaceChildren(...rows);
  if (!rows.length) $('object-list').textContent = 'Žádný předmět neodpovídá hledání.';
}

function openObjectLibrary() {
  objectLibrary = readReferenceLibrary(libraryStorage);
  $('object-search').value = '';
  showLibrary();
  $('object-dialog').showModal();
}
$('object-open').onclick = openObjectLibrary;
$('object-search').oninput = showLibrary;
$('object-new').onclick = () => openObject(null, true);
$('object-custom').onclick = () => {
  $('object-dialog').close();
  loadObjectSelection('');
  clearSnap();
  render();
};
$('object-save-length').onclick = () => {
  objectEditing = true;
  render();
};

function findObject(focus) {
  if (!frame || measureMode !== 'plane') return;
  const factor = Math.min(1, 360 / Math.max(frame.width, frame.height));
  const canvas = thumbnail(frame, Math.round(frame.width * factor), Math.round(frame.height * factor));
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const detected = detectObjectArea(data, selectedObject(), focus);
  if (detected.points && duplicateArea(detected.points)) {
    detected.points = null;
    detected.issue = 'duplicate';
  }
  if (detected.points) {
    snapProposal = { points: detected.points, corners: [true, true, true, true], automatic: true };
    const pose = !orientationLocked && rectangleCameraDistance(detected.points, metersFrom('plane-width'),
      metersFrom('plane-height'), single?.views[0]);
    if (pose?.rotated) {
      const width = $('plane-width'), height = $('plane-height');
      [width.value, height.value] = [height.value, width.value];
    }
    autoArea = true;
    areaMessage = 'Návrh plochy. Zkontrolujte rohy nebo klepněte blíž ke správnému předmětu.';
  } else {
    if (snapProposal?.automatic) snapProposal = undefined;
    autoArea = false;
    areaMessage = detected.issue === 'sample-needed' ? 'Předmět zatím nemá výřez. Označte ho ručně a uložte v knihovně.' :
      detected.issue === 'duplicate' ? 'Tato plocha už je v seznamu. Klepněte do dalšího předmětu nebo použijte Ručně.' :
      detected.issue === 'ambiguous' ? 'Vidím více možností. Klepněte do předmětu nebo použijte Ručně.' :
        'Plochu se nepodařilo rozpoznat. Klepněte do předmětu nebo použijte Ručně.';
  }
  render();
}

$('object-detect').onclick = () => {
  objectAreaMode = 'auto';
  findObject();
};
$('object-manual').onclick = () => {
  objectAreaMode = 'manual';
  if (snapProposal?.automatic) {
    snapOrigin = anchors.length === 4 ? anchors : undefined;
    anchors = snapProposal.points;
    snapProposal = undefined;
    autoArea = false;
  }
  areaMessage = 'Upravte rohy tažením nebo označte novou plochu.';
  render();
};

function appearanceForArea() {
  if (!frame || anchors.length !== 4 || !draftPlane()) return {};
  const data = frame.getContext('2d').getImageData(0, 0, frame.width, frame.height);
  const appearance = sampleArea(data, anchors);
  const pixels = sampleArea(data, anchors, 56);
  if (!appearance || !pixels) return {};
  const thumbnail = document.createElement('canvas');
  thumbnail.width = thumbnail.height = 56;
  const rgba = new Uint8ClampedArray(56 * 56 * 4);
  for (let i = 0; i < pixels.length / 3; i++) {
    rgba.set(pixels.slice(i * 3, i * 3 + 3), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  thumbnail.getContext('2d').putImageData(new ImageData(rgba, 56, 56), 0, 0);
  return { appearance, thumbnail: thumbnail.toDataURL('image/jpeg', .72) };
}

$('object-rotate').onclick = () => {
  const width = $('plane-width');
  const height = $('plane-height');
  [width.value, height.value] = [height.value, width.value];
  orientationLocked = true;
  render();
};

$('object-save').onclick = () => {
  try {
    if (measureMode === 'plane' && (snapProposal || (!selectedObject() && !draftPlane()))) {
      $('object-message').textContent = 'Označte plochu a potvrďte případný návrh rohů.';
      return;
    }
    const existing = selectedObject();
    const learned = measureMode === 'plane' ? appearanceForArea() : {};
    const savedAppearance = existing?.appearance ? { appearance: existing.appearance, thumbnail: existing.thumbnail } : {};
    const draft = { ...savedAppearance, ...learned, name: $('object-name').value, kind: objectKind(), ...objectDimensions() };
    const result = storeReferenceObject(libraryStorage, readReferenceLibrary(libraryStorage), draft, objectId, crypto.randomUUID());
    if (result.issue) {
      $('object-message').textContent = result.issue === 'name' ?
        'Předmět s tímto názvem už je uložený. Vyberte ho pro úpravu nebo zadejte jiný název.' :
        'Zadejte název a kladné rozměry předmětu.';
      return;
    }
    objectLibrary = result.entries;
    objectId = result.object.id;
    objectEditing = false;
    $('object-message').textContent = 'Předmět je uložený v tomto zařízení.';
    render();
  } catch {
    $('object-message').textContent = 'Knihovnu se nepodařilo uložit.';
  }
};

$('object-delete').onclick = () => {
  const item = selectedObject();
  if (!item || item.id === A4.id) return;
  try {
    const next = readReferenceLibrary(libraryStorage).filter(entry => entry.id !== item.id);
    libraryStorage.setItem(LIBRARY_KEY, JSON.stringify(next));
    objectLibrary = next;
    loadObjectSelection('');
    $('object-message').textContent = 'Předmět byl odebrán z knihovny.';
    render();
  } catch {
    $('object-message').textContent = 'Předmět se nepodařilo odebrat.';
  }
};

function renderSnapControls() {
  const planar = measureMode === 'plane';
  $('snap-tools').hidden = calibrationView !== 0 || (!snapProposal && anchors.length !== (planar ? 4 : 2));
  $('snap-edge').hidden = anchors.length !== (planar ? 4 : 2) || Boolean(snapProposal?.automatic);
  $('snap-edge').textContent = planar ? 'Přichytit rohy' : 'Přichytit k hraně';
  $('snap-review').hidden = !snapProposal || Boolean(snapProposal?.automatic);
  $('flip-surface').hidden = planar || (!snapProposal && !surfaceSide);
  $('snap-info').textContent = snapNote;
}

function segmentColor(index) {
  return ['#ffc477', '#66dcff', '#e7a5ff', '#b7fa43'][index % 4];
}

function renderSegments() {
  const menu = $('segment-select');
  menu.replaceChildren(...references.map((segment, i) =>
    new Option((segment.name ?? 'Úsek ' + (i + 1)) + ' · ' + times.format(segment.meters * 100) + ' cm', i)),
    new Option('Přidat nový úsek', references.length));
  menu.value = String(editingSegment);
  menu.style.borderColor = segmentColor(editingSegment);
  $('segment-review-scale').hidden = !references.length;
  $('remove-segment').disabled = editingSegment >= references.length;
  $('calibration-views').hidden = captures.length !== 3;
  $('calibration-view').value = String(calibrationView);
  $('skip-anchors').disabled = calibrationView === 0;
  $('suggest-anchors').disabled = calibrationView === 0 || !series || segmentFrames[0]?.length !== 2;
}

function segmentReason(item, result, seriesView) {
  if (item?.issue === 'matches') return 'V dalších záběrech chybí spolehlivá shoda obou konců nebo je posun kamery příliš malý.';
  if (item?.issue) return scaleWarning(item);
  if (!result) return seriesView ? 'Výpočet série zatím není k dispozici.' : 'Čeká na výpočet hloubky.';
  if (item?.accepted) return item.uncertain ? 'Použito s vyšší nejistotou. Zkontrolujte výsledek dalším úsekem.' : 'Použito pro měřítko úseků.';
  if (result.issue === 'disagreement') return 'Uložené úseky se neshodují. Spolehlivou skupinu pro společné měřítko se nepodařilo určit.';
  if (item?.deviation != null) return 'Tento úsek se od společného měřítka liší o ' +
    times.format(Math.abs(item.deviation) * 100) + ' %.';
  return 'Pro tento úsek chybí platný výsledek.';
}

$('segment-review').onclick = $('segment-review-scale').onclick = () => {
  const { segmentOne, multi, one } = calibrations();
  const rows = references.map((reference, index) => {
    const row = document.createElement('details'), summary = document.createElement('summary');
    const body = document.createElement('div');
    row.className = 'area-row';
    body.className = 'area-detail';
    const segment = segmentOne?.segments[index];
    const seriesSegment = multi?.segments[index];
    const accepted = Boolean(segment?.accepted || seriesSegment?.accepted);
    const title = document.createElement('span'), status = document.createElement('span');
    title.className = 'area-row-name';
    title.textContent = (reference.name ?? 'Úsek ' + (index + 1)) + ' · ' + lengthLabel(reference.meters);
    status.className = 'area-row-state';
    status.textContent = accepted ? 'Vyhodnoceno' : single ? 'Prověřit' : 'Čeká';
    status.toggleAttribute('data-review', !accepted);
    summary.append(title, status);
    const checks = [['Snímek', segment, segmentOne]];
    if (captureMode === 'series') checks.push(['Série', seriesSegment, multi]);
    for (const [label, item, result] of checks) {
      const entry = document.createElement('p');
      entry.textContent = label + ' · ' + segmentReason(item, result, label === 'Série');
      body.append(entry);
    }
    if (segment?.accepted && one?.object) {
      const note = document.createElement('p');
      note.textContent = 'Pro aktuální odhad ze snímku je zvoleno měřítko z předmětů.';
      body.append(note);
    }
    row.append(summary, body);
    return row;
  });
  const selected = $('segment-review-scale').offsetParent ? editingSegment : -1;
  if (rows[selected]) rows[selected].open = true;
  $('segment-results').replaceChildren(...rows);
  $('segment-dialog').showModal();
};

function loadSegment(index) {
  editingSegment = index;
  const item = references[index];
  clearSnap();
  surfaceSide = item?.surfaceSide;
  snapOrigin = item?.snapOrigin;
  if (surfaceSide) snapNote = 'Přichycená hrana. Tečkovaná čára označuje stranu pro odhad hloubky.';
  const copy = pair => pair?.map(point => ({ ...point })) ?? [];
  segmentFrames = [copy(item?.points), copy(item?.matches[0]), copy(item?.matches[1])];
  calibrationView = 0;
  view = initialView();
  anchors = segmentFrames[0];
  loadObjectSelection(item?.objectId);
  $('known').value = item ? String(item.meters * 100).replace('.', ',') : '';
}

const areaColors = ['#b7fa43', '#82e6f3', '#ffd19b', '#e9afea', '#b5c5fc'];
const areaColor = reference => areaColors[(reference.number - 1) % areaColors.length];
const areaName = reference => reference.name ?? 'Plocha ' + reference.number;
const areaReasons = {
  waiting: 'Čeká na výpočet hloubky', pose: 'Z rohů nevyšel spolehlivý odhad perspektivy',
  depth: 'Ve středu plochy chybí hloubka', edge: 'Střed plochy leží u hloubkové hrany',
  manual: 'Rozpor s ruční kalibrací', disagreement: 'Měřítko se rozchází s ostatními plochami',
  disabled: 'Vypnutá pro hloubku'
};

function areaLabelPoint(reference) {
  const corner = reference.points[0];
  return { x: limit(box.x + corner.x * box.width + 12, 12, stage.clientWidth - 12),
    y: limit(box.y + corner.y * box.height - 11, 12, stage.clientHeight - 12) };
}

function gridReference() {
  return planeReferences.find(reference => reference.id === gridId) ?? planeReference ?? planeReferences[0];
}

function gridSegment(reference) {
  if (!reference) return null;
  if (gridEdge.startsWith('line:')) return references[Number(gridEdge.slice(5))]?.points ?? null;
  const edge = Number(gridEdge || '0');
  return [reference.points[edge], reference.points[(edge + 1) % 4]];
}

function settingsForGrid(reference) {
  return gridSettings.get(reference.id) ?? { visible: false, extent: 1 };
}

function updateGrid(reference, settings) {
  gridSettings.set(reference.id, { ...settingsForGrid(reference), ...settings });
  render();
}

function gridLineProjection(line) {
  const reference = planeReferences.find(item => item.id === line.referenceId);
  return projectPlaneSegment(reference?.calibration, line.points, line.direction);
}

function renderGrid() {
  const reference = gridReference();
  $('grid-toggle').disabled = !reference;
  $('grid-toggle').setAttribute('aria-pressed', String(gridVisible));
  $('grid-controls').hidden = !gridVisible || !reference;
  $('area-list').hidden = Boolean(gridVisible && reference);
  $('area-review-note').hidden = Boolean(gridVisible && reference);
  if (!gridVisible || !reference) return;
  const editing = Boolean(gridDraft);
  const menu = $('grid-reference'), lines = $('grid-edge');
  $('grid-list').hidden = editing;
  $('grid-edge').hidden = editing;
  document.querySelector('label[for="grid-edge"]').hidden = editing;
  $('grid-note').hidden = editing;
  $('grid-line-new').hidden = editing;
  $('grid-line-editor').hidden = !editing;
  menu.disabled = editing;
  menu.replaceChildren(...planeReferences.map(item => new Option(item.number + ' · ' + areaName(item), item.id)));
  menu.value = reference.id;
  if (editing) {
    const projected = gridLineProjection(gridDraft);
    $('grid-line-save').disabled = !projected;
    $('grid-line-result').textContent = projected ? '≈ ' + lengthLabel(projected.meters) + ' · průmět do roviny' :
      gridDraft.points.length < 2 ? 'Označte ve snímku body A a B.' :
        'Body nelze promítnout do zvolené roviny nebo tvoří nulový úsek.';
    document.querySelectorAll('[data-grid-direction]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.gridDirection === gridDraft.direction)));
    $('grid-line-list').replaceChildren();
    return;
  }
  $('grid-count').textContent = planeReferences.filter(item => settingsForGrid(item).visible).length + ' zobrazené';
  $('grid-list').replaceChildren(...planeReferences.map(item => {
    const row = document.createElement('div'), label = document.createElement('span');
    row.className = 'grid-row';
    const color = document.createElement('span');
    color.className = 'area-marker';
    color.style.background = areaColor(item);
    color.textContent = item.number;
    label.textContent = areaName(item);
    const settings = settingsForGrid(item);
    const toggle = simpleButton('', () => updateGrid(item, { visible: !settings.visible }));
    toggle.innerHTML = '<svg aria-hidden="true"><use href="#i-eye"/></svg>';
    toggle.setAttribute('aria-label', 'Zobrazit mřížku pro ' + areaName(item));
    toggle.setAttribute('aria-pressed', String(settings.visible));
    const less = simpleButton('−', () => updateGrid(item, { extent: settings.extent - .5 }));
    const more = simpleButton('+', () => updateGrid(item, { extent: settings.extent + .5 }));
    less.disabled = settings.extent <= .5;
    more.disabled = settings.extent >= 4;
    less.setAttribute('aria-label', 'Zmenšit rozsah mřížky pro ' + areaName(item));
    more.setAttribute('aria-label', 'Zvětšit rozsah mřížky pro ' + areaName(item));
    const stepper = document.createElement('span'), value = document.createElement('output');
    stepper.className = 'grid-stepper';
    value.textContent = times.format(settings.extent) + '×';
    stepper.append(less, value, more);
    row.append(color, label, toggle, stepper);
    return row;
  }));
  lines.replaceChildren(...reference.points.map((_, i) => new Option('Hrana ' + (i + 1) + '–' + ((i + 1) % 4 + 1), i)),
    ...references.map((item, i) => new Option(item.name ?? 'Úsek ' + (i + 1), 'line:' + i)));
  if (![...lines.options].some(option => option.value === gridEdge)) gridEdge = '0';
  lines.value = gridEdge;
  const mapped = gridSegment(reference)?.map(point => projectOnPlane(reference.calibration, point));
  const xy = mapped?.every(Boolean) ? mapped.map(point =>
    '(' + times.format(point.x * 100) + '; ' + times.format(point.y * 100) + '; 0)').join(' → ') + ' cm v souřadnicích roviny. ' : '';
  const pose = comparisonFor(reference).pose;
  const vanishing = planeVanishingPoints(reference.points);
  const position = point => !point ? 'v nekonečnu' :
    point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1 ? 'mimo fotografii' : 've fotografii';
  const vanishingNote = 'Úběžníky: X ' + position(vanishing[0]) + ', Y ' + position(vanishing[1]) + '. ';
  $('grid-note').textContent = xy + vanishingNote + (gridEdge.startsWith('line:') ?
    'Úsek je promítnut do vybrané roviny. Skutečná poloha mimo ni může být jiná. ' : '') +
    (pose ? 'Z je kolmice k rovině.' : 'Pro osu Z vypočítejte hloubku.');
  $('grid-line-list').replaceChildren(...gridLines.map((item, i) => {
    const owner = planeReferences.find(area => area.id === item.referenceId);
    if (!owner) return null;
    const projected = gridLineProjection(item);
    const row = document.createElement('div'), label = document.createElement('span');
    row.className = 'grid-line-row';
    label.textContent = 'Úsek ' + (i + 1) + ' · ' + areaName(owner) +
      (projected ? ' · ≈ ' + lengthLabel(projected.meters) : ' · průmět nedostupný');
    const edit = simpleButton('Upravit', () => startGridLine(owner, item));
    const drop = simpleButton('Odebrat', () => {
      gridLines = gridLines.filter(line => line.id !== item.id);
      render();
    });
    row.append(label, edit, drop);
    return row;
  }).filter(Boolean));
}

function startGridLine(reference, prior) {
  if (!reference) return;
  gridId = reference.id;
  gridDraft = prior ? { ...prior, points: prior.points.map(point => ({ ...point })) } :
    { referenceId: reference.id, points: [], direction: 'free' };
  updateGrid(reference, { visible: true });
}

function paintGridLine(line, draft = false) {
  const reference = planeReferences.find(item => item.id === line.referenceId);
  if (!reference) return;
  const projected = gridLineProjection(line);
  const points = projected?.imagePoints ?? (draft ? line.points : []);
  if (!points.length) return;
  const pixels = points.map(imagePosition), color = areaColor(reference);
  ink.save();
  if (pixels.length === 2) {
    ink.lineWidth = draft ? 3 : 2;
    ink.strokeStyle = color;
    ink.beginPath();
    ink.moveTo(...pixels[0]);
    ink.lineTo(...pixels[1]);
    ink.stroke();
    if (showDimensions && projected) imageLabel(
      [(pixels[0][0] + pixels[1][0]) / 2, (pixels[0][1] + pixels[1][1]) / 2],
      '≈ ' + lengthLabel(projected.meters), color, [0, 1]);
  }
  if (draft) {
    for (const [i, [x, y]] of pixels.entries()) {
      ink.fillStyle = color;
      ink.beginPath();
      ink.arc(x, y, 5, 0, Math.PI * 2);
      ink.fill();
      imageLabel(pixels[i], i ? 'B' : 'A', color);
    }
  }
  ink.restore();
}

function paintGrid(reference) {
  const color = areaColor(reference);
  const active = gridReference() === reference;
  const { calibration, points } = reference;
  function line(a, b, color, extend = false) {
    if (!a || !b) return;
    let [x, y] = imagePosition(a), [u, v] = imagePosition(b);
    const length = Math.hypot(u - x, v - y);
    if (length < 1e-4) return;
    if (extend) {
      const dx = (u - x) / length * 4000, dy = (v - y) / length * 4000;
      x -= dx; y -= dy; u += dx; v += dy;
    }
    ink.strokeStyle = color;
    ink.beginPath();
    ink.moveTo(x, y);
    ink.lineTo(u, v);
    ink.stroke();
  }
  function gridText(point, label, color) {
    if (!point) return;
    imageLabel(imagePosition(point), label, color, [0, -1]);
  }
  ink.save();
  ink.lineWidth = 1;
  const { widthMeters: w, heightMeters: h } = calibration;
  const extent = settingsForGrid(reference).extent;
  const start = (1 - extent) / 2, end = 1 - start;
  function gridLine(x1, y1, x2, y2, stroke) {
    let a = imageFromPlane(calibration, x1, y1), b = imageFromPlane(calibration, x2, y2);
    if (Boolean(a) !== Boolean(b)) {
      let valid = a ? 0 : 1, invalid = 1 - valid;
      let boundary;
      for (let k = 0; k < 12; k++) {
        const t = (valid + invalid) / 2;
        const point = imageFromPlane(calibration, x1 + t * (x2 - x1), y1 + t * (y2 - y1));
        if (point) { valid = t; boundary = point; }
        else invalid = t;
      }
      if (!a) a = boundary;
      else b = boundary;
    }
    line(a, b, stroke);
  }
  for (let i = Math.ceil(start * 4); i <= end * 4; i++) {
    const x = w * i / 4, y = h * i / 4;
    gridLine(x, h * start, x, h * end, color + 'a0');
    gridLine(w * start, y, w * end, y, color + 'a0');
  }
  for (const fixed of [start, end]) {
    gridLine(w * fixed, h * start, w * fixed, h * end, color);
    gridLine(w * start, h * fixed, w * end, h * fixed, color);
  }
  if (!active || gridDraft) {
    ink.restore();
    for (const item of gridLines.filter(item => item.referenceId === reference.id && item.id !== gridDraft?.id)) paintGridLine(item);
    return;
  }
  ink.setLineDash([4, 4]);
  ink.lineWidth = 1.8;
  const [vx, vy] = planeVanishingPoints(points);
  line(points[0], points[1], '#b7fa43', true);
  line(points[0], points[3], '#86e6f3', true);
  gridText(points[1], 'X', '#b7fa43');
  gridText(points[3], 'Y', '#86e6f3');
  gridText(vx, 'ÚX', '#b7fa43');
  gridText(vy, 'ÚY', '#86e6f3');
  const pose = comparisonFor(reference).pose;
  if (pose?.cameraFrame) {
    const view = single.views[0], [fx, , cx, , fy, cy] = view.intrinsics;
    const origin = cameraPointOnPlane(view, pose.cameraFrame, points[0]);
    if (origin) {
      const end = origin.map((value, i) => value + pose.cameraFrame.normal[i] * Math.min(w, h) / 2);
      if (end[2] > 0) {
        const projected = { x: (fx * end[0] / end[2] + cx) / view.width, y: (fy * end[1] / end[2] + cy) / view.height };
        line(points[0], projected, '#ffd19b');
        gridText(projected, 'Z', '#ffd19b');
        const [nx, ny, nz] = pose.cameraFrame.normal;
        if (Math.abs(nz) > 1e-8) gridText({ x: (fx * nx / nz + cx) / view.width,
          y: (fy * ny / nz + cy) / view.height }, 'ÚZ', '#ffd19b');
      }
    }
  }
  ink.setLineDash([9, 3]);
  const selected = gridSegment(reference);
  if (selected) line(...selected, '#fff0bd', true);
  ink.restore();
  for (const item of gridLines.filter(item => item.referenceId === reference.id)) paintGridLine(item);
}

$('grid-toggle').onclick = () => {
  gridVisible = !gridVisible;
  gridDraft = undefined;
  const reference = gridReference();
  if (gridVisible && reference && !planeReferences.some(item => settingsForGrid(item).visible)) {
    updateGrid(reference, { visible: true });
  } else render();
};
$('grid-reference').onchange = event => {
  gridId = event.target.value;
  render();
};
$('grid-edge').onchange = event => {
  gridEdge = event.target.value;
  render();
};

$('grid-line-new').onclick = () => startGridLine(gridReference());
$('grid-line-cancel').onclick = () => {
  gridDraft = undefined;
  render();
};
$('grid-line-save').onclick = () => {
  if (!gridDraft || !gridLineProjection(gridDraft)) return;
  const saved = { ...gridDraft, id: gridDraft.id ?? crypto.randomUUID() };
  gridLines = gridDraft.id ? gridLines.map(item => item.id === saved.id ? saved : item) : [...gridLines, saved];
  gridDraft = undefined;
  render();
};
for (const button of document.querySelectorAll('[data-grid-direction]')) button.onclick = () => {
  if (!gridDraft) return;
  gridDraft.direction = button.dataset.gridDirection;
  render();
};

function paintAreas() {
  const assessments = areaCalibration().areas;
  for (const reference of planeReferences) {
    if (scaling && editingAreaId === reference.id) continue;
    const assessment = assessments.find(area => area.id === reference.id);
    const color = areaColor(reference);
    ink.save();
    ink.strokeStyle = color;
    ink.lineWidth = measureMode === 'plane' && reference === planeReference ? 2.8 : 1.8;
    if (!reference.enabled || assessment.issue && assessment.issue !== 'waiting') ink.setLineDash([5, 4]);
    ink.beginPath();
    for (const [i, point] of reference.points.entries()) {
      const x = box.x + point.x * box.width, y = box.y + point.y * box.height;
      if (i === 0) ink.moveTo(x, y);
      else ink.lineTo(x, y);
    }
    ink.closePath();
    ink.fillStyle = color;
    ink.globalAlpha = .16;
    ink.fill();
    ink.globalAlpha = 1;
    ink.stroke();
    const label = areaLabelPoint(reference);
    ink.fillRect(label.x - 11, label.y - 10, 22, 20);
    ink.fillStyle = '#09190f';
    ink.textAlign = 'center';
    ink.textBaseline = 'middle';
    ink.font = 'bold 13px system-ui';
    ink.fillText(reference.number, label.x, label.y);
    ink.restore();
    if (showDimensions && reviewingAreas) {
      const { widthMeters, heightMeters } = reference.calibration;
      edgeLabels(reference.points, [widthMeters, heightMeters, widthMeters, heightMeters], color);
    }
  }
}

function duplicateArea(corners, references = planeReferences) {
  return references.some(reference => reference.id !== editingAreaId && corners.every(point =>
    reference.points.some(other => Math.hypot(point.x - other.x, point.y - other.y) < .027)));
}

function simpleButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = action;
  return button;
}

function renderAreas() {
  const result = areaCalibration();
  $('area-analyze').hidden = Boolean(single);
  $('area-analyze').disabled = busy;
  $('area-count').textContent = planeReferences.length ? 'Použito ' + result.used + ' z ' + planeReferences.length : '';
  $('area-review-note').textContent = !planeReferences.length ? 'Přidejte známou plochu. Pro srovnání zvolte předměty v různých vzdálenostech.' :
    result.disagreement ? 'Plochy se neshodují. Zkontrolujte rohy nebo přidejte další nezávislou plochu.' :
    !single ? 'Společné měřítko bude dostupné po výpočtu hloubky.' :
    rangeEnabled && rangeCalibrations().one?.factor ? 'Pro měření má přednost ruční hloubková kalibrace.' : '';
  const open = new Set([...$('area-list').querySelectorAll('details[open]')].map(row => row.dataset.id));
  const rows = planeReferences.map(reference => {
    const fit = result.areas.find(area => area.id === reference.id);
    const row = document.createElement('details');
    row.className = 'area-row';
    row.dataset.id = reference.id;
    row.open = open.has(reference.id);
    const summary = document.createElement('summary');
    const marker = document.createElement('span');
    marker.className = 'area-marker';
    marker.style.background = areaColor(reference);
    marker.textContent = reference.number;
    const title = document.createElement('span');
    title.className = 'area-row-name';
    const name = document.createElement('strong');
    name.textContent = areaName(reference);
    const dimensions = document.createElement('small');
    dimensions.textContent = dimensionsLabel({ kind: 'rectangle', ...reference.calibration });
    title.append(name, dimensions);
    const state = document.createElement('span');
    state.className = 'area-row-state';
    state.textContent = fit.accepted ? 'Použito' : fit.issue === 'waiting' ? 'Čeká' :
      fit.issue === 'disabled' ? 'Vypnuto' : 'Prověřit';
    state.toggleAttribute('data-review', !fit.accepted);
    summary.append(marker, title, state);

    const body = document.createElement('div');
    body.className = 'area-detail';
    const planeState = document.createElement('strong');
    planeState.className = 'area-plane-state';
    planeState.textContent = 'Platná rovina pro měření délky a plochy';
    const description = document.createElement('p');
    const shared = result.factor && fit.relative ? result.factor * fit.relative : null;
    const target = fit.manualEnabled ? fit.manualMeters : shared;
    const delta = target && fit.perspectiveMeters ? Math.abs(fit.perspectiveMeters / target - 1) : null;
    const sources = fit.pose ? [
      'Z rohů ' + formatted(fit.perspectiveMeters),
      target ? (fit.manualEnabled ? 'Ruční kalibrace ' : 'Společné měřítko ') + formatted(target) : ''
    ].filter(Boolean).join(' · ') : '';
    const reason = areaReasons[fit.issue] ?? 'Plocha se používá pro společné měřítko';
    description.textContent = reason + (delta != null && fit.issue ? ' · rozdíl ' + times.format(delta * 100) + ' %' : '') +
      (sources ? '. ' + sources : '');
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(simpleButton('Upravit rohy', () => editArea(reference)),
      simpleButton(reference.enabled ? 'Vypnout' : 'Zapnout', () => {
        const updated = { ...reference, enabled: !reference.enabled };
        planeReferences = planeReferences.map(item => item === reference ? updated : item);
        if (planeReference === reference) planeReference = updated;
        render();
      }));
    if (planeReference !== reference || measureMode !== 'plane') actions.append(simpleButton('Měřit v rovině', () => {
      selectPlane(reference);
      setMode('plane');
      reviewingAreas = false;
      render();
    }));
    if (fit.pose) actions.append(simpleButton(localReferenceId === reference.id ? 'Zrušit lokální odhad' : 'Použít lokálně', () => {
      localReferenceId = localReferenceId === reference.id ? undefined : reference.id;
      render();
    }));
    actions.append(simpleButton('Odebrat', () => {
      if (localReferenceId === reference.id) localReferenceId = undefined;
      gridLines = gridLines.filter(item => item.referenceId !== reference.id);
      gridSettings.delete(reference.id);
      planeReferences = planeReferences.filter(item => item !== reference);
      if (planeReference === reference) {
        selectPlane(planeReferences[0]);
      }
      render();
    }));
    body.append(planeState, description, actions);
    row.append(summary, body);
    return row;
  });
  $('area-list').replaceChildren(...rows);
}

function editArea(reference) {
  gridDraft = undefined;
  reviewingAreas = false;
  fromAreaReview = true;
  if (measureMode !== 'plane') {
    returnFromArea = measureMode;
    setMode('plane');
  }
  openScale(reference);
}

$('area-analyze').onclick = () => {
  if (!busy && !single && frame) infer();
};
$('workspace-toggle').onclick = () => {
  reviewingAreas = !reviewingAreas;
  gridDraft = undefined;
  render();
};
$('areas-done').onclick = () => {
  reviewingAreas = false;
  gridDraft = undefined;
  render();
};
$('area-add').onclick = () => {
  editArea(null);
  openObjectLibrary();
};

function frameSignature() {
  const ratio = 140 / Math.max(frame.width, frame.height);
  const canvas = thumbnail(frame, Math.round(frame.width * ratio), Math.round(frame.height * ratio));
  return sceneSignature(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
}

function sceneInputs() {
  const fit = calibrateRanges(single && (point => depthPoint(single.views[0], point)), rangeReferences);
  const ranges = rangeEnabled && fit && !fit.uncertain ? rangeReferences.filter(reference => !reference.control) : [];
  const usable = areaCalibration().areas.filter(area => area.accepted).map(area => area.id);
  const areas = planeReferences.filter(area => usable.includes(area.id));
  return { ranges, areas, eligible: ranges.length >= 2 || areas.length >= 2 };
}

function removeSceneAreas() {
  for (const reference of planeReferences.filter(item => item.profileId)) gridSettings.delete(reference.id);
  planeReferences = planeReferences.filter(reference => !reference.profileId);
  gridLines = gridLines.filter(line => planeReferences.some(reference => reference.id === line.referenceId));
  if (!planeReferences.includes(planeReference)) selectPlane(planeReferences[0]);
}

function useSceneProfile(profile, onCapture = false) {
  const shift = matchScene(profile.signature, frameSignature());
  if (!shift) return 'Záběr se s profilem neshoduje. Zkuste stejné místo, výřez a objektiv.';
  const ranges = profile.ranges.flatMap(item => {
    const point = moveScenePoint(item.point, shift);
    return point ? [{ ...item, point }] : [];
  });
  const retained = planeReferences.filter(item => !item.profileId);
  const areas = profile.areas.flatMap(item => {
    const corners = item.points.map(point => moveScenePoint(point, shift));
    if (corners.some(point => !point) || duplicateArea(corners, retained)) return [];
    const calibration = calibratePlane(corners, item.widthMeters, item.heightMeters);
    if (!calibration) return [];
    return [{ ...item, id: crypto.randomUUID(), points: corners, calibration, enabled: true,
      profileId: profile.id, recognition: 'profile' }];
  });
  if (ranges.length < 2 && areas.length < 2 && retained.length + areas.length < 2) {
    return 'Ve výřezu zbylo příliš málo použitelných referencí.';
  }
  removeSceneAreas();
  for (const area of areas) area.number = nextAreaNumber++;
  planeReferences = [...planeReferences, ...areas];
  if (!planeReference) selectPlane(planeReferences[0]);
  appliedScene = { id: profile.id, name: profile.name, ranges: ranges.length >= 2 ? ranges : [], shift: { x: shift.x, y: shift.y },
    error: shift.error };
  validation.camera = validation.pair = validation.plane = null;
  log('profile', profile.name + ' · ' + areas.length + ' ploch');
  if (!onCapture) {
    if (!single && !busy) infer();
    render();
  }
  return '';
}

function renderSceneProfiles(message = '') {
  const profiles = readSceneProfiles(libraryStorage);
  $('scene-save').disabled = !sceneInputs().eligible;
  $('scene-requirements').textContent = $('scene-save').disabled ?
    'K uložení přidejte alespoň dvě shodné plochy nebo dva spolehlivé ruční body.' : '';
  $('scene-status').textContent = message || (appliedScene ? 'Použitý profil: ' + appliedScene.name : '');
  const rows = profiles.map(profile => {
    const row = document.createElement('div');
    row.className = 'scene-profile-row';
    const action = simpleButton(profile.name + (profile.automatic ? ' · automaticky' : ''), () => {
      try {
        const problem = useSceneProfile(profile);
        if (problem) renderSceneProfiles(problem);
        else $('scene-dialog').close();
      } catch {
        renderSceneProfiles('Profil se nepodařilo otevřít.');
      }
    });
    action.setAttribute('aria-label', 'Použít profil ' + profile.name);
    const remove = simpleButton('Odebrat', () => {
      try {
        libraryStorage.setItem(SCENES_KEY, JSON.stringify(profiles.filter(item => item.id !== profile.id)));
        if (appliedScene?.id === profile.id) {
          appliedScene = undefined;
          removeSceneAreas();
          render();
        }
        renderSceneProfiles('Profil byl odebrán.');
      } catch {
        renderSceneProfiles('Profil se nepodařilo odebrat.');
      }
    });
    remove.setAttribute('aria-label', 'Odebrat profil ' + profile.name);
    row.append(action, remove);
    return row;
  });
  if (appliedScene) rows.push(simpleButton('Odpojit aktuální profil', () => {
    appliedScene = undefined;
    removeSceneAreas();
    render();
    renderSceneProfiles('Profil byl odpojen.');
  }));
  $('scene-list').replaceChildren(...rows);
}

$('scene-open').onclick = $('range-scenes').onclick = () => {
  $('scene-name').value = appliedScene?.name ?? '';
  $('scene-automatic').checked = readSceneProfiles(libraryStorage).some(profile => profile.id === appliedScene?.id && profile.automatic);
  renderSceneProfiles();
  $('scene-dialog').showModal();
};

$('scene-save-form').onsubmit = event => {
  event.preventDefault();
  const name = $('scene-name').value.trim();
  const { ranges, areas, eligible } = sceneInputs();
  if (!name || !eligible) return;
  const profiles = readSceneProfiles(libraryStorage);
  const existing = profiles.find(profile => profile.name.toLocaleLowerCase('cs') === name.toLocaleLowerCase('cs'));
  if (!existing && profiles.length >= 8) {
    renderSceneProfiles('Je uloženo osm profilů. Před uložením dalšího jeden odeberte.');
    return;
  }
  try {
    const automatic = $('scene-automatic').checked;
    const profile = { id: existing?.id ?? crypto.randomUUID(), name, signature: frameSignature(), ranges, automatic,
      areas: areas.map(area => ({ name: area.name, objectId: area.objectId, points: area.points,
        widthMeters: area.calibration.widthMeters, heightMeters: area.calibration.heightMeters, orientationLocked: area.orientationLocked })) };
    const otherProfiles = profiles.filter(item => item !== existing)
      .map(item => automatic && item.automatic ? { ...item, automatic: false } : item);
    libraryStorage.setItem(SCENES_KEY, JSON.stringify([...otherProfiles, profile]));
    renderSceneProfiles('Profil byl uložen v tomto zařízení.');
  } catch {
    renderSceneProfiles('Profil se nepodařilo uložit.');
  }
};

function openScale(reference = planeReference) {
  if (measureMode === 'plane') {
    clearSnap();
    editingAreaId = reference?.id;
    calibrationView = 0;
    loadObjectSelection(reference?.objectId);
    orientationLocked = Boolean(reference?.orientationLocked);
    snapOrigin = reference?.snapOrigin;
    anchors = reference?.points.map(point => ({ ...point })) ?? [];
    const rectangle = reference?.calibration;
    $('plane-width').value = rectangle ? String(rectangle.widthMeters * 100).replace('.', ',') : '';
    $('plane-height').value = rectangle ? String(rectangle.heightMeters * 100).replace('.', ',') : '';
  } else {
    loadSegment(Math.min(editingSegment, references.length));
  }
  scaling = true;
  render();
}
function beginCalibrationEditor() {
  gridDraft = undefined;
  editorFromWorkspace = reviewingAreas;
  priorMeasureMode = measureMode;
  reviewingAreas = false;
  if (measureMode === 'plane') setMode('camera');
}
function finishCalibrationEditor() {
  if (!editorFromWorkspace) return;
  reviewingAreas = true;
  editorFromWorkspace = false;
  if (priorMeasureMode) setMode(priorMeasureMode);
  priorMeasureMode = undefined;
}
$('scale').onclick = () => {
  beginCalibrationEditor();
  openScale();
};
$('depth-toggle').onclick = () => {
  showDepth = !showDepth;
  render();
};
$('segment-select').onchange = event => {
  loadSegment(Number(event.target.value));
  render();
};
$('calibration-view').onchange = event => {
  segmentFrames[calibrationView] = anchors;
  calibrationView = Number(event.target.value);
  snapProposal = undefined;
  snapNote = surfaceSide ? 'Přichycená hrana. Tečkovaná čára označuje stranu pro odhad hloubky.' : '';
  anchors = segmentFrames[calibrationView];
  view = initialView();
  render();
};
$('skip-anchors').onclick = () => {
  if (calibrationView === 0) return;
  anchors = [];
  render();
};
$('suggest-anchors').onclick = () => {
  const first = segmentFrames[0];
  if (!series || !calibrationView || first.length !== 2) return;
  const suggestions = first.map(point =>
    suggestCorrespondence(series.views[0], series.views[calibrationView], point));
  if (suggestions.every(Boolean)) {
    anchors = suggestions;
    status('Zkontrolujte konce A a B. Při uložení úseku se body potvrdí.');
    render();
  } else status('Spolehlivou dvojici se nepodařilo najít. Označte oba konce ručně.');
};
$('remove-segment').onclick = () => {
  if (editingSegment >= references.length) return;
  references = references.filter((_, i) => i !== editingSegment);
  loadSegment(Math.min(editingSegment, references.length));
  render();
};
$('cancel-scale').onclick = () => {
  scaling = false;
  reviewingAreas = fromAreaReview;
  fromAreaReview = false;
  editingAreaId = undefined;
  if (returnFromArea) {
    setMode(returnFromArea);
    returnFromArea = null;
  }
  finishCalibrationEditor();
  if (calibrationView) view = initialView();
  calibrationView = 0;
  if (!busy) status();
  render();
};
$('plane-width').oninput = $('plane-height').oninput = render;
$('scale-form').onsubmit = event => {
  event.preventDefault();
  if (measureMode === 'plane') {
    if (snapProposal?.automatic) {
      snapOrigin = anchors.length === 4 ? anchors : undefined;
      anchors = snapProposal.points;
      snapProposal = undefined;
    }
    const calibration = draftPlane();
    if (!calibration || snapProposal) return;
    if (duplicateArea(anchors)) {
      $('object-message').textContent = 'Tato plocha už je mezi referencemi.';
      return;
    }
    const named = activeReferenceName();
    const previous = planeReferences.find(reference => reference.id === editingAreaId);
    const saved = { id: previous?.id ?? crypto.randomUUID(), number: previous?.number ?? nextAreaNumber++,
      enabled: previous?.enabled ?? true, points: anchors, calibration,
      name: named, objectId: named ? objectId : null, snapOrigin, automatic: autoArea, orientationLocked };
    planeReferences = previous ? planeReferences.map(reference => reference === previous ? saved : reference) :
      [...planeReferences, saved];
    selectPlane(saved);
    editingAreaId = undefined;
    reviewingAreas = fromAreaReview;
    fromAreaReview = false;
    log('scale', 'Rovina · ' + times.format(calibration.widthMeters * 100) + ' × ' +
      times.format(calibration.heightMeters * 100) + ' cm');
  } else {
    segmentFrames[calibrationView] = anchors;
    const [first, ...matches] = segmentFrames;
    const meters = metersFrom('known');
    if (!(meters > 0) || !Number.isFinite(meters) || first.length !== 2 ||
        matches.some(pair => pair.length === 1) ||
        Math.hypot((first[0].x - first[1].x) * frame.width, (first[0].y - first[1].y) * frame.height) <
          Math.max(frame.width, frame.height) * .02) {
      status('Označte dva dostatečně vzdálené body na prvním záběru a zadejte kladnou délku. V dalších záběrech potvrďte oba konce, nebo použijte Zakryto.');
      return;
    }
    if (references.some((item, i) => i !== editingSegment && repeatsReference(first, item, frame.width, frame.height))) {
      status('Tento úsek už je uložený. Zvolte jinou dvojici bodů.');
      return;
    }
    if (snapProposal) return;
    const named = activeReferenceName();
    const next = { points: first, matches, meters, name: named, objectId: named ? objectId : null };
    if (surfaceSide) Object.assign(next, { surfaceSide, snapOrigin });
    references = references.toSpliced(editingSegment, editingSegment < references.length ? 1 : 0, next);
    log('scale', 'Úsek ' + (editingSegment + 1) + ' · ' + times.format(meters * 100) + ' cm');
  }
  scaling = false;
  if (returnFromArea) {
    setMode(returnFromArea);
    returnFromArea = null;
    if (!single && !busy) {
      finishCalibrationEditor();
      infer();
      return;
    }
  }
  finishCalibrationEditor();
  if (calibrationView) view = initialView();
  calibrationView = 0;
  if (!busy) status();
  render();
};
$('retry').onclick = infer;
new ResizeObserver(paint).observe(stage);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) scan.pause();
  if (document.hidden && (stream || starting)) {
    stopCamera();
    render();
  }
});
const lifecycle = {
  start() { main.hidden = false; render(); },
  pause() { scan.pause(); stopCamera(); render(); },
  stop() { scan.pause(); reset(); cancelAnalysis(); if (dialog.open) dialog.close(); if (exportDialog.open) exportDialog.close(); if ($('object-dialog').open) $('object-dialog').close(); main.hidden = true; },
};
if (host && window.parent !== window) host.register(lifecycle);
else lifecycle.start();
