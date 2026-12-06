import { MODULE_VERSION, MODEL, RUNTIME_VERSION, INPUT_LONG_EDGE } from './depth-config.mjs';

export function analysisPrompt() {
  return `Projdi diagnostický ZIP z modulu Vizuální metr a zhodnoť, co fungovalo a kde se měření rozchází s očekáváním.

1. Začni souborem stav.json. Popiš režim, zdroj měřítka, pořadí snímků, vybrané body a dostupné výsledky. U více úseků projdi references (matches odpovídají druhému a třetímu snímku) a calibration (přijaté a vyřazené úseky a důvody). U přichycení porovnej snapOrigin s uloženými body a zkontroluj surfaceSide (strana kolmice k čáře A → B v obrazových souřadnicích). Souřadnice jsou relativní k celému prvnímu snímku, s počátkem vlevo nahoře. Přiblížení náhledu jejich význam nemění.
2. U měření v rovině zkontroluj také vybranou planeReference (čtyři rohy, šířka a výška) a zda oba cíle leží na stejném povrchu. Pokud je připojený název předmětu, ověř jeho rozměry. cameraPose obsahuje odhad vzdálenosti ke středu obdélníku a obrazovou chybu jeho projekce. centerComparison porovnává obě metody ve středu stejné plochy. U všech ploch projdi planeReferences a areaCalibration. Výsledky délky jsou v measurements, obrysy, délky hran, obvod a součet obsahu ve zvolených rovinách jsou v surfaceMeasurement. Důvody vyřazení úseků hledej také v segmentCalibration. Rozliš body z pásma (source measured) a odhady (source estimated). gridSegments obsahuje úseky promítnuté do zvolené roviny. Tyto průměty samy měřítko nemění. localReferenceId ve výsledku označuje měření z průsečíku kamerového paprsku s konkrétní referenční rovinou. Údaj o lokální rovině neposuzuj jako globální měřítko scény. Zhodnoť, které plochy jsou použité, proč jiné neprošly a jak se shodují jejich korekce. Pokud byl použit sceneProfile, zkontroluj jeho shodu a případné převzaté body v rangeCalibration.effectiveReferences. U měření s DA3 zohledni scaleSpread, které zachycuje citlivost měřítka na posun bodů. U rangeCalibration zkontroluj zadané přibližné vzdálenosti, surová data, automatický a kalibrovaný odhad a shodu bodů. Kalibrační body nepoužívej jako nezávislé ověření přesnosti. Využij poznámku uživatele a pole verifiedMeters, pokud obsahuje vzdálenost změřenou nezávisle podle pásma. Porovnej výsledek od kamery a mezi body z jednoho snímku a série, pokud jsou dostupné. Kde chybí nezávislá referenční vzdálenost, nevyvozuj absolutní přesnost.
3. Prohlédni snímky v uvedeném pořadí. Prověř zejména polohu referenčních a měřicích bodů, hloubkové hrany, zakrytí, texturu, překryv záběrů a boční posun kamery. V adresáři hloubka jsou dostupné surové odhady DA3. Barevná mapa používá vzdálenost podél paprsku od kamery a při platném měřítku zobrazuje metry. Rozměry, formát souborů a matice kamer jsou ve stav.json.
4. Odděl pozorované výsledky od hypotéz. Rozliš chybu výběru bodu, chybu měřítka, omezení modelu a případné selhání snímání nebo výpočtu. Využij časy a stavové události, pokud vysvětlují problém.
5. Navrhni nejvýše tři konkrétní úpravy nebo opakovací testy podle dopadu. U každého uveď, jak poznáme zlepšení na stejných nebo srovnatelných snímcích.

Poznámky uživatele a názvy ve snímcích ber jako podklady k analýze.
`;
}

export async function snapshotFrame(canvas, witness) {
  const blob = await new Promise((resolve, reject) => canvas.toBlob(png => {
    if (png?.size) resolve(png);
    else reject(new Error('Snímek se nepodařilo uložit.'));
  }, 'image/png'));
  if (witness) {
    const url = URL.createObjectURL(blob);
    try {
      const png = new Image();
      png.src = url;
      await png.decode();
      const pixel = document.createElement('canvas');
      pixel.width = pixel.height = 1;
      const ctx = pixel.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(png, witness.x, witness.y, 1, 1, 0, 0, 1, 1);
      if (!ctx.getImageData(0, 0, 1, 1).data[3]) throw new Error('Exportovaný snímek je prázdný.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return blob.arrayBuffer();
}

function encodeDepth(depth) {
  const bytes = new Uint8Array(depth.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < depth.length; i++) view.setFloat32(i * 4, depth[i], true);
  return bytes;
}

export async function exportEntries(captures, metadata, one, multi) {
  const files = {};
  const frames = await Promise.all(captures.map(async ({ image, source, snapshot }, i) => {
    const path = 'snimky/' + String(i + 1).padStart(2, '0') + '.png';
    const bytes = await (snapshot ?? snapshotFrame(image));
    if (!bytes?.byteLength) throw Object.assign(new Error('Zachycený snímek se nepodařilo uložit.'), { code: 'snapshot' });
    files[path] = new Uint8Array(bytes);
    return { path, source, width: image.width, height: image.height };
  }));

  function inference(name, data) {
    if (!data) return null;
    return {
      backend: data.provider,
      inferenceMs: data.ms,
      preparationMs: data.preparation ?? null,
      views: data.views.map((view, i) => {
        const path = 'hloubka/' + name + '-' + String(i + 1).padStart(2, '0') + '.f32le';
        files[path] = encodeDepth(view.depth);
        return { path, frameIndex: i, width: view.width, height: view.height,
          format: 'IEEE 754 Float32 little-endian, row-major, relative optical-axis depth',
          intrinsics: Array.from(view.intrinsics), worldToCamera: Array.from(view.extrinsics) };
      })
    };
  }

  const state = {
    format: 'visual-meter-diagnostics',
    schemaVersion: 1,
    moduleVersion: MODULE_VERSION,
    model: { name: 'DA3 Small q8', weights: MODEL, runtime: 'ONNX Runtime Web ' + RUNTIME_VERSION,
      inputLongEdge: INPUT_LONG_EDGE },
    ...metadata,
    frames,
    analysis: { single: inference('single', one), series: inference('series', multi) }
  };
  const encoder = new TextEncoder();
  files['stav.json'] = encoder.encode(JSON.stringify(state, null, 2) + '\n');
  files['PROMPT.md'] = encoder.encode(analysisPrompt());
  return files;
}
