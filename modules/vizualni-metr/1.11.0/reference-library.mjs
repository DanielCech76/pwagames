export const A4 = Object.freeze({ id: 'a4', name: 'List A4', kind: 'rectangle', widthMeters: .210, heightMeters: .297 });
export const LIBRARY_KEY = 'reference-objects-v1';

function validLength(value) {
  return Number.isFinite(value) && value > 0;
}

function validObject(item) {
  return item && typeof item.id === 'string' && typeof item.name === 'string' && item.name.length > 0 &&
    (item.kind === 'segment' && validLength(item.meters) ||
      item.kind === 'rectangle' && validLength(item.widthMeters) && validLength(item.heightMeters));
}

export function readReferenceLibrary(storage) {
  try {
    const saved = JSON.parse(storage.getItem(LIBRARY_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter(item => validObject(item) && item.id !== A4.id) : [];
  } catch {
    return [];
  }
}

export function storeReferenceObject(storage, entries, draft, selectedId, newId) {
  const name = draft.name.trim();
  const existing = entries.find(item => item.id === selectedId);
  const object = { ...draft, name, id: existing?.id ?? newId };
  if (!validObject(object)) return { issue: 'dimensions' };
  const duplicate = entries.some(item => item.id !== object.id && item.kind === object.kind &&
    item.name.toLocaleLowerCase('cs') === name.toLocaleLowerCase('cs'));
  if (duplicate) return { issue: 'name' };
  const next = existing ? entries.map(item => item.id === object.id ? object : item) : [...entries, object];
  storage.setItem(LIBRARY_KEY, JSON.stringify(next));
  return { entries: next, object };
}
