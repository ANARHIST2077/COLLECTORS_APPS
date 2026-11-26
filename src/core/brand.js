// Производитель машинок (Hot Wheels, Pop Race…) — чистый JS, без Node и DOM.
// Список хранится вместе с коллекцией, поэтому уезжает на другие устройства при синхронизации.

export const SHORT_MAX = 4;

// Сокращение по умолчанию: первые буквы слов («Hot Wheels» → «HW», «Matchbox» → «MAT»)
export function suggestShort(name) {
  const words = (name || '').trim().split(/[\s\-_.]+/).filter(Boolean);
  if (!words.length) return '';
  const short = words.length > 1 ? words.map(w => w[0]).join('') : words[0].slice(0, 3);
  return short.toUpperCase().slice(0, SHORT_MAX);
}

export function normalizeShort(short, name) {
  const s = (short || '').trim().toUpperCase().slice(0, SHORT_MAX);
  return s || suggestShort(name);
}

export function createBrand({ name, short }) {
  const cleanName = (name || '').trim();
  return { id: crypto.randomUUID(), name: cleanName, short: normalizeShort(short, cleanName) };
}

export function fromStoredBrand(raw) {
  const brand = createBrand({ name: raw.name, short: raw.short });
  if (typeof raw.id === 'string' && raw.id) brand.id = raw.id;
  return brand;
}
