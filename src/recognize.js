// Распознавание машинки по фото. Два режима:
//   google — полуавтомат: фото открывается в Google Lens в браузере, запрос копируется в буфер,
//            пользователь вставляет его, копирует ответ — приложение разбирает ответ из буфера;
//   api    — автоматически через Gemini API (нужен ключ, работающий в регионе пользователя).
// В обоих случаях получаются название, производитель, годы и ссылки на фото — из них черновик карточки.
// Пользователю внутренняя работа не показывается — только этапы (см. ScanSheet.vue).
import { collection, activeCars } from './collection.js';
import { storage } from './storage/index.js';
import { suggestShort } from './core/brand.js';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
// Сначала — постоянный псевдоним «последняя Flash», если его нет — конкретная версия
// Модели Google регулярно меняет и отключает старые, у разных моделей разные бесплатные лимиты.
// Поэтому: сначала та, что сработала в прошлый раз, затем постоянные псевдонимы «последняя Flash»,
// а если не вышло — спрашиваем у Google список доступных ключу моделей и пробуем свежие Flash.
const ALIASES = ['gemini-flash-latest', 'gemini-flash-lite-latest'];
const MAX_ATTEMPTS = 6; // запросов с поиском Google, потом — до 3 без поиска
const MODEL_KEY = 'geminiModel';
const TIMEOUT_MS = 90_000;
const MAX_SIDE = 1280; // фото уменьшается перед отправкой — быстрее и дешевле, распознаётся так же

// detail — точный ответ Google, показывается мелко под ошибкой
export class RecognizeError extends Error {
  constructor(message, detail = '') {
    super(message);
    this.detail = detail;
  }
}

// ====== Настройки ======
export async function loadAiKey() {
  return (await storage.loadSettings()).geminiKey ?? '';
}

export async function saveAiKey(key) {
  const s = await storage.loadSettings();
  await storage.saveSettings({ ...s, geminiKey: key.trim() });
  forgetMode(); // у нового ключа могут быть другие доступные модели
}

// Режим распознавания: 'google' (по умолчанию) или 'api'
export async function loadRecognizeMode() {
  return (await storage.loadSettings()).recognizeMode === 'api' ? 'api' : 'google';
}

export async function saveRecognizeMode(mode) {
  const s = await storage.loadSettings();
  await storage.saveSettings({ ...s, recognizeMode: mode === 'api' ? 'api' : 'google' });
}

// ====== Режим «через Google» ======
// По этой фразе приложение отличает свой запрос в буфере от ответа Google
const PROMPT_MARK = 'Ответь строго в таком виде';

export function buildGooglePrompt() {
  const brands = collection.brands.map(b => b.name).join(', ');
  return `Что это за коллекционная модель машинки на фото? Найди точное название модели (как в каталогах, латиницей), `
    + `производителя модельки (Hot Wheels, Matchbox, Mini GT, Tomica, Pop Race и т. п.), год выпуска этой модельки и год выпуска настоящей машины.`
    + (brands ? ` Производители в моей коллекции: ${brands} — если подходит один из них, напиши его так же.` : '')
    + ` ${PROMPT_MARK}, без другого текста, одним блоком кода — чтобы ответ копировался одной кнопкой:\n`
    + `НАЗВАНИЕ:\nПРОИЗВОДИТЕЛЬ:\nГОД МОДЕЛИ:\nГОД МАШИНЫ:\nФОТО: прямая ссылка на картинку этой модели (.jpg, .png или .webp)`;
}

// Значение строки «МЕТКА: значение» (метки — на русском или английском, допускается **жирный** markdown)
function field(text, labels) {
  const re = new RegExp(`^[\\s*#>•\\-]*(?:${labels})[ \\t*_]*[:：][ \\t*_]*(.*\\S)[ \\t]*$`, 'imu');
  const m = text.match(re);
  return m ? m[1].replace(/\*\*|__/g, '').replace(/\[\d+\]/g, '').trim() : '';
}

// Ответ Google из буфера → результат (как у Gemini API) или null, если в буфере не ответ
export function parseGoogleAnswer(text) {
  if (!text || text.includes(PROMPT_MARK)) return null;
  const name = field(text, 'НАЗВАНИЕ(?: МОДЕЛИ)?|NAME|MODEL NAME');
  if (!name || /^(не\s|неизвестно|unknown|n\/a)/i.test(name)) return null;
  const photo = field(text, 'ФОТО|ИЗОБРАЖЕНИЕ|PHOTO|IMAGE');
  const urls = [...(photo + '\n' + text).matchAll(/https:\/\/[^\s"'<>()\]]+/g)].map(m => m[0].replace(/[.,;]+$/, ''));
  return cleanResult({
    found: true,
    name,
    manufacturer: field(text, 'ПРОИЗВОДИТЕЛЬ|БРЕНД|MANUFACTURER|BRAND'),
    modelYear: field(text, 'ГОД МОДЕЛИ|ГОД ВЫПУСКА МОДЕЛ\S*|MODEL YEAR').match(/(19|20)\d\d/)?.[0],
    realYear: field(text, 'ГОД (?:РЕАЛЬНОЙ |НАСТОЯЩЕЙ )?МАШИНЫ|REAL YEAR|CAR YEAR').match(/(19|20)\d\d/)?.[0],
    confidence: 'medium',
    imageUrls: [...new Set(urls)]
  });
}

// ====== Подготовка снимка ======
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new RecognizeError('Не получилось открыть фото')); };
    img.src = url;
  });
}

// Уменьшенная копия в JPEG: { dataUrl, base64 }
export async function prepareImage(file) {
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  return { dataUrl, base64: dataUrl.split(',')[1] };
}

// ====== Запрос к Gemini ======
function buildPrompt(search) {
  const brands = collection.brands.map(b => b.name).join(', ');
  return `You are an expert on die-cast model cars (Hot Wheels, Matchbox, Mini GT, Majorette, Tomica, Pop Race and others).
The photo shows a die-cast model car, possibly in its blister package. Identify this exact model.
If the package is visible, read its text (model name, series, number, year).
${search ? 'Use Google Search (for example the Hot Wheels Wiki at hotwheels.fandom.com) to confirm' : 'Use your knowledge of die-cast catalogs (for example the Hot Wheels Wiki at hotwheels.fandom.com) to determine'} the model name, the manufacturer and the release year.
${brands ? `Manufacturers the user already collects: ${brands}. If the model is made by one of them, write the manufacturer exactly as listed.\n` : ''}
Reply with ONLY one JSON object, no markdown, no comments:
{"found": true,
 "name": "model name as in official catalogs, in Latin letters, e.g. \\"'89 Porsche 944 Turbo\\"",
 "manufacturer": "brand of the die-cast model, e.g. \\"Hot Wheels\\"",
 "modelYear": year this die-cast model version was released (number) or null,
 "realYear": year of the real car (number) or null,
 "confidence": "high" | "medium" | "low",
 "imageUrls": [up to 3 direct links to image files (.jpg, .png or .webp) showing this exact die-cast model; prefer images from static.wikia.nocookie.net]}
If there is no model car in the photo or it cannot be identified, reply {"found": false}.`;
}

function errorFromResponse(status, body) {
  const e = errorText(status, body);
  e.detail = [status, body?.error?.status, body?.error?.message].filter(Boolean).join(' · ').slice(0, 400);
  return e;
}

function errorText(status, body) {
  const reason = JSON.stringify(body?.error ?? '');
  if (/location is not supported/i.test(reason)) return new RecognizeError('Gemini недоступен в вашем регионе — включите VPN');
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(reason)) return new RecognizeError('Ключ Gemini не подходит — проверьте его в Настройках');
  if (status === 401 || status === 403) return new RecognizeError('Ключ Gemini не подходит или у него нет доступа — проверьте его в Настройках');
  if (status === 429) return new RecognizeError('Лимит запросов к Gemini на сегодня исчерпан — попробуйте позже');
  if (status >= 500) return new RecognizeError('Сервис Gemini сейчас перегружен — попробуйте ещё раз через минуту');
  return new RecognizeError(`Gemini ответил ошибкой ${status}`);
}

async function callGemini(key, model, body, signal) {
  let res;
  try {
    res = await fetch(`${API}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new RecognizeError('Нет связи с интернетом');
  }
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

// Текст ответа → объект (Gemini иногда оборачивает JSON в ```json … ```)
export function parseAnswer(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const cleanYear = v => {
  const n = parseInt(v, 10);
  return n >= 1900 && n <= new Date().getFullYear() + 1 ? n : null;
};

function cleanResult(raw) {
  if (!raw || raw.found === false || !String(raw.name || '').trim()) return { found: false };
  const urls = Array.isArray(raw.imageUrls) ? raw.imageUrls : [];
  return {
    found: true,
    name: String(raw.name).trim().slice(0, 120),
    manufacturer: String(raw.manufacturer || '').trim().slice(0, 60),
    modelYear: cleanYear(raw.modelYear),
    realYear: cleanYear(raw.realYear),
    confidence: ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'medium',
    imageUrls: urls.filter(u => typeof u === 'string' && /^https:\/\//.test(u) && !/grounding-api-redirect/.test(u)).slice(0, 3)
  };
}

// Спрашивает Gemini; signal — для отмены
export async function askGemini(base64, signal) {
  const key = await loadAiKey();
  if (!key) throw new RecognizeError('Добавьте ключ Gemini в Настройках');

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const both = AbortSignal.any([signal, timeout].filter(Boolean));
  const failures = []; // { model, search, status, detail }
  const tried = new Set();

  // Один запрос; null — эта модель/режим не подошли (причина — в failures)
  async function attempt(model, search) {
    const id = `${model}|${search}`;
    if (tried.has(id)) return null;
    tried.add(id);
    const body = {
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'image/jpeg', data: base64 } }, { text: buildPrompt(search) }] }],
      ...(search ? { tools: [{ google_search: {} }] } : {}),
      generationConfig: { temperature: 0.2 }
    };
    let res;
    try {
      res = await callGemini(key, model, body, both);
    } catch (err) {
      if (timeout.aborted) throw new RecognizeError('Gemini слишком долго не отвечает — попробуйте ещё раз');
      throw err;
    }
    // 404 — модели нет или она закрыта для новых ключей, 429 — лимит кончился или его нет на бесплатном тарифе
    if (res.status === 404 || res.status === 429) {
      failures.push({ model, search, status: res.status, detail: errorFromResponse(res.status, res.data).detail });
      return null;
    }
    if (res.status !== 200) throw errorFromResponse(res.status, res.data);
    rememberMode({ model, search });
    const text = (res.data?.candidates?.[0]?.content?.parts ?? []).map(p => p.text ?? '').join('');
    return cleanResult(parseAnswer(text));
  }

  // 1. То, что сработало в прошлый раз
  const last = rememberedMode();
  if (last) {
    const result = await attempt(last.model, last.search);
    if (result) return result;
  }

  // 2. С поиском Google: псевдонимы «последняя Flash», потом модели из списка Google
  //    (если в прошлый раз сработал только режим без поиска — сразу к шагу 3)
  if (last?.search !== false) {
    const queue = [...ALIASES];
    let discovered = false;
    while (tried.size < MAX_ATTEMPTS) {
      if (!queue.length) {
        if (discovered) break;
        discovered = true;
        queue.push(...await listFlashModels(key, both));
        if (!queue.length) break;
      }
      const result = await attempt(queue.shift(), true);
      if (result) return result;
    }
  }

  // 3. Без поиска: у бесплатного ключа поиск Google бывает недоступен, а обычные запросы — работают
  const noSearch = [...new Set([last?.model, ...failures.filter(f => f.status === 429).map(f => f.model), ...ALIASES])]
    .filter(Boolean).slice(0, 3);
  for (const model of noSearch) {
    const result = await attempt(model, false);
    if (result) return result;
  }

  const detail = failures.map(f => `${f.model}${f.search ? '' : ' (без поиска)'}: ${f.detail}`).join('\n');
  if (failures.some(f => f.status === 429)) {
    throw new RecognizeError('Google не даёт этому ключу бесплатных запросов к Gemini — подробности ниже', detail);
  }
  throw new RecognizeError('Подходящая модель Gemini не найдена', detail);
}

// Модели Flash, которые этот ключ может использовать: новые версии первыми, «lite» — после обычной
async function listFlashModels(key, signal) {
  try {
    const res = await fetch(`${API}?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal });
    if (!res.ok) return [];
    const { models = [] } = await res.json();
    const version = n => parseFloat(n.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
    return models
      .filter(m => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(n => /^gemini-\d+(\.\d+)?-flash(-lite)?(-preview(-[\d-]+)?)?$/.test(n))
      .sort((a, b) => version(b) - version(a)
        || a.includes('preview') - b.includes('preview')
        || a.includes('lite') - b.includes('lite'));
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return [];
  }
}

// Какая модель и режим (с поиском или без) сработали в прошлый раз
function rememberedMode() {
  try {
    const m = JSON.parse(localStorage.getItem(MODEL_KEY));
    return m?.model ? m : null;
  } catch { return null; }
}
function rememberMode(mode) {
  try { localStorage.setItem(MODEL_KEY, JSON.stringify(mode)); } catch { /* не страшно — в следующий раз подберётся заново */ }
}
function forgetMode() {
  try { localStorage.removeItem(MODEL_KEY); } catch { /* не страшно */ }
}

// ====== Фото для карточки ======
// Первая ссылка, которая действительно скачалась как картинка → имя файла в images
// Не дольше 15 секунд в сумме — иначе карточка откроется с вашим снимком
export async function downloadFirstImage(urls) {
  const tryAll = async () => {
    for (const url of urls) {
      const name = await storage.downloadImage(url).catch(() => null);
      if (name) return name;
    }
    return null;
  };
  return Promise.race([tryAll(), new Promise(r => setTimeout(() => r(null), 15000))]);
}

// ====== Сверка с коллекцией ======
const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '');

// Производитель из коллекции по названию или сокращению
export function matchBrand(manufacturer) {
  const n = norm(manufacturer);
  if (!n) return null;
  const exact = collection.brands.find(b => norm(b.name) === n || norm(b.short) === n);
  if (exact) return exact;
  // «Mattel Hot Wheels» → «Hot Wheels»; из «Tomica Limited Vintage» и «… Neo» — самое длинное совпадение
  return collection.brands
    .filter(b => norm(b.name).length >= 4 && n.includes(norm(b.name)))
    .sort((a, b) => norm(b.name).length - norm(a.name).length)[0] ?? null;
}

export function newBrandDraft(manufacturer) {
  const name = (manufacturer || '').trim();
  return name ? { name, short: suggestShort(name) } : null;
}

// Машинка, которая уже есть в гараже (то же название и не другой производитель)
export function findDuplicate(name, brandId) {
  const n = norm(name);
  if (!n) return null;
  return activeCars().find(car => {
    if (brandId && car.brandId && car.brandId !== brandId) return false;
    const c = norm(car.name);
    if (c === n) return true;
    const [short, long] = c.length < n.length ? [c, n] : [n, c];
    return short.length >= 8 && long.includes(short);
  }) ?? null;
}

// ====== Оценка времени ======
// Сколько обычно длится распознавание — среднее по прошлым разам (только на этом устройстве)
const DURATION_KEY = 'scanDurationMs';
export function expectedDuration() {
  try {
    const v = Number(localStorage.getItem(DURATION_KEY));
    if (v > 3000 && v < 120000) return v;
  } catch { /* хранилище браузера недоступно — берём обычное время */ }
  return 20000;
}
export function rememberDuration(ms) {
  try {
    localStorage.setItem(DURATION_KEY, String(Math.round(expectedDuration() * 0.6 + ms * 0.4)));
  } catch { /* не страшно */ }
}
